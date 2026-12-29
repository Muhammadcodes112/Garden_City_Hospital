import "server-only";
import { and, eq, gte, inArray, isNull, lte, max, sql } from "drizzle-orm";
import { db as ownerDb } from "@/db";
import { accounts, hospitalNumberBlocks, hospitalNumberReturns } from "@/db/schema";
import { logEvent, type ActorRole } from "@/lib/activity";

/**
 * Step 54 E, phase 4: hospital numbers come from blocks of 50 held by one
 * person on one PC, carved off hospital_no_seq (10001 onwards). The PC hands
 * them out itself, online and offline (src/lib/offline/hospital-numbers.ts);
 * the server reserves blocks and checks each number it is given. Every number
 * ends up on an account or returned with a reason. As src/lib/receipt-blocks.ts,
 * on the owner connection (registration has no restricted login).
 */

export const HOSPITAL_BLOCK_SIZE = 50;
/** A PC holds at most this many open blocks: the one in use and the next. */
const MAX_OPEN = 2;

type Db = typeof ownerDb;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = { id: string; name: string; role: ActorRole };

export type DeviceBlock = { id: string; first: number; last: number; next: number };

/** GCSH/<year>/<count>: the year it was registered (Lagos time), the count that never resets. */
export function formatHospitalNo(n: number, at: Date = new Date()): string {
  const year = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", year: "numeric" }).format(at);
  return `GCSH/${year}/${n}`;
}

export async function deviceHospitalBlocks(client: Db | Tx, holderId: string, deviceId: string): Promise<DeviceBlock[]> {
  const blocks = await client
    .select({ id: hospitalNumberBlocks.id, first: hospitalNumberBlocks.firstNo, last: hospitalNumberBlocks.lastNo })
    .from(hospitalNumberBlocks)
    .where(and(eq(hospitalNumberBlocks.holderId, holderId), eq(hospitalNumberBlocks.deviceId, deviceId), isNull(hospitalNumberBlocks.closedAt)))
    .orderBy(hospitalNumberBlocks.firstNo);
  const out: DeviceBlock[] = [];
  for (const b of blocks) {
    const [a] = await client.select({ n: max(accounts.hospitalNoN) }).from(accounts).where(eq(accounts.numberBlockId, b.id));
    const [x] = await client.select({ n: max(hospitalNumberReturns.n) }).from(hospitalNumberReturns).where(eq(hospitalNumberReturns.blockId, b.id));
    const next = Math.max(b.first, (a?.n ?? 0) + 1, (x?.n ?? 0) + 1);
    if (next <= b.last) out.push({ ...b, next });
  }
  return out;
}

export async function reserveHospitalBlock(client: Db, actor: Actor, deviceId: string): Promise<DeviceBlock[]> {
  return client.transaction(async (tx) => {
    // One reservation per person at a time: two tabs asking together get one block.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hospital-block:${actor.id}`}))`);
    const open = await deviceHospitalBlocks(tx, actor.id, deviceId);
    if (open.length >= MAX_OPEN) return open;
    const [row] = await tx.execute<{ first: string }>(sql`select reserve_hospital_block(${HOSPITAL_BLOCK_SIZE})::text as first`);
    const first = Number(row!.first);
    const last = first + HOSPITAL_BLOCK_SIZE - 1;
    const [b] = await tx.insert(hospitalNumberBlocks).values({ holderId: actor.id, deviceId, firstNo: first, lastNo: last }).returning({ id: hospitalNumberBlocks.id });
    await logEvent({
      tx,
      category: "records",
      action: "patient.number_block_reserved",
      summary: `${actor.name} reserved hospital numbers ${first}–${last} for one PC`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "hospital_number_block",
      targetId: b!.id,
      metadata: { deviceId, first, last },
    });
    return [...open, { id: b!.id, first, last, next: first }];
  });
}

export type NumberCheck = { ok: true; blockId: string; blockClosed: boolean } | { ok: false; error: string };

/** Is this number one this person may use on this PC? (A closed block is the caller's call: offline work is accepted.) */
export async function checkHospitalNumber(client: Db | Tx, holderId: string, deviceId: string, n: number): Promise<NumberCheck> {
  const [b] = await client
    .select({ id: hospitalNumberBlocks.id, holderId: hospitalNumberBlocks.holderId, deviceId: hospitalNumberBlocks.deviceId, closedAt: hospitalNumberBlocks.closedAt })
    .from(hospitalNumberBlocks)
    .where(and(lte(hospitalNumberBlocks.firstNo, n), gte(hospitalNumberBlocks.lastNo, n)))
    .limit(1);
  if (!b || b.holderId !== holderId) return { ok: false, error: `Hospital number ${n} isn't in a block of numbers you hold` };
  if (b.deviceId !== deviceId) return { ok: false, error: `Hospital number ${n} belongs to another PC's block` };
  const [returned] = await client.select({ reason: hospitalNumberReturns.reason }).from(hospitalNumberReturns).where(eq(hospitalNumberReturns.n, n));
  if (returned) return { ok: false, error: `Hospital number ${n} was returned unused (${returned.reason})` };
  return { ok: true, blockId: b.id, blockClosed: b.closedAt !== null };
}

/** Numbers that will never be on an account, each with why. One already in use is skipped. */
export async function returnHospitalNumbers(client: Db, actor: Actor, deviceId: string, numbers: number[], reason: string): Promise<{ returned: number[] }> {
  const wanted = [...new Set(numbers.filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 100);
  if (!wanted.length) return { returned: [] };
  return client.transaction(async (tx) => {
    const used = new Set((await tx.select({ n: accounts.hospitalNoN }).from(accounts).where(inArray(accounts.hospitalNoN, wanted))).map((r) => r.n));
    const returned: number[] = [];
    for (const n of wanted) {
      if (used.has(n)) continue;
      const check = await checkHospitalNumber(tx, actor.id, deviceId, n);
      if (!check.ok) continue;
      const done = await tx.insert(hospitalNumberReturns).values({ n, blockId: check.blockId, reason, returnedBy: actor.id }).onConflictDoNothing().returning({ n: hospitalNumberReturns.n });
      if (done.length) returned.push(n);
    }
    if (returned.length) {
      await logEvent({
        tx,
        category: "records",
        action: "patient.numbers_returned",
        summary: `${actor.name} returned ${returned.length} unused hospital number${returned.length === 1 ? "" : "s"} (${returned.join(", ").slice(0, 200)}): ${reason}`,
        actorId: actor.id,
        actorLabel: actor.name,
        actorRoleAtTime: actor.role,
        targetType: "hospital_number_block",
        metadata: { deviceId, numbers: returned, reason },
      });
    }
    return { returned };
  });
}
