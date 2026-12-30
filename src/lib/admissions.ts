import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { allows } from "@/lib/permissions";
import { alias } from "drizzle-orm/pg-core";
import {
  accountEntries,
  accounts,
  admissions,
  billingSettings,
  dischargeBills,
  patients,
  statementColumns,
  user,
} from "@/db/schema";
import { notify } from "@/lib/notifications/in-app";
import { logEvent } from "@/lib/activity";
import { formatKobo, koboToNairaInput } from "@/lib/money";
import { getAccountSummary, lagosToday, type Client, type LedgerActor, type LedgerResult } from "@/lib/accounts";
import { recordAccountPaymentAs } from "@/lib/cashier-service";
import { buildStatement, type StatementColumn } from "@/lib/statement";
import { formatBillNo, type MedicalBillDoc } from "@/lib/pdf-templates/medical-bill";
import type { StatementDoc } from "@/lib/pdf-templates/statement";
import type { EntryCategory, EntryKind } from "@/lib/account-labels";
import type { PaymentMode } from "@/lib/validators/cashier";

/**
 * Admissions and the Medical Bill (Step 30). A bill covers one patient's
 * stay: the entries carrying its admission_id (postEntries tags them while
 * the stay is open). Preparing a bill FREEZES its entry list and figures in
 * `snapshot`; anything posted afterwards needs a revised bill. Everything
 * here runs on the caller's client (the restricted cashier_app connection
 * from the screens), and every step writes an activity event.
 */

type Tx = Parameters<Parameters<Client["transaction"]>[0]>[0];
const fail = (status: 400 | 403 | 404 | 409, error: string) => ({ ok: false, status, error }) as const;

function actorFields(a: LedgerActor) {
  return { actorId: a.id, actorLabel: a.name, actorRoleAtTime: a.role };
}

export type BillSnapshot = {
  patientName: string;
  fileNo: string;
  phone: string;
  admittedAt: string;
  dischargeDate: string;
  ward: string;
  totalKobo: number;
  depositKobo: number;
  balanceKobo: number;
  entries: { id: string; entryDate: string; kind: EntryKind; category: EntryCategory; description: string; amountKobo: number }[];
  preparedByName: string;
};

const CHARGE_KINDS: EntryKind[] = ["charge", "adjustment"];

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Discharge waits for management's approval unless the hospital turns the gate off. Default: on. */
export async function isBillApprovalRequired(client: Client): Promise<boolean> {
  const [row] = await client.select({ on: billingSettings.billApprovalRequired }).from(billingSettings).where(eq(billingSettings.id, "default"));
  return row?.on ?? true;
}

export async function getStatementColumns(client: Client): Promise<StatementColumn[]> {
  return client
    .select({ category: statementColumns.category, label: statementColumns.label })
    .from(statementColumns)
    .where(eq(statementColumns.enabled, true))
    .orderBy(asc(statementColumns.sortOrder));
}

// ---------------------------------------------------------------------------
// Admit
// ---------------------------------------------------------------------------

export async function admitPatient(
  client: Client,
  actor: LedgerActor,
  input: { patientId: string; ward: string; bed?: string | null; admittedAt?: string | null },
): Promise<LedgerResult<{ admissionId: string }>> {
  if (!allows(actor.role, "admissions.manage")) return fail(403, "A doctor, a nurse or a super admin admits patients");
  const ward = input.ward?.trim();
  if (!ward) return fail(400, "Choose the ward");
  const admittedAt = input.admittedAt || lagosToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(admittedAt)) return fail(400, "The admission date must be a date");
  const [p] = await client
    .select({ id: patients.id, accountId: patients.accountId, name: sql<string>`${patients.firstNames} || ' ' || ${patients.surname}` })
    .from(patients)
    .where(eq(patients.id, input.patientId));
  if (!p) return fail(404, "Patient not found");
  const [open] = await client
    .select({ id: admissions.id })
    .from(admissions)
    .where(and(eq(admissions.patientId, p.id), ne(admissions.status, "discharged")));
  if (open) return fail(409, `${p.name} is already admitted`);

  const id = await client.transaction(async (tx) => {
    const [a] = await tx
      .insert(admissions)
      .values({ patientId: p.id, accountId: p.accountId, ward, bed: input.bed?.trim() || null, admittedAt, admittedBy: actor.id })
      .returning({ id: admissions.id });
    await tx.update(patients).set({ status: `Admitted · ${ward}`, updatedAt: new Date() }).where(eq(patients.id, p.id));
    await logEvent({
      tx,
      category: "billing",
      action: "admission.admitted",
      summary: `${actor.name} admitted ${p.name} to ${ward}${input.bed?.trim() ? `, bed ${input.bed.trim()}` : ""} on ${admittedAt}`,
      ...actorFields(actor),
      targetType: "admission",
      targetId: a!.id,
      metadata: { patientId: p.id, accountId: p.accountId, ward, bed: input.bed ?? null, admittedAt },
    });
    // Step 57: the ward's nurses are told.
    await notify(tx, { roles: ["nurse"] }, {
      kind: "ward_admission",
      title: `New admission: ${p.name}`,
      body: `${ward}${input.bed?.trim() ? `, bed ${input.bed.trim()}` : ""} · admitted by ${actor.name}`,
      link: "/admissions",
      relatedType: "admission",
      relatedId: a!.id,
      ward,
    });
    return a!.id;
  });
  return { ok: true, value: { admissionId: id } };
}

// ---------------------------------------------------------------------------
// The stay's live figures and the frozen bill
// ---------------------------------------------------------------------------

async function liveEntries(client: Client, admissionId: string) {
  return client
    .select({
      id: accountEntries.id,
      entryDate: accountEntries.entryDate,
      kind: accountEntries.kind,
      category: accountEntries.category,
      description: accountEntries.description,
      amountKobo: accountEntries.amountKobo,
    })
    .from(accountEntries)
    .where(and(eq(accountEntries.admissionId, admissionId), isNull(accountEntries.voidedAt)))
    .orderBy(asc(accountEntries.entryDate), asc(accountEntries.postedAt));
}

function figures(entries: { kind: EntryKind; amountKobo: number }[]) {
  let total = 0;
  let deposit = 0;
  for (const e of entries) {
    if (CHARGE_KINDS.includes(e.kind)) total += e.amountKobo;
    else if (e.kind === "deposit" || e.kind === "payment") deposit += -e.amountKobo;
  }
  return { totalKobo: total, depositKobo: deposit, balanceKobo: total - deposit };
}

/** True when the stay's charges no longer match what the bill froze (a late charge, or one voided). */
function chargesChanged(snapshot: BillSnapshot, live: { id: string; kind: EntryKind }[]): boolean {
  const frozen = new Set(snapshot.entries.filter((e) => CHARGE_KINDS.includes(e.kind)).map((e) => e.id));
  const now = live.filter((e) => CHARGE_KINDS.includes(e.kind)).map((e) => e.id);
  return now.length !== frozen.size || now.some((id) => !frozen.has(id));
}

/**
 * Prepares the Medical Bill: freezes the stay's entries and figures. If the
 * stay already has a bill that isn't settled, this is a REVISED bill that
 * supersedes it. With the approval gate on it awaits management; off, it is
 * approved as prepared.
 */
export async function prepareBill(
  client: Client,
  actor: LedgerActor,
  admissionId: string,
  dischargeDate?: string | null,
): Promise<LedgerResult<{ billId: string; billNo: string; revised: boolean }>> {
  if (!allows(actor.role, "admissions.billing")) return fail(403, "The cashier or a super admin prepares the bill");
  const preparer = alias(user, "preparer");
  const [a] = await client
    .select({
      id: admissions.id,
      status: admissions.status,
      patientId: admissions.patientId,
      accountId: admissions.accountId,
      ward: admissions.ward,
      admittedAt: admissions.admittedAt,
      currentBillId: admissions.dischargeBillId,
      patientName: sql<string>`${patients.firstNames} || ' ' || ${patients.surname}`,
      phone: sql<string>`coalesce(nullif(${patients.phone}, ''), ${accounts.holderPhone}, '')`,
      fileNo: accounts.hospitalNo,
    })
    .from(admissions)
    .innerJoin(patients, eq(admissions.patientId, patients.id))
    .innerJoin(accounts, eq(admissions.accountId, accounts.id))
    .where(eq(admissions.id, admissionId));
  if (!a) return fail(404, "Admission not found");
  if (a.status === "discharged") return fail(409, "This patient has already been discharged");
  const date = dischargeDate || lagosToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(400, "The discharge date must be a date");
  if (date < a.admittedAt) return fail(400, "The discharge date is before the admission date");

  let previous: { id: string; billNo: number; status: string } | undefined;
  if (a.currentBillId) {
    [previous] = await client
      .select({ id: dischargeBills.id, billNo: dischargeBills.billNo, status: dischargeBills.status })
      .from(dischargeBills)
      .where(eq(dischargeBills.id, a.currentBillId));
    if (previous?.status === "settled") return fail(409, "This stay's bill is already settled");
  }

  const entries = await liveEntries(client, admissionId);
  const f = figures(entries);
  if (f.totalKobo < 0) return fail(400, "Credits on this stay exceed its charges: check the ledger before billing");
  const [{ name: preparedByName }] = await client.select({ name: preparer.name }).from(preparer).where(eq(preparer.id, actor.id));
  const snapshot: BillSnapshot = {
    patientName: a.patientName.trim(),
    fileNo: a.fileNo,
    phone: a.phone,
    admittedAt: a.admittedAt,
    dischargeDate: date,
    ward: a.ward,
    ...f,
    entries,
    preparedByName: preparedByName ?? actor.name,
  };
  const gate = await isBillApprovalRequired(client);

  const bill = await client.transaction(async (tx) => {
    const [b] = await tx
      .insert(dischargeBills)
      .values({
        admissionId,
        accountId: a.accountId,
        patientId: a.patientId,
        totalBillKobo: f.totalKobo,
        depositKobo: f.depositKobo,
        balanceKobo: f.balanceKobo,
        snapshot,
        preparedBy: actor.id,
        supersedesBillId: previous?.id ?? null,
        status: gate ? "awaiting_approval" : "approved",
      })
      .returning({ id: dischargeBills.id, billNo: dischargeBills.billNo });
    await tx.update(admissions).set({ status: "bill_pending", dischargeBillId: b!.id }).where(eq(admissions.id, admissionId));
    await logEvent({
      tx,
      category: "billing",
      action: previous ? "discharge_bill.revised" : "discharge_bill.prepared",
      summary: `${actor.name} prepared ${previous ? `revised bill ${formatBillNo(b!.billNo)} (supersedes ${formatBillNo(previous.billNo)})` : `bill ${formatBillNo(b!.billNo)}`} for ${snapshot.patientName}: total ${formatKobo(f.totalKobo)}, deposit ${formatKobo(f.depositKobo)}, balance ${formatKobo(f.balanceKobo)}${gate ? ", awaiting approval" : ""}`,
      ...actorFields(actor),
      targetType: "discharge_bill",
      targetId: b!.id,
      metadata: { admissionId, billNo: b!.billNo, supersedesBillId: previous?.id ?? null, ...f, approvalRequired: gate },
    });
    return b!;
  });
  return { ok: true, value: { billId: bill.id, billNo: formatBillNo(bill.billNo), revised: Boolean(previous) } };
}

async function currentBill(client: Client, billId: string) {
  const [b] = await client
    .select({
      id: dischargeBills.id,
      billNo: dischargeBills.billNo,
      status: dischargeBills.status,
      admissionId: dischargeBills.admissionId,
      patientId: dischargeBills.patientId,
      accountId: dischargeBills.accountId,
      snapshot: dischargeBills.snapshot,
      currentBillId: admissions.dischargeBillId,
      admissionStatus: admissions.status,
      admittedAt: admissions.admittedAt,
    })
    .from(dischargeBills)
    .innerJoin(admissions, eq(dischargeBills.admissionId, admissions.id))
    .where(eq(dischargeBills.id, billId));
  return b ? { ...b, snapshot: b.snapshot as BillSnapshot, isCurrent: b.currentBillId === b.id } : null;
}

/** Management (super admin) approves the current bill: the MGT signature. */
export async function approveBill(client: Client, actor: LedgerActor, billId: string): Promise<LedgerResult<{ approved: true }>> {
  if (actor.role !== "super_admin") return fail(403, "Only management (a super admin) approves bills");
  const b = await currentBill(client, billId);
  if (!b) return fail(404, "Bill not found");
  if (!b.isCurrent) return fail(409, "A revised bill has replaced this one: approve that instead");
  if (b.status !== "awaiting_approval") return fail(409, `This bill is ${b.status.replace("_", " ")}`);
  await client.transaction(async (tx) => {
    await tx.update(dischargeBills).set({ status: "approved", approvedBy: actor.id, approvedAt: new Date() }).where(eq(dischargeBills.id, billId));
    await logEvent({
      tx,
      category: "billing",
      action: "discharge_bill.approved",
      summary: `${actor.name} approved bill ${formatBillNo(b.billNo)} for ${b.snapshot.patientName} (balance ${formatKobo(b.snapshot.balanceKobo)})`,
      ...actorFields(actor),
      targetType: "discharge_bill",
      targetId: billId,
      metadata: { billNo: b.billNo, admissionId: b.admissionId },
    });
    // Step 57: the cashier can now settle it.
    await notify(tx, { roles: ["cashier"] }, {
      kind: "bill_approved",
      title: `Bill ${formatBillNo(b.billNo)} approved: ${b.snapshot.patientName}`,
      body: `Ready to settle · balance ${formatKobo(b.snapshot.balanceKobo)}`,
      link: "/cashier",
      relatedType: "discharge_bill",
      relatedId: billId,
    });
  });
  return { ok: true, value: { approved: true } };
}

/** Why the stay can't be discharged yet, or null when it can. */
export async function dischargeBlocker(client: Client, admissionId: string): Promise<string | null> {
  const [a] = await client.select({ status: admissions.status, billId: admissions.dischargeBillId }).from(admissions).where(eq(admissions.id, admissionId));
  if (!a) return "Admission not found";
  if (a.status === "discharged") return "This patient has already been discharged";
  if (!a.billId) return "Prepare the bill before discharging";
  const b = await currentBill(client, a.billId);
  if (!b) return "Prepare the bill before discharging";
  if (b.status !== "approved" && b.status !== "settled") return `Bill ${formatBillNo(b.billNo)} is not approved yet: management must approve it before discharge`;
  if (chargesChanged(b.snapshot, await liveEntries(client, admissionId))) {
    return `Charges changed after bill ${formatBillNo(b.billNo)} was prepared: prepare a revised bill`;
  }
  return null;
}

async function closeStay(tx: Tx, actor: LedgerActor, admissionId: string, how: string) {
  const [a] = await tx
    .select({ patientId: admissions.patientId, billId: admissions.dischargeBillId, admittedAt: admissions.admittedAt, admittedBy: admissions.admittedBy })
    .from(admissions)
    .where(eq(admissions.id, admissionId));
  const [b] = await tx.select({ snapshot: dischargeBills.snapshot }).from(dischargeBills).where(eq(dischargeBills.id, a!.billId!));
  const snap = b!.snapshot as BillSnapshot;
  await tx.update(admissions).set({ status: "discharged", dischargedAt: snap.dischargeDate }).where(eq(admissions.id, admissionId));
  await tx.update(patients).set({ status: "Discharged", updatedAt: new Date() }).where(eq(patients.id, a!.patientId));
  await logEvent({
    tx,
    category: "billing",
    action: "admission.discharged",
    summary: `${actor.name} discharged ${snap.patientName} (${how})`,
    ...actorFields(actor),
    targetType: "admission",
    targetId: admissionId,
    metadata: { patientId: a!.patientId, dischargeDate: snap.dischargeDate, billId: a!.billId },
  });
  // Step 57: the doctor who admitted them is told.
  await notify(tx, { users: [a!.admittedBy] }, {
    kind: "admission_discharged",
    title: `Discharged: ${snap.patientName}`,
    body: `Discharged by ${actor.name} (${how})`,
    link: "/admissions",
    relatedType: "admission",
    relatedId: admissionId,
  });
}

/**
 * Discharge with the balance left on the account (the sponsor settles later).
 * Refused until the current bill is approved and still matches the charges.
 */
export async function dischargeAdmission(client: Client, actor: LedgerActor, admissionId: string): Promise<LedgerResult<{ discharged: true }>> {
  if (!allows(actor.role, "admissions.manage")) return fail(403, "A doctor, a nurse or a super admin discharges patients");
  const blocker = await dischargeBlocker(client, admissionId);
  if (blocker) return fail(409, blocker);
  await client.transaction((tx) => closeStay(tx, actor, admissionId, "balance left on the account"));
  return { ok: true, value: { discharged: true } };
}

/**
 * The patient settles the bill at the desk: a receipt for the balance AND a
 * payment entry on the account (the balance drops by exactly what was paid),
 * then the bill is settled and the stay closes as discharged. A bill whose
 * deposits already cover it settles with no money taken.
 */
export async function settleBillAs(
  actor: LedgerActor & { role: "cashier" | "super_admin" },
  input: { billId: string; payerName: string; paymentMode: PaymentMode; tellerOrTransferRef?: string; chequeNo?: string; receiptNo?: number; deviceId?: string },
  client: Client,
): Promise<LedgerResult<{ receiptId: string | null; receiptNo: string | null; paidKobo: number }>> {
  if (actor.role !== "cashier") return fail(403, "Bills are settled at the cashier desk");
  const b = await currentBill(client, input.billId);
  if (!b) return fail(404, "Bill not found");
  if (!b.isCurrent) return fail(409, "A revised bill has replaced this one");
  if (b.status === "settled") return fail(409, "This bill is already settled");
  const blocker = await dischargeBlocker(client, b.admissionId);
  if (blocker) return fail(409, blocker);
  // Deposits taken after the bill was prepared lower what is left to pay.
  const live = figures(await liveEntries(client, b.admissionId));
  const due = live.balanceKobo;

  try {
    return await client.transaction(async (tx) => {
      let receipt: { receiptId: string; receiptNo: string } | null = null;
      if (due > 0) {
        const paid = await recordAccountPaymentAs(
          actor,
          {
            accountId: b.accountId,
            patientId: b.patientId,
            kind: "payment",
            amount: koboToNairaInput(due),
            payerName: input.payerName,
            paymentMode: input.paymentMode,
            tellerOrTransferRef: input.tellerOrTransferRef,
            chequeNo: input.chequeNo,
            // Step 54: the number from the desk PC's block.
            receiptNo: input.receiptNo,
            deviceId: input.deviceId,
          },
          tx,
        );
        if (paid.status !== 200) throw new SettleFailed(paid.status, paid.body.error);
        receipt = paid.body;
      }
      await tx.update(dischargeBills).set({ status: "settled" }).where(eq(dischargeBills.id, b.id));
      await logEvent({
        tx,
        category: "billing",
        action: "discharge_bill.settled",
        summary: `${actor.name} settled bill ${formatBillNo(b.billNo)} for ${b.snapshot.patientName}: ${due > 0 ? `${formatKobo(due)} paid, receipt ${receipt!.receiptNo}` : "nothing left to pay"}`,
        ...actorFields(actor),
        targetType: "discharge_bill",
        targetId: b.id,
        metadata: { billNo: b.billNo, paidKobo: Math.max(0, due), receiptId: receipt?.receiptId ?? null },
      });
      await closeStay(tx, actor, b.admissionId, `bill ${formatBillNo(b.billNo)} settled`);
      return { ok: true as const, value: { receiptId: receipt?.receiptId ?? null, receiptNo: receipt?.receiptNo ?? null, paidKobo: Math.max(0, due) } };
    });
  } catch (err) {
    if (err instanceof SettleFailed) return fail(err.status, err.message);
    throw err;
  }
}

/** What the desk needs to settle a bill: what is due now (later deposits count) and anything blocking it. */
export async function getBillForDesk(client: Client, billId: string) {
  const b = await currentBill(client, billId);
  if (!b) return null;
  const blocker = !b.isCurrent
    ? "A revised bill has replaced this one"
    : b.status === "settled"
      ? "This bill is already settled"
      : await dischargeBlocker(client, b.admissionId);
  const live = figures(await liveEntries(client, b.admissionId));
  return {
    billId: b.id,
    billNo: formatBillNo(b.billNo),
    accountId: b.accountId,
    patientName: b.snapshot.patientName,
    fileNo: b.snapshot.fileNo,
    dueKobo: Math.max(0, live.balanceKobo),
    blocker,
  };
}

class SettleFailed extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Reading: the admissions board, the printed bill, the statement
// ---------------------------------------------------------------------------

export type AdmissionRow = {
  id: string;
  patientId: string;
  patientName: string;
  fileNo: string;
  accountId: string;
  ward: string;
  bed: string | null;
  admittedAt: string;
  dischargedAt: string | null;
  status: "admitted" | "bill_pending" | "discharged";
  bill: {
    id: string;
    billNo: string;
    status: "draft" | "awaiting_approval" | "approved" | "settled";
    balanceKobo: number;
    /** Charges posted or voided since it was prepared: it needs a revised bill. */
    stale: boolean;
  } | null;
  liveTotalKobo: number;
};

export async function listAdmissions(client: Client, opts: { recentDischarged?: number } = {}): Promise<AdmissionRow[]> {
  const rows = await client
    .select({
      id: admissions.id,
      patientId: admissions.patientId,
      patientName: sql<string>`${patients.firstNames} || ' ' || ${patients.surname}`,
      fileNo: accounts.hospitalNo,
      accountId: admissions.accountId,
      ward: admissions.ward,
      bed: admissions.bed,
      admittedAt: admissions.admittedAt,
      dischargedAt: admissions.dischargedAt,
      status: admissions.status,
      billId: admissions.dischargeBillId,
    })
    .from(admissions)
    .innerJoin(patients, eq(admissions.patientId, patients.id))
    .innerJoin(accounts, eq(admissions.accountId, accounts.id))
    .where(
      opts.recentDischarged ? eq(admissions.status, "discharged") : ne(admissions.status, "discharged"),
    )
    .orderBy(opts.recentDischarged ? desc(admissions.dischargedAt) : asc(admissions.admittedAt))
    .limit(opts.recentDischarged ?? 200);

  const billIds = rows.map((r) => r.billId).filter((id): id is string => Boolean(id));
  const bills = billIds.length
    ? await client
        .select({ id: dischargeBills.id, billNo: dischargeBills.billNo, status: dischargeBills.status, balanceKobo: dischargeBills.balanceKobo, snapshot: dischargeBills.snapshot })
        .from(dischargeBills)
        .where(inArray(dischargeBills.id, billIds))
    : [];
  const out: AdmissionRow[] = [];
  for (const r of rows) {
    const live = await liveEntries(client, r.id);
    const b = bills.find((x) => x.id === r.billId);
    out.push({
      ...r,
      patientName: r.patientName.trim(),
      liveTotalKobo: figures(live).totalKobo,
      bill: b
        ? { id: b.id, billNo: formatBillNo(b.billNo), status: b.status, balanceKobo: b.balanceKobo, stale: r.status !== "discharged" && chargesChanged(b.snapshot as BillSnapshot, live) }
        : null,
    });
  }
  return out;
}

/** The printed bill, always from the frozen snapshot. */
export async function getMedicalBillDoc(client: Client, billId: string): Promise<MedicalBillDoc | null> {
  const approver = alias(user, "approver");
  const [b] = await client
    .select({
      billNo: dischargeBills.billNo,
      snapshot: dischargeBills.snapshot,
      supersedesBillId: dischargeBills.supersedesBillId,
      approvedByName: approver.name,
      id: dischargeBills.id,
    })
    .from(dischargeBills)
    .leftJoin(approver, eq(dischargeBills.approvedBy, approver.id))
    .where(eq(dischargeBills.id, billId));
  if (!b) return null;
  const snap = b.snapshot as BillSnapshot;
  const [older] = b.supersedesBillId
    ? await client.select({ billNo: dischargeBills.billNo }).from(dischargeBills).where(eq(dischargeBills.id, b.supersedesBillId))
    : [];
  const [newer] = await client.select({ billNo: dischargeBills.billNo }).from(dischargeBills).where(eq(dischargeBills.supersedesBillId, b.id));
  return {
    billNo: formatBillNo(b.billNo),
    supersedesBillNo: older ? formatBillNo(older.billNo) : null,
    supersededByBillNo: newer ? formatBillNo(newer.billNo) : null,
    patientName: snap.patientName,
    fileNo: snap.fileNo,
    phone: snap.phone,
    admittedAt: snap.admittedAt,
    dischargeDate: snap.dischargeDate,
    ward: snap.ward,
    totalKobo: snap.totalKobo,
    depositKobo: snap.depositKobo,
    balanceKobo: snap.balanceKobo,
    preparedByName: snap.preparedByName,
    approvedByName: b.approvedByName,
  };
}

/** The statement of account for a date range, from the ledger (voided entries left out). */
export async function getStatementDoc(client: Client, accountId: string, from: string, to: string): Promise<StatementDoc | null> {
  const summary = await getAccountSummary(client, accountId);
  if (!summary) return null;
  const [entries, columns] = await Promise.all([
    client
      .select({
        entryDate: accountEntries.entryDate,
        kind: accountEntries.kind,
        category: accountEntries.category,
        amountKobo: accountEntries.amountKobo,
        patientId: accountEntries.patientId,
      })
      .from(accountEntries)
      .where(and(eq(accountEntries.accountId, accountId), isNull(accountEntries.voidedAt), lte(accountEntries.entryDate, to))),
    getStatementColumns(client),
  ]);
  const { account, members } = summary;
  return {
    displayName: account.displayName,
    hospitalNo: account.hospitalNo,
    from,
    to,
    statement: buildStatement({
      entries,
      columns,
      members: members.map((m) => ({ id: m.id, label: m.label || m.name.toUpperCase(), isHolder: m.isHolder })),
      holderName: account.holderName.toUpperCase(),
      from,
      to,
    }),
  };
}
