"use server";

import { asc, desc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { inventoryItems, stockTakeLines, stockTakes, user } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import {
  adjustStock,
  dispensePrescription,
  getDispenseQueue,
  getDrugMovements,
  getStockOverview,
  receiveStock,
  recordStockTake,
  stockAlerts,
  updateStockSettings,
  writeOffExpired,
  type DispenseQueueItem,
  type DispenseResult,
  type MovementView,
  type ReceiveInput,
  type StockAlerts,
  type StockRow,
  type StockSettingsInput,
  type StockTakeInput,
} from "@/lib/stock";

// The pharmacy (Step 33): pharmacist or super admin, on the main connection.
// Cost and stock value are shown here; the cashier never reaches these actions
// (and its database role can't read unit_cost_kobo at all).

type Fail = { success: false; error: string };

async function actor() {
  const session = await requireCan("stock.manage");
  return { id: session.user.id, name: session.user.name, role: session.role };
}

function done<T extends object>(value: T): { success: true } & T {
  revalidatePath("/pharmacy");
  return { success: true, ...value };
}

export type StockTakeRecord = {
  id: string;
  takenAt: string;
  takenByName: string;
  note: string | null;
  lines: { drugName: string; expected: number; counted: number; variance: number; reason: string | null }[];
};

export type PharmacyPageData = {
  rows: StockRow[];
  alerts: StockAlerts;
  queue: DispenseQueueItem[];
  stockTakes: StockTakeRecord[];
  role: "pharmacist" | "super_admin";
};

async function recentStockTakes(limit = 20): Promise<StockTakeRecord[]> {
  const takes = await db
    .select({ id: stockTakes.id, takenAt: stockTakes.takenAt, note: stockTakes.note, takenByName: user.name })
    .from(stockTakes)
    .innerJoin(user, eq(stockTakes.takenBy, user.id))
    .orderBy(desc(stockTakes.takenAt))
    .limit(limit);
  if (takes.length === 0) return [];
  const lines = await db
    .select({
      stockTakeId: stockTakeLines.stockTakeId,
      name: inventoryItems.name,
      strength: inventoryItems.strength,
      expected: stockTakeLines.expected,
      counted: stockTakeLines.counted,
      variance: stockTakeLines.variance,
      reason: stockTakeLines.reason,
    })
    .from(stockTakeLines)
    .innerJoin(inventoryItems, eq(stockTakeLines.drugId, inventoryItems.id))
    .where(inArray(stockTakeLines.stockTakeId, takes.map((t) => t.id)))
    .orderBy(asc(inventoryItems.name));
  return takes.map((t) => ({
    id: t.id,
    takenAt: t.takenAt.toISOString(),
    takenByName: t.takenByName,
    note: t.note,
    lines: lines
      .filter((l) => l.stockTakeId === t.id)
      .map((l) => ({ drugName: [l.name, l.strength].filter(Boolean).join(" "), expected: l.expected, counted: l.counted, variance: l.variance, reason: l.reason })),
  }));
}

export async function getPharmacyPageData(): Promise<PharmacyPageData> {
  const { role } = await requireCan("pharmacy.dispense");
  const [rows, queue, takes] = await Promise.all([getStockOverview(db, { withCost: true }), getDispenseQueue(db), recentStockTakes()]);
  return { rows, alerts: stockAlerts(rows), queue, stockTakes: takes, role: role as "pharmacist" | "super_admin" };
}

export async function getDrugHistory(drugId: string): Promise<MovementView[]> {
  await requireCan("stock.manage");
  if (!/^[0-9a-f-]{36}$/i.test(drugId)) return [];
  return getDrugMovements(db, drugId);
}

export async function saveStockSettings(drugId: string, input: StockSettingsInput): Promise<{ success: true } | Fail> {
  const a = await actor();
  const res = await updateStockSettings(db, a, drugId, input);
  return res.ok ? done({}) : { success: false, error: res.error };
}

export async function receiveStockAction(input: ReceiveInput): Promise<({ success: true } & { units: number }) | Fail> {
  const a = await actor();
  const res = await receiveStock(db, a, input);
  return res.ok ? done({ units: res.value.units }) : { success: false, error: res.error };
}

export async function stockTakeAction(input: StockTakeInput): Promise<({ success: true } & { adjusted: number }) | Fail> {
  const a = await actor();
  const res = await recordStockTake(db, a, input);
  return res.ok ? done({ adjusted: res.value.adjusted }) : { success: false, error: res.error };
}

export async function writeOffAction(batchIds: string[]): Promise<({ success: true } & { units: number; lossKobo: number }) | Fail> {
  const a = await actor();
  const res = await writeOffExpired(db, a, batchIds);
  return res.ok ? done({ units: res.value.units, lossKobo: res.value.lossKobo }) : { success: false, error: res.error };
}

export async function adjustStockAction(input: Parameters<typeof adjustStock>[2]): Promise<{ success: true } | Fail> {
  const a = await actor();
  const res = await adjustStock(db, a, input);
  return res.ok ? done({}) : { success: false, error: res.error };
}

export async function dispensePrescriptionAction(
  prescriptionId: string,
  quantities: { drugId: string; quantity: number }[],
): Promise<({ success: true } & DispenseResult) | Fail> {
  const a = await actor();
  const res = await dispensePrescription(db, a, prescriptionId, quantities);
  return res.ok ? done(res.value) : { success: false, error: res.error };
}
