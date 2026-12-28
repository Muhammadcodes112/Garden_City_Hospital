import "server-only";
import { and, eq, gte, inArray, isNull, lte, max, sql } from "drizzle-orm";
import type { getCashierDb } from "@/db/cashier";
import { receiptBlocks, receiptNumberReturns, receipts } from "@/db/schema";
import { logEvent } from "@/lib/activity";
import { formatReceiptNo } from "@/lib/validators/cashier";

/**
 * Step 54 E: receipt numbers come from blocks of 200 held by one cashier on
 * one PC (receipt_blocks). The PC hands them out itself, online and offline
 * (src/lib/offline/receipt-numbers.ts); the server only reserves blocks and
 * checks each number it is given. Every number in a block ends up as a
 * receipt or as a returned number with a reason (receipt_number_returns).
 *
 * Runs on the cashier connection (src/db/cashier.ts): cashier_app may call
 * reserve_receipt_block() and read/insert the two tables, nothing more.
 */

export const BLOCK_SIZE = 200;
/** Below this many left on the PC, it reserves the next block quietly. */
export const LOW_WATER = 40;
/** A PC holds at most this many open blocks: the one in use and the next. */
const MAX_OPEN = 2;

type Db = ReturnType<typeof getCashierDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = { id: string; name: string; role: "cashier" | "super_admin" };

export type DeviceBlock = { id: string; first: number; last: number; next: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isDeviceId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/**
 * The open blocks this cashier holds on this PC, each with the next number the
 * server hasn't seen used or returned. A PC that still has its own count never
 * needs this; one whose storage was cleared starts again from here.
 */
export async function deviceBlocks(client: Db | Tx, cashierId: string, deviceId: string): Promise<DeviceBlock[]> {
  const blocks = await client
    .select({ id: receiptBlocks.id, first: receiptBlocks.firstNo, last: receiptBlocks.lastNo })
    .from(receiptBlocks)
    .where(and(eq(receiptBlocks.cashierId, cashierId), eq(receiptBlocks.deviceId, deviceId), isNull(receiptBlocks.closedAt)))
    .orderBy(receiptBlocks.firstNo);
  const out: DeviceBlock[] = [];
  for (const b of blocks) {
    const [r] = await client.select({ n: max(receipts.receiptNo) }).from(receipts).where(eq(receipts.blockId, b.id));
    const [x] = await client.select({ n: max(receiptNumberReturns.receiptNo) }).from(receiptNumberReturns).where(eq(receiptNumberReturns.blockId, b.id));
    const next = Math.max(b.first, (r?.n ?? 0) + 1, (x?.n ?? 0) + 1);
    if (next <= b.last) out.push({ ...b, next });
  }
  return out;
}

/** Reserves the next block for this cashier on this PC; with two still open, returns those instead. */
export async function reserveBlock(client: Db, actor: Actor, deviceId: string): Promise<DeviceBlock[]> {
  return client.transaction(async (tx) => {
    // One reservation per cashier at a time: two tabs asking together get one block.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`receipt-block:${actor.id}`}))`);
    const open = await deviceBlocks(tx, actor.id, deviceId);
    if (open.length >= MAX_OPEN) return open;
    const [row] = await tx.execute<{ first: string }>(sql`select reserve_receipt_block(${BLOCK_SIZE})::text as first`);
    const first = Number(row!.first);
    const [b] = await tx
      .insert(receiptBlocks)
      .values({ cashierId: actor.id, deviceId, firstNo: first, lastNo: first + BLOCK_SIZE - 1 })
      .returning({ id: receiptBlocks.id });
    await logEvent({
      tx,
      category: "billing",
      action: "receipt.block_reserved",
      summary: `${actor.name} reserved receipt numbers ${formatReceiptNo(first)}–${formatReceiptNo(first + BLOCK_SIZE - 1)} for one PC`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "receipt_block",
      targetId: b!.id,
      metadata: { deviceId, first, last: first + BLOCK_SIZE - 1 },
    });
    return [...open, { id: b!.id, first, last: first + BLOCK_SIZE - 1, next: first }];
  });
}

export type NumberCheck = { ok: true; blockId: string; blockClosed: boolean } | { ok: false; error: string };

/** Is this number one this cashier may use on this PC? (A closed block is the caller's call: offline work is accepted.) */
export async function checkNumber(tx: Db | Tx, cashierId: string, deviceId: string, receiptNo: number): Promise<NumberCheck> {
  const [b] = await tx
    .select({ id: receiptBlocks.id, cashierId: receiptBlocks.cashierId, deviceId: receiptBlocks.deviceId, closedAt: receiptBlocks.closedAt })
    .from(receiptBlocks)
    .where(and(lte(receiptBlocks.firstNo, receiptNo), gte(receiptBlocks.lastNo, receiptNo)))
    .limit(1);
  const no = formatReceiptNo(receiptNo);
  if (!b || b.cashierId !== cashierId) return { ok: false, error: `Receipt Nº ${no} isn't in a block of numbers you hold` };
  if (b.deviceId !== deviceId) return { ok: false, error: `Receipt Nº ${no} belongs to another PC's block` };
  const [returned] = await tx.select({ reason: receiptNumberReturns.reason }).from(receiptNumberReturns).where(eq(receiptNumberReturns.receiptNo, receiptNo));
  if (returned) return { ok: false, error: `Receipt Nº ${no} was returned unused (${returned.reason})` };
  return { ok: true, blockId: b.id, blockClosed: b.closedAt !== null };
}

/** Numbers that will never be receipts, each with why. A number already a receipt is skipped, not returned. */
export async function returnNumbers(client: Db, actor: Actor, deviceId: string, numbers: number[], reason: string): Promise<{ returned: number[] }> {
  const wanted = [...new Set(numbers.filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 400);
  if (!wanted.length) return { returned: [] };
  return client.transaction(async (tx) => {
    const used = new Set(
      (await tx.select({ n: receipts.receiptNo }).from(receipts).where(inArray(receipts.receiptNo, wanted))).map((r) => r.n),
    );
    const returned: number[] = [];
    for (const n of wanted) {
      if (used.has(n)) continue;
      const check = await checkNumber(tx, actor.id, deviceId, n);
      if (!check.ok) continue;
      const done = await tx.insert(receiptNumberReturns).values({ receiptNo: n, blockId: check.blockId, reason, returnedBy: actor.id }).onConflictDoNothing().returning({ n: receiptNumberReturns.receiptNo });
      if (done.length) returned.push(n);
    }
    if (returned.length) {
      await logEvent({
        tx,
        category: "billing",
        action: "receipt.numbers_returned",
        summary: `${actor.name} returned ${returned.length} unused receipt number${returned.length === 1 ? "" : "s"} (${returned.map(formatReceiptNo).join(", ").slice(0, 200)}): ${reason}`,
        actorId: actor.id,
        actorLabel: actor.name,
        actorRoleAtTime: actor.role,
        targetType: "receipt_block",
        metadata: { deviceId, numbers: returned, reason },
      });
    }
    return { returned };
  });
}
