import "server-only";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { labTestPriceHistory, labTests, user } from "@/db/schema";
import { logEvent, type ActorRole } from "@/lib/activity";
import { formatKobo, MAX_PRICE_KOBO } from "@/lib/money";
import { isLabCategory, LAB_CATEGORY_LABELS, type LabCatalogueTest, type LabCategory } from "@/lib/lab/catalogue";

/**
 * Step 60: the laboratory's priced catalogue (docs/LAB.md). The lab reads it;
 * a super admin changes it. A test is deactivated, never deleted (requests
 * reference it), and every price it has had is in lab_test_price_history.
 */

type Actor = { id: string; name: string; role: ActorRole };
type Result<T = undefined> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409; error: string };
const fail = (status: 400 | 403 | 404 | 409, error: string) => ({ ok: false, status, error }) as const;

const columns = {
  id: labTests.id,
  name: labTests.name,
  category: labTests.category,
  priceKobo: labTests.priceKobo,
  subTests: labTests.subTests,
  isActive: labTests.isActive,
  priceCheck: labTests.priceCheck,
};

function toTest(r: { id: string; name: string; category: string; priceKobo: number; subTests: string | null; isActive: boolean; priceCheck: string | null }): LabCatalogueTest {
  return { ...r, category: isLabCategory(r.category) ? r.category : "other" };
}

/** The catalogue in sheet order. The request form offers only active tests. */
export async function listLabTests(opts: { activeOnly?: boolean } = {}): Promise<LabCatalogueTest[]> {
  const rows = await db
    .select(columns)
    .from(labTests)
    .where(opts.activeOnly ? eq(labTests.isActive, true) : undefined)
    .orderBy(asc(labTests.sortOrder), asc(labTests.name));
  return rows.map(toTest);
}

/** How many active prices still need confirming: the super admin's dashboard shows it. */
export async function labPricesToCheck(): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(labTests)
    .where(and(isNotNull(labTests.priceCheck), eq(labTests.isActive, true)));
  return r?.n ?? 0;
}

export type LabPriceChange = { oldPriceKobo: number | null; newPriceKobo: number; changedBy: string; changedAt: string; reason: string };

/** Every price a test has had, newest first: a price that changed is always answerable. */
export async function priceHistoryOf(testId: string): Promise<LabPriceChange[]> {
  const rows = await db
    .select({
      oldPriceKobo: labTestPriceHistory.oldPriceKobo,
      newPriceKobo: labTestPriceHistory.newPriceKobo,
      changedBy: sql<string>`coalesce(${user.name}, 'Price sheet')`,
      changedAt: labTestPriceHistory.changedAt,
      reason: labTestPriceHistory.reason,
    })
    .from(labTestPriceHistory)
    .leftJoin(user, eq(labTestPriceHistory.changedBy, user.id))
    .where(eq(labTestPriceHistory.testId, testId))
    .orderBy(desc(labTestPriceHistory.changedAt));
  return rows.map((r) => ({ ...r, changedAt: r.changedAt.toISOString() }));
}

function checkPrice(priceKobo: unknown): string | null {
  if (typeof priceKobo !== "number" || !Number.isSafeInteger(priceKobo) || priceKobo <= 0) return "Enter a price above ₦0";
  if (priceKobo > MAX_PRICE_KOBO) return `A price can't exceed ${formatKobo(MAX_PRICE_KOBO)}`;
  return null;
}

function superAdmin(actor: Actor) {
  return actor.role === "super_admin" ? null : fail(403, "Only a super admin changes the lab's prices");
}

async function audit(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], actor: Actor, action: string, summary: string, testId: string, metadata: Record<string, unknown>) {
  await logEvent({
    tx,
    category: "billing",
    action,
    summary,
    actorId: actor.id,
    actorLabel: actor.name,
    actorRoleAtTime: actor.role,
    targetType: "lab_test",
    targetId: testId,
    metadata,
  });
}

/**
 * Changes a test's name or price. A new price is written to the history with
 * who and when, and settles a "check this price" flag. Requests already sent
 * keep the price frozen on them.
 */
export async function updateLabTest(actor: Actor, input: { id: string; name?: string; priceKobo?: number; reason?: string }): Promise<Result> {
  const denied = superAdmin(actor);
  if (denied) return denied;
  const name = input.name?.trim();
  if (input.name !== undefined && !name) return fail(400, "A test needs a name");
  if (input.priceKobo !== undefined) {
    const err = checkPrice(input.priceKobo);
    if (err) return fail(400, err);
  }
  const reason = (input.reason ?? "").trim().slice(0, 300);
  try {
    return await db.transaction(async (tx): Promise<Result> => {
      const [t] = await tx.select().from(labTests).where(eq(labTests.id, input.id)).for("update");
      if (!t) return fail(404, "That test isn't in the catalogue");
      const priceChanged = input.priceKobo !== undefined && input.priceKobo !== t.priceKobo;
      const renamed = name !== undefined && name !== t.name;
      if (!priceChanged && !renamed) return { ok: true, value: undefined };
      await tx
        .update(labTests)
        .set({
          ...(renamed ? { name } : {}),
          ...(priceChanged ? { priceKobo: input.priceKobo, priceCheck: null } : {}),
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(labTests.id, t.id));
      if (priceChanged) {
        await tx.insert(labTestPriceHistory).values({ testId: t.id, oldPriceKobo: t.priceKobo, newPriceKobo: input.priceKobo!, changedBy: actor.id, reason });
        await audit(tx, actor, "lab_test.price_changed", `${actor.name} changed the price of ${t.name} from ${formatKobo(t.priceKobo)} to ${formatKobo(input.priceKobo!)}${reason ? `: ${reason}` : ""}`, t.id, {
          oldPriceKobo: t.priceKobo,
          newPriceKobo: input.priceKobo,
          wasFlagged: Boolean(t.priceCheck),
          reason,
        });
      }
      if (renamed) await audit(tx, actor, "lab_test.renamed", `${actor.name} renamed the lab test ${t.name} to ${name}`, t.id, { from: t.name, to: name });
      return { ok: true, value: undefined };
    });
  } catch (e) {
    if (String((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code) === "23505") return fail(409, `There is already a test called ${name}`);
    throw e;
  }
}

/** The price is right as it stands: clears the flag, and says so in the history. */
export async function confirmLabTestPrice(actor: Actor, id: string): Promise<Result> {
  const denied = superAdmin(actor);
  if (denied) return denied;
  return db.transaction(async (tx): Promise<Result> => {
    const [t] = await tx.select().from(labTests).where(eq(labTests.id, id)).for("update");
    if (!t) return fail(404, "That test isn't in the catalogue");
    if (!t.priceCheck) return { ok: true, value: undefined };
    await tx.update(labTests).set({ priceCheck: null, updatedBy: actor.id, updatedAt: new Date() }).where(eq(labTests.id, id));
    await tx.insert(labTestPriceHistory).values({ testId: id, oldPriceKobo: t.priceKobo, newPriceKobo: t.priceKobo, changedBy: actor.id, reason: "Confirmed as written on the price sheet" });
    await audit(tx, actor, "lab_test.price_confirmed", `${actor.name} confirmed the price of ${t.name} at ${formatKobo(t.priceKobo)}`, id, { priceKobo: t.priceKobo, check: t.priceCheck });
    return { ok: true, value: undefined };
  });
}

export async function addLabTest(actor: Actor, input: { name: string; category: string; priceKobo: number; subTests?: string | null }): Promise<Result<{ id: string }>> {
  const denied = superAdmin(actor);
  if (denied) return denied;
  const name = (input.name ?? "").trim().slice(0, 120);
  if (!name) return fail(400, "A test needs a name");
  if (!isLabCategory(input.category)) return fail(400, "Choose the test's group");
  const err = checkPrice(input.priceKobo);
  if (err) return fail(400, err);
  const category: LabCategory = input.category;
  const subTests = (input.subTests ?? "").trim().slice(0, 300) || null;
  return db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    const [clash] = await tx.select({ id: labTests.id, active: labTests.isActive }).from(labTests).where(sql`lower(${labTests.name}) = lower(${name})`);
    if (clash) return fail(409, clash.active ? `There is already a test called ${name}` : `${name} is in the catalogue, removed: restore it instead`);
    const [last] = await tx.select({ n: sql<number>`coalesce(max(${labTests.sortOrder}), 0)::int` }).from(labTests).where(eq(labTests.category, category));
    const [row] = await tx
      .insert(labTests)
      .values({ name, category, priceKobo: input.priceKobo, subTests, sortOrder: (last?.n ?? 0) + 1, createdBy: actor.id, updatedBy: actor.id })
      .returning({ id: labTests.id });
    await tx.insert(labTestPriceHistory).values({ testId: row!.id, oldPriceKobo: null, newPriceKobo: input.priceKobo, changedBy: actor.id, reason: "Test added" });
    await audit(tx, actor, "lab_test.added", `${actor.name} added the lab test ${name} (${LAB_CATEGORY_LABELS[category]}) at ${formatKobo(input.priceKobo)}`, row!.id, { category, priceKobo: input.priceKobo });
    return { ok: true, value: { id: row!.id } };
  });
}

/** Remove (deactivate) or restore. Never deleted: requests already sent name it. */
export async function setLabTestActive(actor: Actor, id: string, active: boolean): Promise<Result> {
  const denied = superAdmin(actor);
  if (denied) return denied;
  return db.transaction(async (tx): Promise<Result> => {
    const [t] = await tx.select({ name: labTests.name, isActive: labTests.isActive }).from(labTests).where(eq(labTests.id, id));
    if (!t) return fail(404, "That test isn't in the catalogue");
    if (t.isActive === active) return { ok: true, value: undefined };
    await tx.update(labTests).set({ isActive: active, updatedBy: actor.id, updatedAt: new Date() }).where(eq(labTests.id, id));
    await audit(tx, actor, active ? "lab_test.restored" : "lab_test.removed", `${actor.name} ${active ? "restored" : "removed"} the lab test ${t.name}`, id, {});
    return { ok: true, value: undefined };
  });
}
