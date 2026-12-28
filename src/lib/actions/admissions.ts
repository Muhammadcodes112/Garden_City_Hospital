"use server";

import { and, asc, eq, ilike, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCashierDb } from "@/db/cashier";
import { billingSettings, patients, statementColumns } from "@/db/schema";
import { allows, requireCan, type Action } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import {
  admitPatient,
  approveBill,
  dischargeAdmission,
  getBillForDesk,
  isBillApprovalRequired,
  listAdmissions,
  prepareBill,
  settleBillAs,
  type AdmissionRow,
} from "@/lib/admissions";
import { ENTRY_CATEGORIES, type EntryCategory } from "@/lib/account-labels";
import { getBillingSettings, type BillingSettings } from "@/lib/accounts";
import type { PaymentMode } from "@/lib/validators/cashier";

// Admissions and bills run on the restricted cashier_app connection: the
// board is shared by the cashier, clinical staff and management, and none of
// it needs clinical data.

type Result = { success: true } | { success: false; error: string };

async function actor(action: Action) {
  const session = await requireCan(action);
  return { id: session.user.id, name: session.user.name, role: session.role };
}

function done(): Result {
  revalidatePath("/admissions");
  return { success: true };
}

/** A board row. Amounts are null for a role without admissions.billing (Step 37): stripped here, not hidden in the UI. */
export type AdmissionBoardRow = Omit<AdmissionRow, "liveTotalKobo" | "bill"> & {
  liveTotalKobo: number | null;
  bill: (Omit<NonNullable<AdmissionRow["bill"]>, "balanceKobo"> & { balanceKobo: number | null }) | null;
};

function boardRow(r: AdmissionRow, money: boolean): AdmissionBoardRow {
  if (money) return r;
  return { ...r, liveTotalKobo: null, bill: r.bill ? { ...r.bill, balanceKobo: null } : null };
}

export type AdmissionsPageData = {
  current: AdmissionBoardRow[];
  recent: AdmissionBoardRow[];
  approvalRequired: boolean;
  /** What the viewer may do on the board (Step 37). */
  viewer: { role: string; canAdmit: boolean; canBill: boolean; canOpenAccount: boolean };
};

export async function getAdmissionsPageData(): Promise<AdmissionsPageData> {
  const { role } = await requireCan("admissions.view");
  const client = getCashierDb();
  const [current, recent, approvalRequired] = await Promise.all([
    listAdmissions(client),
    listAdmissions(client, { recentDischarged: 15 }),
    isBillApprovalRequired(client),
  ]);
  const money = allows(role, "admissions.billing");
  return {
    current: current.map((r) => boardRow(r, money)),
    recent: recent.map((r) => boardRow(r, money)),
    approvalRequired,
    viewer: { role, canAdmit: allows(role, "admissions.manage"), canBill: money, canOpenAccount: allows(role, "billing.cover") },
  };
}

/**
 * Step 41: the stays the cashier bills, for the Cashier desk. The cashier no
 * longer opens /admissions; preparing, printing and settling the discharge
 * bill all happen at the desk.
 */
export async function getDeskDischarges(): Promise<AdmissionBoardRow[]> {
  await requireCan("admissions.billing");
  return listAdmissions(getCashierDb());
}

export type AdmitCandidate = { id: string; name: string; hospitalNumber: string; age: string; sex: string; status: string };

export async function searchPatientsToAdmit(query: string): Promise<AdmitCandidate[]> {
  await requireCan("admissions.manage");
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (words.length === 0) return [];
  const rows = await getCashierDb()
    .select({
      id: patients.id,
      firstNames: patients.firstNames,
      surname: patients.surname,
      hospitalNumber: patients.hospitalNumber,
      age: patients.age,
      sex: patients.sex,
      status: patients.status,
    })
    .from(patients)
    .where(and(...words.map((w) => or(ilike(patients.surname, `%${w}%`), ilike(patients.firstNames, `%${w}%`), ilike(patients.hospitalNumber, `%${w}%`)))))
    .orderBy(asc(patients.surname))
    .limit(10);
  return rows.map((r) => ({
    id: r.id,
    name: `${r.firstNames} ${r.surname}`.trim(),
    hospitalNumber: r.hospitalNumber,
    age: r.age ?? "",
    sex: r.sex ?? "",
    status: r.status ?? "",
  }));
}

export async function admitPatientAction(input: { patientId: string; ward: string; bed: string; admittedAt: string }): Promise<Result> {
  const a = await actor("admissions.manage");
  const res = await admitPatient(getCashierDb(), a, input);
  return res.ok ? done() : { success: false, error: res.error };
}

export async function prepareBillAction(admissionId: string, dischargeDate: string): Promise<{ success: true; billId: string; billNo: string } | { success: false; error: string }> {
  const a = await actor("admissions.billing");
  const res = await prepareBill(getCashierDb(), a, admissionId, dischargeDate || null);
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/admissions");
  return { success: true, billId: res.value.billId, billNo: res.value.billNo };
}

export async function approveBillAction(billId: string): Promise<Result> {
  const a = await actor("admissions.billing");
  const res = await approveBill(getCashierDb(), a, billId);
  return res.ok ? done() : { success: false, error: res.error };
}

export async function dischargeAction(admissionId: string): Promise<Result> {
  const a = await actor("admissions.manage");
  const res = await dischargeAdmission(getCashierDb(), a, admissionId);
  return res.ok ? done() : { success: false, error: res.error };
}

// ---------------------------------------------------------------------------
// The cashier desk: settle a bill
// ---------------------------------------------------------------------------

export type DeskBill = NonNullable<Awaited<ReturnType<typeof getBillForDesk>>>;

export async function getDeskBill(billId: string): Promise<DeskBill | null> {
  await requireCan("cashier.desk");
  if (!/^[0-9a-f-]{36}$/i.test(billId)) return null;
  return getBillForDesk(getCashierDb(), billId);
}

export async function settleBill(input: {
  billId: string;
  payerName: string;
  paymentMode: PaymentMode;
  tellerOrTransferRef?: string;
  chequeNo?: string;
  /** Step 54: from the desk PC's block. */
  receiptNo?: number;
  deviceId?: string;
}): Promise<{ success: true; receiptId: string | null; receiptNo: string | null; paidKobo: number } | { success: false; error: string }> {
  const session = await requireCan("cashier.desk");
  const role = session.role as "cashier" | "super_admin";
  if (role === "cashier" && (typeof input.receiptNo !== "number" || typeof input.deviceId !== "string")) {
    return { success: false, error: "This desk page is out of date. Reload it to settle bills." };
  }
  const res = await settleBillAs({ id: session.user.id, name: session.user.name, role }, input, getCashierDb());
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/admissions");
  return { success: true, ...res.value };
}

// ---------------------------------------------------------------------------
// Settings (super admin): the approval gate and the statement's columns
// ---------------------------------------------------------------------------

export type StatementColumnSetting = { category: EntryCategory; label: string; sortOrder: number; enabled: boolean };

export async function getBillingDocumentSettings(): Promise<{ approvalRequired: boolean; columns: StatementColumnSetting[] } & BillingSettings> {
  await requireCan("management");
  const [approvalRequired, columns, billing] = await Promise.all([
    isBillApprovalRequired(db),
    db.select().from(statementColumns).orderBy(asc(statementColumns.sortOrder)),
    getBillingSettings(db),
  ]);
  return { approvalRequired, columns, ...billing };
}

export async function setBillApprovalRequired(required: boolean): Promise<Result> {
  const session = await requireCan("management");
  await db.transaction(async (tx) => {
    await tx
      .update(billingSettings)
      .set({ billApprovalRequired: required, updatedBy: session.user.id, updatedAt: new Date() })
      .where(eq(billingSettings.id, "default"));
    await logEvent({
      tx,
      category: "billing",
      action: "billing_setting.approval_gate",
      summary: `${session.user.name} turned ${required ? "ON" : "OFF"} management approval of discharge bills`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: "super_admin",
      targetType: "billing_settings",
      targetId: "default",
      metadata: { billApprovalRequired: required },
    });
  });
  revalidatePath("/price-list");
  return { success: true };
}

export async function saveStatementColumns(columns: StatementColumnSetting[]): Promise<Result> {
  const session = await requireCan("management");
  const clean = columns.filter((c) => ENTRY_CATEGORIES.includes(c.category));
  if (clean.some((c) => c.enabled && !c.label.trim())) return { success: false, error: "Every column shown needs a heading" };
  if (!clean.some((c) => c.enabled)) return { success: false, error: "Show at least one column" };
  await db.transaction(async (tx) => {
    for (const [i, c] of clean.entries()) {
      await tx
        .insert(statementColumns)
        .values({ category: c.category, label: c.label.trim().toUpperCase(), sortOrder: i + 1, enabled: c.enabled })
        .onConflictDoUpdate({ target: statementColumns.category, set: { label: c.label.trim().toUpperCase(), sortOrder: i + 1, enabled: c.enabled } });
    }
    await logEvent({
      tx,
      category: "billing",
      action: "billing_setting.statement_columns",
      summary: `${session.user.name} set the statement columns to ${clean.filter((c) => c.enabled).map((c) => c.label.trim().toUpperCase()).join(" | ")}`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: "super_admin",
      targetType: "billing_settings",
      targetId: "statement_columns",
      metadata: { columns: clean },
    });
  });
  revalidatePath("/price-list");
  return { success: true };
}
