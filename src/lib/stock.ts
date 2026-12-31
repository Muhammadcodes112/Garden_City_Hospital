import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { expenses, formRecords, inventoryItems, patients, receipts, stockBatches, stockMovements, stockTakeLines, stockTakes, user } from "@/db/schema";
import { logEvent, type ActorRole } from "@/lib/activity";
import { notify } from "@/lib/notifications/in-app";
import { lagosToday, type Client } from "@/lib/accounts";
import { prescriptionForDispensary } from "@/lib/patient-summary";
import { formatKobo } from "@/lib/money";
import { formatReceiptNo } from "@/lib/validators/cashier";
import { DISPENSE_UNITS, MOVEMENT_LABELS, unitLabel, type DispenseUnit, type MovementKind } from "@/lib/stock-labels";

/**
 * Pharmacy stock (Step 33). Quantities are in DISPENSE units (a tablet, a
 * bottle). Stock on hand is SUM(quantity) over a drug's non-voided movements;
 * nothing stores a balance. Every write goes through this file.
 *
 * Every function takes the client to run on: a sale passes the cashier's
 * restricted connection (its transaction), which can't read unit_cost_kobo,
 * so nothing a sale calls selects that column. Pharmacy and super-admin
 * screens pass the main connection.
 */

type Tx = Parameters<Parameters<Client["transaction"]>[0]>[0];
export type StockActor = { id: string; name: string; role: ActorRole };
export type StockResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

const fail = (status: 400 | 403 | 404 | 409, error: string) => ({ ok: false, status, error }) as const;
const actorFields = (a: StockActor) => ({ actorId: a.id, actorLabel: a.name, actorRoleAtTime: a.role });
const canManage = (a: StockActor) => a.role === "pharmacist" || a.role === "super_admin";

const liveQty = sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.voidedAt} is null), 0)::int`;

/**
 * A batch's stock left. Written with the table named in full: in a one-table
 * select Drizzle prints a column bare ("id"), which inside this subquery would
 * mean the movement's own id.
 */
const batchRemaining = sql<number>`coalesce((select sum(m.quantity) from stock_movements m where m.batch_id = stock_batches.id and m.voided_at is null), 0)::int`;

/** One writer per drug at a time: FEFO must see the batches as they are. */
async function lockDrug(tx: Tx, drugId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stock:${drugId}`}))`);
}

export async function onHandByDrug(client: Client, drugIds?: string[]): Promise<Map<string, number>> {
  if (drugIds && drugIds.length === 0) return new Map();
  const rows = await client
    .select({ drugId: stockMovements.drugId, qty: liveQty })
    .from(stockMovements)
    .where(drugIds ? inArray(stockMovements.drugId, drugIds) : undefined)
    .groupBy(stockMovements.drugId);
  return new Map(rows.map((r) => [r.drugId, Number(r.qty)]));
}

/** Stocked drugs at or below their reorder level (negative stock included): the sidebar's badge (Step 36). */
export async function lowStockCount(client: Client): Promise<number> {
  const [drugs, onHand] = await Promise.all([
    client.select({ id: inventoryItems.id, reorderLevel: inventoryItems.reorderLevel }).from(inventoryItems).where(eq(inventoryItems.isStocked, true)),
    onHandByDrug(client),
  ]);
  return drugs.filter((d) => (onHand.get(d.id) ?? 0) <= d.reorderLevel).length;
}

/** Batches still holding stock and not expired, soonest expiry first: the FEFO order. No cost column. */
async function fefoBatches(tx: Tx, drugId: string) {
  const rows = await tx
    .select({
      id: stockBatches.id,
      batchNo: stockBatches.batchNo,
      expiryDate: stockBatches.expiryDate,
      remaining: batchRemaining,
    })
    .from(stockBatches)
    .where(eq(stockBatches.drugId, drugId))
    .orderBy(asc(stockBatches.expiryDate), asc(stockBatches.receivedAt));
  const today = lagosToday();
  return rows.map((r) => ({ ...r, remaining: Number(r.remaining) })).filter((r) => r.remaining > 0 && r.expiryDate >= today);
}

/**
 * Takes `quantity` units out FEFO: from the batch expiring soonest, then the
 * next. Whatever no batch can cover is still recorded (batch null): the drug
 * went out, so the count goes negative rather than the record being wrong.
 */
async function allocate(tx: Tx, drugId: string, quantity: number) {
  const out: { batchId: string | null; batchNo: string | null; expiryDate: string | null; quantity: number }[] = [];
  let left = quantity;
  for (const b of await fefoBatches(tx, drugId)) {
    if (left <= 0) break;
    const take = Math.min(left, b.remaining);
    out.push({ batchId: b.id, batchNo: b.batchNo, expiryDate: b.expiryDate, quantity: take });
    left -= take;
  }
  if (left > 0) out.push({ batchId: null, batchNo: null, expiryDate: null, quantity: left });
  return out;
}

// ---------------------------------------------------------------------------
// Dispensing: the ONE path for both the cashier's sale and the pharmacy
// ---------------------------------------------------------------------------

export type DispenseAllocation = {
  drugId: string;
  drugName: string;
  batchId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
};
export type DispenseResult = { allocations: DispenseAllocation[]; warnings: string[] };

/**
 * Dispenses drugs: one movement per batch used (FEFO), against the receipt
 * (a sale) or the prescription (the pharmacy), with the patient. Drugs not
 * under stock control are skipped. Negative stock is allowed, warned about
 * and flagged in the activity log, never refused: the drug was handed over.
 */
export async function dispenseStock(
  client: Client,
  actor: StockActor,
  input: { lines: { drugId: string; quantity: number }[]; receiptId?: string | null; prescriptionId?: string | null; patientId?: string | null; movedAt?: Date },
): Promise<DispenseResult> {
  const wanted = new Map<string, number>();
  for (const l of input.lines) {
    if (!Number.isSafeInteger(l.quantity) || l.quantity <= 0) continue;
    wanted.set(l.drugId, (wanted.get(l.drugId) ?? 0) + l.quantity);
  }
  if (wanted.size === 0) return { allocations: [], warnings: [] };
  const drugs = await client
    .select({ id: inventoryItems.id, name: inventoryItems.name, strength: inventoryItems.strength, isStocked: inventoryItems.isStocked, unit: inventoryItems.dispenseUnit, reorderLevel: inventoryItems.reorderLevel })
    .from(inventoryItems)
    .where(inArray(inventoryItems.id, [...wanted.keys()]));
  const stocked = drugs.filter((d) => d.isStocked);
  if (stocked.length === 0) return { allocations: [], warnings: [] };

  return client.transaction(async (tx) => {
    const allocations: DispenseAllocation[] = [];
    const warnings: string[] = [];
    for (const d of stocked) {
      const qty = wanted.get(d.id)!;
      const name = [d.name, d.strength].filter(Boolean).join(" ");
      await lockDrug(tx, d.id);
      const parts = await allocate(tx, d.id, qty);
      await tx.insert(stockMovements).values(
        parts.map((p) => ({
          drugId: d.id,
          batchId: p.batchId,
          kind: "dispense" as const,
          quantity: -p.quantity,
          receiptId: input.receiptId ?? null,
          prescriptionId: input.prescriptionId ?? null,
          patientId: input.patientId ?? null,
          movedBy: actor.id,
          // Step 54 phase 5: a dispense made offline keeps the time the drugs left the shelf.
          ...(input.movedAt ? { movedAt: input.movedAt } : {}),
        })),
      );
      allocations.push(...parts.map((p) => ({ drugId: d.id, drugName: name, ...p })));
      const [after] = await tx.select({ qty: liveQty }).from(stockMovements).where(eq(stockMovements.drugId, d.id));
      const onHand = Number(after?.qty ?? 0);
      // Step 57: this dispense took it to its reorder level (told once, as it crosses).
      if (d.reorderLevel > 0 && onHand <= d.reorderLevel && onHand + qty > d.reorderLevel) {
        await notify(tx, { roles: ["pharmacist"] }, {
          kind: "reorder_level",
          title: `Reorder: ${name}`,
          body: `${onHand} ${unitLabel(d.unit as DispenseUnit | null, onHand)} left (reorder at ${d.reorderLevel})`,
          link: "/pharmacy",
          relatedType: "drug",
          relatedId: d.id,
        });
      }
      if (onHand < 0) {
        const msg = `${name}: stock is now ${onHand} ${unitLabel(d.unit as DispenseUnit | null, onHand)}. More was dispensed than the system holds; it needs reconciling.`;
        warnings.push(msg);
        await logEvent({
          tx,
          category: "billing",
          action: "stock.negative",
          summary: `${actor.name} dispensed ${qty} of ${name}, leaving the count at ${onHand}: needs reconciliation`,
          ...actorFields(actor),
          targetType: "drug",
          targetId: d.id,
          metadata: { drugId: d.id, quantity: qty, onHand, receiptId: input.receiptId ?? null, prescriptionId: input.prescriptionId ?? null },
        });
      }
    }
    await logEvent({
      tx,
      category: "billing",
      action: "stock.dispensed",
      summary: `${actor.name} dispensed ${stocked.map((d) => `${wanted.get(d.id)} ${d.name}`).join(", ")}${input.prescriptionId ? " against a prescription" : input.receiptId ? " with a sale" : ""}`,
      ...actorFields(actor),
      targetType: input.prescriptionId ? "form_record" : input.receiptId ? "receipt" : "drug",
      targetId: input.prescriptionId ?? input.receiptId ?? stocked[0]!.id,
      metadata: { allocations: allocations.map((a) => ({ drugId: a.drugId, batchId: a.batchId, quantity: a.quantity })), patientId: input.patientId ?? null },
    });
    // Step 57: the doctor who wrote the prescription is told it was dispensed.
    if (input.prescriptionId) {
      const [rx] = await tx
        .select({ by: formRecords.createdBy, name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})` })
        .from(formRecords)
        .leftJoin(patients, eq(patients.id, formRecords.patientId))
        .where(eq(formRecords.id, input.prescriptionId));
      if (rx?.by) {
        await notify(tx, { users: [rx.by] }, {
          kind: "prescription_dispensed",
          title: `Dispensed: ${rx.name || "your prescription"}`,
          body: `${actor.name} dispensed ${stocked.map((d) => d.name).join(", ")}`,
          link: `/documents/${input.prescriptionId}`,
          relatedType: "form_record",
          relatedId: input.prescriptionId,
        });
      }
    }
    return { allocations, warnings };
  });
}

/** A voided receipt puts its drugs back: its dispense movements are voided, so the same batches get them back. */
export async function voidStockForReceipt(tx: Tx, actor: StockActor, receiptId: string, receiptNo: string, reason: string): Promise<number> {
  const voided = await tx
    .update(stockMovements)
    .set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: `Receipt ${receiptNo} voided: ${reason}` })
    .where(and(eq(stockMovements.receiptId, receiptId), isNull(stockMovements.voidedAt)))
    .returning({ id: stockMovements.id, quantity: stockMovements.quantity });
  if (voided.length > 0) {
    const units = voided.reduce((s, v) => s - v.quantity, 0);
    await logEvent({
      tx,
      category: "billing",
      action: "stock.returned_by_void",
      summary: `${actor.name} voided receipt ${receiptNo}: ${units} dispensed unit(s) went back into stock`,
      ...actorFields(actor),
      targetType: "receipt",
      targetId: receiptId,
      metadata: { movements: voided.map((v) => v.id), units, reason },
    });
  }
  return voided.length;
}

// ---------------------------------------------------------------------------
// Receiving, settings, stock take, write-off, adjustment (pharmacist / super admin)
// ---------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

async function drugName(client: Client, drugId: string) {
  const [d] = await client
    .select({ name: inventoryItems.name, strength: inventoryItems.strength, unit: inventoryItems.dispenseUnit, packSize: inventoryItems.packSize })
    .from(inventoryItems)
    .where(eq(inventoryItems.id, drugId));
  return d ? { ...d, label: [d.name, d.strength].filter(Boolean).join(" ") } : null;
}

export type StockSettingsInput = { dispenseUnit: DispenseUnit | null; packSize: number; reorderLevel: number; isStocked: boolean };

export async function updateStockSettings(client: Client, actor: StockActor, drugId: string, input: StockSettingsInput): Promise<StockResult<{ saved: true }>> {
  if (!canManage(actor)) return fail(403, "Only the pharmacy changes stock settings");
  if (input.dispenseUnit !== null && !DISPENSE_UNITS.includes(input.dispenseUnit)) return fail(400, "Choose the dispense unit");
  if (!Number.isInteger(input.packSize) || input.packSize < 1) return fail(400, "A pack holds at least 1 unit");
  if (!Number.isInteger(input.reorderLevel) || input.reorderLevel < 0) return fail(400, "The reorder level is a whole number, 0 or more");
  if (input.isStocked && !input.dispenseUnit) return fail(400, "Choose the dispense unit before taking the drug into stock");
  const d = await drugName(client, drugId);
  if (!d) return fail(404, "Drug not found");
  await client.transaction(async (tx) => {
    await tx
      .update(inventoryItems)
      .set({ dispenseUnit: input.dispenseUnit, packSize: input.packSize, reorderLevel: input.reorderLevel, isStocked: input.isStocked, updatedAt: new Date() })
      .where(eq(inventoryItems.id, drugId));
    await logEvent({
      tx,
      category: "billing",
      action: "stock.settings",
      summary: `${actor.name} set ${d.label}: ${input.isStocked ? "stocked" : "not stocked"}, counted in ${input.dispenseUnit ?? "—"}, ${input.packSize} per pack, reorder at ${input.reorderLevel}`,
      ...actorFields(actor),
      targetType: "drug",
      targetId: drugId,
      metadata: input,
    });
  });
  return { ok: true, value: { saved: true } };
}

export type ReceiveInput = {
  drugId: string;
  batchNo: string;
  expiryDate: string;
  packs: number;
  /** What the hospital paid per DISPENSE unit. */
  unitCostKobo: number;
  supplier?: string | null;
  invoiceNo?: string | null;
};

/** A delivery: the batch, and one receipt movement of packs × pack size. Takes the drug into stock control. */
export async function receiveStock(client: Client, actor: StockActor, input: ReceiveInput): Promise<StockResult<{ batchId: string; units: number }>> {
  if (!canManage(actor)) return fail(403, "Only the pharmacy receives stock");
  const d = await drugName(client, input.drugId);
  if (!d) return fail(404, "Drug not found");
  if (!d.unit) return fail(400, `Set the unit ${d.label} is dispensed in first`);
  if (!input.batchNo?.trim()) return fail(400, "Enter the batch number");
  if (!DATE_ONLY.test(input.expiryDate ?? "")) return fail(400, "Enter the expiry date");
  if (input.expiryDate < lagosToday()) return fail(400, "That batch has already expired");
  if (!Number.isInteger(input.packs) || input.packs < 1) return fail(400, "Enter how many packs arrived");
  if (!Number.isSafeInteger(input.unitCostKobo) || input.unitCostKobo < 0) return fail(400, "Enter the cost per unit");
  const units = input.packs * d.packSize;

  const batchId = await client.transaction(async (tx) => {
    const [b] = await tx
      .insert(stockBatches)
      .values({
        drugId: input.drugId,
        batchNo: input.batchNo.trim(),
        expiryDate: input.expiryDate,
        quantityReceived: units,
        unitCostKobo: input.unitCostKobo,
        supplier: input.supplier?.trim() || null,
        invoiceNo: input.invoiceNo?.trim() || null,
        receivedBy: actor.id,
      })
      .returning({ id: stockBatches.id });
    await tx.insert(stockMovements).values({ drugId: input.drugId, batchId: b!.id, kind: "receipt", quantity: units, movedBy: actor.id });
    await tx.update(inventoryItems).set({ isStocked: true, updatedAt: new Date() }).where(and(eq(inventoryItems.id, input.drugId), eq(inventoryItems.isStocked, false)));
    // Step 34: what the batch cost goes on the money page as a drug purchase, linked to it.
    if (input.unitCostKobo > 0) {
      await tx.insert(expenses).values({
        expenseDate: lagosToday(),
        category: "drug_purchase",
        description: `${d.label}: ${input.packs} pack(s), ${units} ${unitLabel(d.unit as DispenseUnit, units)}, batch ${input.batchNo.trim()}`,
        amountKobo: units * input.unitCostKobo,
        payee: input.supplier?.trim() || null,
        reference: input.invoiceNo?.trim() || null,
        stockBatchId: b!.id,
        recordedBy: actor.id,
      });
    }
    await logEvent({
      tx,
      category: "billing",
      action: "stock.received",
      summary: `${actor.name} received ${input.packs} pack(s) of ${d.label} = ${units} ${unitLabel(d.unit as DispenseUnit, units)}, batch ${input.batchNo.trim()}, expires ${input.expiryDate}`,
      ...actorFields(actor),
      targetType: "drug",
      targetId: input.drugId,
      metadata: { batchId: b!.id, packs: input.packs, units, expiryDate: input.expiryDate, invoiceNo: input.invoiceNo ?? null },
    });
    return b!.id;
  });
  return { ok: true, value: { batchId, units } };
}

/** Removes stock FEFO, or adds it unbatched: the shared tail of stock takes and adjustments. */
async function postCorrection(
  tx: Tx,
  actor: StockActor,
  drugId: string,
  delta: number,
  kind: "adjustment" | "damage",
  reason: string,
  extra: { stockTakeId?: string; batchId?: string | null } = {},
) {
  await lockDrug(tx, drugId);
  const parts =
    delta > 0
      ? [{ batchId: extra.batchId ?? null, quantity: delta }]
      : extra.batchId
        ? [{ batchId: extra.batchId, quantity: delta }]
        : (await allocate(tx, drugId, -delta)).map((p) => ({ batchId: p.batchId, quantity: -p.quantity }));
  await tx.insert(stockMovements).values(
    parts.map((p) => ({ drugId, batchId: p.batchId, kind, quantity: p.quantity, reason, stockTakeId: extra.stockTakeId ?? null, movedBy: actor.id })),
  );
}

export type StockTakeInput = { note?: string; counts: { drugId: string; expected: number; counted: number; reason?: string }[] };

/**
 * A count of the shelves. Each discrepancy becomes an adjustment with its
 * reason; the take and every line are kept as the audit trail of losses.
 * Refused if stock moved after the count was loaded (recount those drugs).
 */
export async function recordStockTake(client: Client, actor: StockActor, input: StockTakeInput): Promise<StockResult<{ stockTakeId: string; adjusted: number }>> {
  if (!canManage(actor)) return fail(403, "Only the pharmacy runs a stock take");
  const counts = input.counts.filter((c) => c.drugId);
  if (counts.length === 0) return fail(400, "Count at least one drug");
  for (const c of counts) {
    if (!Number.isInteger(c.counted) || c.counted < 0) return fail(400, "A count is a whole number, 0 or more");
    if (c.counted !== c.expected && (c.reason ?? "").trim().length < 3) return fail(400, "Give a reason for every difference");
  }
  const ids = counts.map((c) => c.drugId);
  const names = new Map(
    (await client.select({ id: inventoryItems.id, name: inventoryItems.name, strength: inventoryItems.strength }).from(inventoryItems).where(inArray(inventoryItems.id, ids))).map((d) => [
      d.id,
      [d.name, d.strength].filter(Boolean).join(" "),
    ]),
  );

  try {
    return await client.transaction(async (tx) => {
      for (const id of ids) await lockDrug(tx, id);
      const now = await onHandByDrug(tx, ids);
      const moved = counts.filter((c) => (now.get(c.drugId) ?? 0) !== c.expected);
      if (moved.length > 0) throw new StockMoved(moved.map((c) => names.get(c.drugId) ?? c.drugId));
      const [take] = await tx.insert(stockTakes).values({ takenBy: actor.id, note: input.note?.trim() || null }).returning({ id: stockTakes.id });
      await tx.insert(stockTakeLines).values(
        counts.map((c) => ({
          stockTakeId: take!.id,
          drugId: c.drugId,
          expected: c.expected,
          counted: c.counted,
          variance: c.counted - c.expected,
          reason: c.counted === c.expected ? null : c.reason!.trim(),
        })),
      );
      const off = counts.filter((c) => c.counted !== c.expected);
      for (const c of off) {
        await postCorrection(tx, actor, c.drugId, c.counted - c.expected, "adjustment", `Stock take: ${c.reason!.trim()}`, { stockTakeId: take!.id });
      }
      await logEvent({
        tx,
        category: "billing",
        action: "stock.stock_take",
        summary: `${actor.name} recorded a stock take of ${counts.length} drug(s): ${off.length} difference(s)${
          off.length ? ` (${off.map((c) => `${names.get(c.drugId)} ${c.counted - c.expected > 0 ? "+" : ""}${c.counted - c.expected}`).join(", ")})` : ""
        }`,
        ...actorFields(actor),
        targetType: "stock_take",
        targetId: take!.id,
        metadata: { lines: counts.map((c) => ({ drugId: c.drugId, expected: c.expected, counted: c.counted, reason: c.reason ?? null })) },
      });
      return { ok: true as const, value: { stockTakeId: take!.id, adjusted: off.length } };
    });
  } catch (err) {
    if (err instanceof StockMoved) return fail(409, `Stock moved while you were counting: ${err.message}. Reload and recount ${err.drugs.length === 1 ? "it" : "them"}.`);
    throw err;
  }
}

class StockMoved extends Error {
  constructor(readonly drugs: string[]) {
    super(drugs.join(", "));
  }
}

/** Super admin: writes off what is left of expired batches, as their loss at cost. */
export async function writeOffExpired(client: Client, actor: StockActor, batchIds: string[]): Promise<StockResult<{ batches: number; units: number; lossKobo: number }>> {
  if (actor.role !== "super_admin") return fail(403, "Only a super admin writes stock off");
  if (batchIds.length === 0) return fail(400, "Select the expired batches to write off");
  const today = lagosToday();
  return client.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: stockBatches.id,
        drugId: stockBatches.drugId,
        batchNo: stockBatches.batchNo,
        expiryDate: stockBatches.expiryDate,
        unitCostKobo: stockBatches.unitCostKobo,
        remaining: batchRemaining,
      })
      .from(stockBatches)
      .where(and(inArray(stockBatches.id, batchIds), lt(stockBatches.expiryDate, today)));
    const due = rows.map((r) => ({ ...r, remaining: Number(r.remaining) })).filter((r) => r.remaining > 0);
    if (due.length === 0) return fail(400, "None of those batches is both expired and still holding stock");
    for (const b of due) {
      await lockDrug(tx, b.drugId);
      await tx.insert(stockMovements).values({
        drugId: b.drugId,
        batchId: b.id,
        kind: "expiry_writeoff",
        quantity: -b.remaining,
        reason: `Expired ${b.expiryDate} (batch ${b.batchNo})`,
        movedBy: actor.id,
      });
    }
    const units = due.reduce((s, b) => s + b.remaining, 0);
    const lossKobo = due.reduce((s, b) => s + b.remaining * b.unitCostKobo, 0);
    await logEvent({
      tx,
      category: "billing",
      action: "stock.expiry_writeoff",
      summary: `${actor.name} wrote off ${due.length} expired batch(es), ${units} unit(s), a loss of ${formatKobo(lossKobo)} at cost`,
      ...actorFields(actor),
      targetType: "stock_batch",
      targetId: due[0]!.id,
      metadata: { batches: due.map((b) => ({ id: b.id, remaining: b.remaining, unitCostKobo: b.unitCostKobo })), lossKobo },
    });
    return { ok: true as const, value: { batches: due.length, units, lossKobo } };
  });
}

/** Super admin: a one-off correction or damage, with a reason. */
export async function adjustStock(
  client: Client,
  actor: StockActor,
  input: { drugId: string; batchId?: string | null; kind: "adjustment" | "damage"; quantity: number; reason: string },
): Promise<StockResult<{ adjusted: true }>> {
  if (actor.role !== "super_admin") return fail(403, "Only a super admin adjusts stock");
  if (input.kind !== "adjustment" && input.kind !== "damage") return fail(400, "Choose adjustment or damage");
  if (!Number.isSafeInteger(input.quantity) || input.quantity === 0) return fail(400, "Enter the number of units");
  if (input.kind === "damage" && input.quantity > 0) return fail(400, "Damage removes stock");
  if (input.reason.trim().length < 3) return fail(400, "Give a reason");
  const d = await drugName(client, input.drugId);
  if (!d) return fail(404, "Drug not found");
  await client.transaction(async (tx) => {
    await postCorrection(tx, actor, input.drugId, input.quantity, input.kind, input.reason.trim(), { batchId: input.batchId ?? null });
    await logEvent({
      tx,
      category: "billing",
      action: input.kind === "damage" ? "stock.damage" : "stock.adjusted",
      summary: `${actor.name} ${input.kind === "damage" ? "wrote off as damaged" : "adjusted"} ${d.label} by ${input.quantity > 0 ? "+" : ""}${input.quantity}: ${input.reason.trim()}`,
      ...actorFields(actor),
      targetType: "drug",
      targetId: input.drugId,
      metadata: input,
    });
  });
  return { ok: true, value: { adjusted: true } };
}

// ---------------------------------------------------------------------------
// Reading: the pharmacy page, one drug's history, the dispensing queue
// ---------------------------------------------------------------------------

export type BatchView = { id: string; batchNo: string; expiryDate: string; remaining: number; unitCostKobo: number | null; supplier: string | null };

export type StockRow = {
  id: string;
  name: string;
  strength: string;
  form: string;
  dispenseUnit: DispenseUnit | null;
  packSize: number;
  reorderLevel: number;
  isStocked: boolean;
  inFormulary: boolean;
  onHand: number;
  nearestExpiry: string | null;
  /** Null when the viewer may not see cost. */
  valueKobo: number | null;
  batches: BatchView[];
};

/**
 * Every drug in the catalogue with its stock. `withCost` adds what was paid
 * (pharmacist and super admin only; the cashier role can't read it anyway).
 */
export async function getStockOverview(client: Client, opts: { withCost: boolean }): Promise<StockRow[]> {
  const [drugs, onHand, batchRows] = await Promise.all([
    client
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        strength: inventoryItems.strength,
        form: sql<string>`coalesce(${inventoryItems.form}::text, ${inventoryItems.dosageForm}, '')`,
        dispenseUnit: inventoryItems.dispenseUnit,
        packSize: inventoryItems.packSize,
        reorderLevel: inventoryItems.reorderLevel,
        isStocked: inventoryItems.isStocked,
        inFormulary: inventoryItems.inFormulary,
      })
      .from(inventoryItems)
      .orderBy(asc(inventoryItems.name), asc(inventoryItems.strength)),
    onHandByDrug(client),
    client
      .select({
        id: stockBatches.id,
        drugId: stockBatches.drugId,
        batchNo: stockBatches.batchNo,
        expiryDate: stockBatches.expiryDate,
        supplier: stockBatches.supplier,
        unitCostKobo: opts.withCost ? stockBatches.unitCostKobo : sql<null>`null`,
        remaining: batchRemaining,
      })
      .from(stockBatches)
      .orderBy(asc(stockBatches.expiryDate)),
  ]);
  const byDrug = new Map<string, BatchView[]>();
  for (const b of batchRows) {
    const remaining = Number(b.remaining);
    if (remaining <= 0) continue;
    const list = byDrug.get(b.drugId) ?? [];
    list.push({ id: b.id, batchNo: b.batchNo, expiryDate: b.expiryDate, remaining, unitCostKobo: b.unitCostKobo === null ? null : Number(b.unitCostKobo), supplier: b.supplier });
    byDrug.set(b.drugId, list);
  }
  return drugs.map((d) => {
    const batches = byDrug.get(d.id) ?? [];
    return {
      ...d,
      strength: d.strength ?? "",
      dispenseUnit: d.dispenseUnit,
      onHand: onHand.get(d.id) ?? 0,
      nearestExpiry: batches[0]?.expiryDate ?? null,
      valueKobo: opts.withCost ? batches.reduce((s, b) => s + b.remaining * (b.unitCostKobo ?? 0), 0) : null,
      batches,
    };
  });
}

export type StockAlerts = {
  low: { id: string; name: string; onHand: number; reorderLevel: number }[];
  negative: { id: string; name: string; onHand: number }[];
  /** Batches expiring within 30, 60 and 90 days (cumulative windows), with the value at risk. */
  expiring: { days: 30 | 60 | 90; batches: number; units: number; valueKobo: number | null }[];
  expired: { batchId: string; drugId: string; name: string; batchNo: string; expiryDate: string; remaining: number; valueKobo: number | null }[];
};

function daysUntil(day: string, today: string): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function stockAlerts(rows: StockRow[], today = lagosToday()): StockAlerts {
  const stocked = rows.filter((r) => r.isStocked);
  const label = (r: StockRow) => [r.name, r.strength].filter(Boolean).join(" ");
  const batches = stocked.flatMap((r) => r.batches.map((b) => ({ ...b, drugId: r.id, name: label(r), days: daysUntil(b.expiryDate, today) })));
  const withCost = rows.some((r) => r.valueKobo !== null);
  const value = (list: typeof batches) => (withCost ? list.reduce((s, b) => s + b.remaining * (b.unitCostKobo ?? 0), 0) : null);
  return {
    low: stocked.filter((r) => r.onHand >= 0 && r.onHand <= r.reorderLevel).map((r) => ({ id: r.id, name: label(r), onHand: r.onHand, reorderLevel: r.reorderLevel })),
    negative: stocked.filter((r) => r.onHand < 0).map((r) => ({ id: r.id, name: label(r), onHand: r.onHand })),
    expiring: ([30, 60, 90] as const).map((days) => {
      const within = batches.filter((b) => b.days >= 0 && b.days <= days);
      return { days, batches: within.length, units: within.reduce((s, b) => s + b.remaining, 0), valueKobo: value(within) };
    }),
    expired: batches
      .filter((b) => b.days < 0)
      .map((b) => ({ batchId: b.id, drugId: b.drugId, name: b.name, batchNo: b.batchNo, expiryDate: b.expiryDate, remaining: b.remaining, valueKobo: withCost ? b.remaining * (b.unitCostKobo ?? 0) : null })),
  };
}

export type MovementView = {
  id: string;
  movedAt: string;
  kind: MovementKind;
  kindLabel: string;
  quantity: number;
  batchNo: string | null;
  reason: string | null;
  movedByName: string;
  patient: string | null;
  receiptNo: string | null;
  prescriptionId: string | null;
  voided: boolean;
  voidReason: string | null;
};

/** One drug: its batches and every movement, newest first. */
export async function getDrugMovements(client: Client, drugId: string, limit = 300): Promise<MovementView[]> {
  const mover = alias(user, "mover");
  const rows = await client
    .select({
      id: stockMovements.id,
      movedAt: stockMovements.movedAt,
      kind: stockMovements.kind,
      quantity: stockMovements.quantity,
      batchNo: stockBatches.batchNo,
      reason: stockMovements.reason,
      movedByName: mover.name,
      patient: sql<string | null>`case when ${patients.id} is null then null else trim(${patients.firstNames} || ' ' || ${patients.surname}) || ' (' || ${patients.hospitalNumber} || ')' end`,
      receiptNo: receipts.receiptNo,
      prescriptionId: stockMovements.prescriptionId,
      voidedAt: stockMovements.voidedAt,
      voidReason: stockMovements.voidReason,
    })
    .from(stockMovements)
    .innerJoin(mover, eq(stockMovements.movedBy, mover.id))
    .leftJoin(stockBatches, eq(stockMovements.batchId, stockBatches.id))
    .leftJoin(patients, eq(stockMovements.patientId, patients.id))
    .leftJoin(receipts, eq(stockMovements.receiptId, receipts.id))
    .where(eq(stockMovements.drugId, drugId))
    .orderBy(desc(stockMovements.movedAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    movedAt: r.movedAt.toISOString(),
    kind: r.kind,
    kindLabel: MOVEMENT_LABELS[r.kind],
    quantity: r.quantity,
    batchNo: r.batchNo,
    reason: r.reason,
    movedByName: r.movedByName,
    patient: r.patient,
    receiptNo: r.receiptNo === null ? null : formatReceiptNo(r.receiptNo),
    prescriptionId: r.prescriptionId,
    voided: Boolean(r.voidedAt),
    voidReason: r.voidReason,
  }));
}

export type DispenseQueueItem = {
  prescriptionId: string;
  completedAt: string;
  patientId: string;
  patientName: string;
  hospitalNo: string;
  /** Step 37: shown beside the drugs. The pharmacy sees allergies, never the rest of the record. */
  allergies: string;
  /** Step 62: the doctor's note for the pharmacy, if any. */
  pharmacyNotes: string;
  items: {
    key: string;
    drugId: string | null;
    name: string;
    /** "500mg · BD · 5 days · oral" */
    directions: string;
    prescribed: string;
    quantity: number;
    isStocked: boolean;
    onHand: number | null;
  }[];
};

/** Completed prescriptions of the last `days` days that the pharmacy hasn't dispensed yet. */
export async function getDispenseQueue(client: Client, days = 14): Promise<DispenseQueueItem[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await client
    .select({
      id: formRecords.id,
      data: formRecords.data,
      completedAt: formRecords.completedAt,
      patientId: patients.id,
      patientName: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})`,
      hospitalNo: patients.hospitalNumber,
      allergies: patients.allergies,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .where(
      and(
        eq(formRecords.type, "prescription"),
        eq(formRecords.status, "completed"),
        isNull(formRecords.deletedAt),
        sql`${formRecords.completedAt} >= ${since.toISOString()}`,
        sql`not exists (select 1 from stock_movements m where m.prescription_id = form_records.id and m.voided_at is null)`,
      ),
    )
    .orderBy(desc(formRecords.completedAt))
    .limit(100);
  // Step 37: the form passes through the dispensary serialiser; nothing else of it leaves this function.
  const rx = rows.map((r) => ({ ...r, ...prescriptionForDispensary(r.data, { allergies: r.allergies }) }));
  const drugIds = [...new Set(rx.flatMap((r) => r.items.map((i) => i.inventoryItemId).filter((x): x is string => Boolean(x))))];
  const drugs = drugIds.length
    ? new Map((await client.select({ id: inventoryItems.id, isStocked: inventoryItems.isStocked }).from(inventoryItems).where(inArray(inventoryItems.id, drugIds))).map((d) => [d.id, d.isStocked]))
    : new Map<string, boolean>();
  const onHand = await onHandByDrug(client, drugIds);
  return rx
    .map((r) => ({
      prescriptionId: r.id,
      completedAt: (r.completedAt ?? new Date()).toISOString(),
      patientId: r.patientId,
      patientName: r.patientName,
      hospitalNo: r.hospitalNo,
      allergies: r.allergies,
      pharmacyNotes: r.pharmacyNotes,
      items: r.items
        .filter((i) => i.drugName.trim() || i.inventoryItemId)
        .map((i) => ({
          key: i.key,
          drugId: i.inventoryItemId && drugs.has(i.inventoryItemId) ? i.inventoryItemId : null,
          name: [i.drugName, i.strength].filter(Boolean).join(" ").trim() || "Unnamed drug",
          directions: [i.dose, i.frequency, i.duration, i.route].filter((x) => x.trim()).join(" · "),
          prescribed: i.quantity,
          quantity: Math.max(0, parseInt(i.quantity, 10) || 0),
          isStocked: i.inventoryItemId ? drugs.get(i.inventoryItemId) ?? false : false,
          onHand: i.inventoryItemId ? onHand.get(i.inventoryItemId) ?? 0 : null,
        })),
    }))
    .filter((r) => r.items.length > 0);
}

/** The pharmacy hands a completed prescription over: dispensed once, with the patient recorded. */
export async function dispensePrescription(
  client: Client,
  actor: StockActor,
  prescriptionId: string,
  quantities: { drugId: string; quantity: number }[],
): Promise<StockResult<DispenseResult>> {
  if (!canManage(actor)) return fail(403, "Only the pharmacy dispenses prescriptions");
  const [rx] = await client
    .select({ patientId: formRecords.patientId, status: formRecords.status, type: formRecords.type })
    .from(formRecords)
    .where(eq(formRecords.id, prescriptionId));
  if (!rx || rx.type !== "prescription") return fail(404, "Prescription not found");
  if (rx.status !== "completed") return fail(409, "Only a completed prescription can be dispensed");
  const [done] = await client
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(and(eq(stockMovements.prescriptionId, prescriptionId), isNull(stockMovements.voidedAt)))
    .limit(1);
  if (done) return fail(409, "This prescription has already been dispensed");
  const lines = quantities.filter((q) => Number.isInteger(q.quantity) && q.quantity > 0);
  if (lines.length === 0) return fail(400, "Enter the quantity handed over for at least one drug");
  const result = await dispenseStock(client, actor, { lines, prescriptionId, patientId: rx.patientId });
  if (result.allocations.length === 0) return fail(400, "None of these drugs is under stock control");
  return { ok: true, value: result };
}
