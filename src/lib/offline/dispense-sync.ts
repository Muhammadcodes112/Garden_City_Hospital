import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { db } from "@/db";
import { formRecords, inventoryItems, offlineDispenses, patients, stockMovements, user } from "@/db/schema";
import { logEvent } from "@/lib/activity";
import { dispenseStock, type StockActor } from "@/lib/stock";
import type { OpResult } from "./idempotency";
import type { OfflineDispenseInput } from "./dispense-input";

const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Step 54 phase 5 (spec F): a prescription handed over with no internet,
 * arriving. The drugs physically left the shelf, so it is always recorded,
 * never refused for what changed meanwhile: the differences are written down
 * instead, and every offline dispense is listed under Settings → Offline for a
 * stock reconciliation. Runs inside runOnce, so a retry records nothing twice.
 */
export async function applyOfflineDispense(tx: Tx, actor: StockActor, input: OfflineDispenseInput): Promise<OpResult> {
  if (actor.role !== "pharmacist" && actor.role !== "super_admin") return { status: 403, body: { error: "Only the pharmacy dispenses prescriptions" } };
  // The same hand-over sent again under another key: already recorded.
  const [seen] = await tx.select({ id: offlineDispenses.id }).from(offlineDispenses).where(eq(offlineDispenses.id, input.id));
  if (seen) return { status: 200, body: { id: input.id, flags: [] } };

  const flags: string[] = [];
  // Never later than now: a PC clock running fast doesn't date stock into the future.
  const movedAt = new Date(Math.min(new Date(input.dispensedAt).getTime(), Date.now()));
  let prescriptionId: string | null = input.prescriptionId;
  let patientId = input.patientId;

  const [rx] = await tx.select({ patientId: formRecords.patientId, status: formRecords.status, type: formRecords.type }).from(formRecords).where(eq(formRecords.id, input.prescriptionId));
  if (!rx || rx.type !== "prescription") {
    flags.push("The prescription is no longer on the system");
    prescriptionId = null;
  } else {
    patientId = rx.patientId;
    if (rx.status !== "completed") flags.push("The prescription had been reopened as a draft by the time this arrived");
    const [before] = await tx
      .select({ movedAt: stockMovements.movedAt, by: user.name })
      .from(stockMovements)
      .innerJoin(user, eq(user.id, stockMovements.movedBy))
      .where(and(eq(stockMovements.prescriptionId, input.prescriptionId), isNull(stockMovements.voidedAt)))
      .orderBy(asc(stockMovements.movedAt))
      .limit(1);
    if (before) flags.push(`Already dispensed by ${before.by} on ${when.format(before.movedAt)}: the drugs may have been handed over twice`);
  }
  if (patientId && !prescriptionId) {
    const [p] = await tx.select({ id: patients.id }).from(patients).where(eq(patients.id, patientId));
    if (!p) patientId = null;
  }

  const drugs = new Map(
    (await tx.select({ id: inventoryItems.id, isStocked: inventoryItems.isStocked }).from(inventoryItems).where(inArray(inventoryItems.id, input.lines.map((l) => l.drugId)))).map((d) => [d.id, d.isStocked]),
  );
  for (const l of input.lines) if (!drugs.get(l.drugId)) flags.push(`${l.name} is not under stock control now: not counted`);

  const counted = input.lines.filter((l) => drugs.get(l.drugId));
  const result = counted.length ? await dispenseStock(tx, actor, { lines: counted, prescriptionId, patientId, movedAt }) : { allocations: [], warnings: [] };
  flags.push(...result.warnings);

  await tx.insert(offlineDispenses).values({
    id: input.id,
    prescriptionId,
    patientId,
    patientName: input.patientName,
    dispensedBy: actor.id,
    deviceId: input.deviceId,
    clientDispensedAt: movedAt,
    lines: input.lines,
    flags,
  });
  await logEvent({
    tx,
    category: "billing",
    action: "stock.dispensed_offline",
    summary: `${actor.name} dispensed to ${input.patientName} with no internet; recorded when it arrived${flags.length ? `, ${flags.length} difference${flags.length === 1 ? "" : "s"}` : ""}. Stock to be reconciled`,
    actorId: actor.id,
    actorLabel: actor.name,
    actorRoleAtTime: actor.role,
    targetType: prescriptionId ? "form_record" : "drug",
    targetId: prescriptionId ?? input.lines[0]!.drugId,
    metadata: { offlineDispenseId: input.id, deviceId: input.deviceId, dispensedAt: movedAt.toISOString(), flags },
  });
  return { status: 200, body: { id: input.id, allocations: result.allocations, flags } };
}
