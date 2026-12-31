import "server-only";
import { and, asc, desc, eq, gte, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { getCashierDb } from "@/db/cashier";
import { accounts, activityEvents, admissions, appointments, cashierShifts, dischargeBills, doctors, formRecords, notifications, patients, receipts, serviceCategories, services, stockMovements, user } from "@/db/schema";
import { lagosToday } from "@/lib/accounts";
import { lagosTimeToUtc } from "@/lib/appointments/types";
import { awaitingFolderCount, awaitingFolderPayment, type AwaitingFolder } from "@/lib/registration";
import { getDispenseQueue, getStockOverview, stockAlerts } from "@/lib/stock";
import { billingSummary } from "@/lib/billing-list";
import { loadRoleSignals, reasonsFor } from "@/lib/role-review-signals";
import { dosesGivenSince, wardDoses, wardList, type WardDose, type WardPatient } from "@/lib/ward";
import { shiftStart } from "@/lib/ward-schedule";
import { STALE_SHIFT_HOURS } from "@/lib/cashier-policy";
import { getStaleShiftCount } from "@/lib/actions/cash-metrics";
import type { PatientScheme } from "@/lib/patient-scheme";
import type { PaymentArrangement } from "@/lib/payment-arrangement";
import { ROLE_LABELS, type Role, type StaffRole } from "@/lib/permissions";
import { needsPrice } from "@/lib/service-pricing";
import { withDoctorTitle } from "@/lib/doctor-title";
import { labCounts } from "@/lib/lab/work";
import { labPricesToCheck } from "@/lib/lab/catalogue-server";
import type { LabQueueRow } from "@/lib/lab/labels";

/**
 * The dashboard for each role (Step 41): each opens on the question that role
 * asks first, as four figures and two lists. Called only from the dashboard
 * page after requireCan("dashboard"); each loader reads only what its role may
 * see (the cashier through the restricted cashier connection).
 */

export type { WardDose, WardPatient };

export type TodayAppointment = { id: string; time: string; patientName: string; doctorName: string; status: string; reason: string | null };
export type RecentPatient = {
  id: string;
  name: string;
  hospitalNo: string;
  scheme: PatientScheme;
  arrangement: PaymentArrangement;
  companyName: string | null;
  schemeValidTo: string | null;
  registeredAt: string;
};
export type ShiftSplit = { mode: "cash" | "transfer" | "pos" | "cheque"; count: number; totalKobo: number }[];
export type QueueRow = { prescriptionId: string; patientName: string; hospitalNo: string; items: number; waitingSince: string };
export type DrugAttention = { key: string; name: string; issue: string; tone: "attention" | "overdue" };
export type ActivityRow = { id: string; at: string; who: string; summary: string };
export type Decision = { key: string; kind: string; text: string; href: string };

export type RoleDashboard =
  | {
      role: "reception";
      registeredToday: number;
      appointmentsToday: number;
      awaitingFolders: number;
      admitted: number;
      recent: RecentPatient[];
      appointments: TodayAppointment[];
    }
  | {
      role: "doctor";
      appointments: TodayAppointment[];
      /** False when the doctor has no bookable profile: the list is the whole clinic's. */
      ownList: boolean;
      admittedUnder: WardPatient[];
      /** Step 61: lab requests of theirs with results they haven't opened (unread result notices). */
      resultsToReview: number;
      formsThisWeek: number;
    }
  | { role: "nurse"; ward: WardPatient[]; doses: WardDose[]; givenThisShift: number }
  | {
      role: "laboratory";
      /** Oldest first: the table under the figures. */
      waiting: LabQueueRow[];
      inProgress: number;
      completedToday: number;
      /** Step 60: the lab's own requests for cash patients, not yet paid at the cashier. */
      awaitingPayment: number;
    }
  | {
      role: "cashier";
      shift: { openedAt: string; openingFloatKobo: number; split: ShiftSplit; receiptCount: number } | null;
      awaiting: AwaitingFolder[];
      billedNotPaid: { count: number; balanceKobo: number };
    }
  | {
      role: "pharmacist";
      queue: QueueRow[];
      low: number;
      expiring: { batches: number; valueKobo: number };
      dispensedToday: number;
      attention: DrugAttention[];
    }
  | {
      role: "super_admin";
      cashTodayKobo: number;
      patientsSeen: number;
      onWard: number;
      owedKobo: number;
      /** Step 42: desk services with no price, so the cashier types a figure from memory. */
      unpriced: string[];
      activity: ActivityRow[];
      decisions: Decision[];
    };

function todayBounds(): { start: Date; end: Date } {
  const start = lagosTimeToUtc(lagosToday(), "00:00");
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/** Monday 00:00, Lagos, of this week. */
function weekStart(): Date {
  const today = lagosToday();
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return new Date(lagosTimeToUtc(today, "00:00").getTime() - ((dow + 6) % 7) * 86_400_000);
}

const count = sql<number>`count(*)::int`;

async function todaysAppointments(doctorUserId?: string): Promise<TodayAppointment[]> {
  const { start, end } = todayBounds();
  const rows = await db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      patientName: appointments.patientName,
      doctorName: doctors.fullName,
      status: appointments.status,
      reason: appointments.reason,
    })
    .from(appointments)
    .innerJoin(doctors, eq(appointments.doctorId, doctors.id))
    .where(
      and(
        gte(appointments.startsAt, start),
        lt(appointments.startsAt, end),
        ne(appointments.status, "cancelled"),
        doctorUserId ? eq(doctors.userId, doctorUserId) : undefined,
      ),
    )
    .orderBy(asc(appointments.startsAt));
  return rows.map((r) => ({
    id: r.id,
    time: r.startsAt.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" }),
    patientName: r.patientName,
    doctorName: withDoctorTitle(r.doctorName),
    status: r.status,
    reason: r.reason,
  }));
}

async function admittedCount(): Promise<number> {
  const [r] = await db.select({ n: count }).from(admissions).where(ne(admissions.status, "discharged"));
  return r?.n ?? 0;
}

async function reception(): Promise<RoleDashboard> {
  const { start } = todayBounds();
  const notDraft = sql`${patients.hospitalNumber} NOT LIKE 'DRAFT-%'`;
  const [[registered], list, awaiting, admitted, recent] = await Promise.all([
    db.select({ n: count }).from(patients).where(and(gte(patients.createdAt, start), notDraft)),
    todaysAppointments(),
    awaitingFolderCount(db),
    admittedCount(),
    db
      .select({
        id: patients.id,
        name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})`,
        hospitalNo: patients.hospitalNumber,
        scheme: patients.scheme,
        arrangement: sql<PaymentArrangement>`coalesce(${patients.paymentArrangement}, ${accounts.paymentArrangement})`,
        companyName: patients.companyName,
        schemeValidTo: patients.schemeValidTo,
        createdAt: patients.createdAt,
      })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(notDraft)
      .orderBy(desc(patients.createdAt))
      .limit(10),
  ]);
  return {
    role: "reception",
    registeredToday: registered?.n ?? 0,
    appointmentsToday: list.length,
    awaitingFolders: awaiting,
    admitted,
    recent: recent.map((r) => ({ ...r, registeredAt: r.createdAt.toISOString() })),
    appointments: list,
  };
}

async function doctor(userId: string): Promise<RoleDashboard> {
  // A doctor linked to a bookable profile sees their own clinic; otherwise the day's whole list.
  const [mine] = await db.select({ id: doctors.id }).from(doctors).where(eq(doctors.userId, userId)).limit(1);
  const [list, ward, [results], [week]] = await Promise.all([
    todaysAppointments(mine ? userId : undefined),
    wardList(),
    db
      .select({ n: sql<number>`count(distinct ${notifications.relatedId})::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.kind, "lab_result"), isNull(notifications.readAt))),
    db.select({ n: count }).from(formRecords).where(and(eq(formRecords.createdBy, userId), gte(formRecords.createdAt, weekStart()), isNull(formRecords.deletedAt))),
  ]);
  return {
    role: "doctor",
    appointments: list,
    ownList: Boolean(mine),
    admittedUnder: ward.filter((w) => w.admittedBy === userId),
    resultsToReview: results?.n ?? 0,
    formsThisWeek: week?.n ?? 0,
  };
}

async function nurse(): Promise<RoleDashboard> {
  const now = new Date();
  const ward = await wardList(now);
  const [doses, given] = await Promise.all([wardDoses(ward, now), dosesGivenSince(shiftStart(now))]);
  return { role: "nurse", ward, doses, givenThisShift: given };
}

async function cashier(userId: string): Promise<RoleDashboard> {
  const client = getCashierDb();
  const [[shift], awaiting, [billed]] = await Promise.all([
    client
      .select({ id: cashierShifts.id, openedAt: cashierShifts.openedAt, openingFloatKobo: cashierShifts.openingFloatKobo })
      .from(cashierShifts)
      .where(and(eq(cashierShifts.cashierId, userId), eq(cashierShifts.status, "open")))
      .limit(1),
    awaitingFolderPayment(client),
    client
      .select({ n: count, balance: sql<number>`coalesce(sum(${dischargeBills.balanceKobo}), 0)::bigint` })
      .from(dischargeBills)
      .innerJoin(admissions, eq(admissions.dischargeBillId, dischargeBills.id))
      .where(and(eq(dischargeBills.status, "approved"), sql`${dischargeBills.balanceKobo} > 0`)),
  ]);
  let current: Extract<RoleDashboard, { role: "cashier" }>["shift"] = null;
  if (shift) {
    const byMode = await client
      .select({ mode: receipts.paymentMode, n: count, total: sql<number>`coalesce(sum(${receipts.totalKobo}), 0)::bigint` })
      .from(receipts)
      .where(and(eq(receipts.shiftId, shift.id), eq(receipts.status, "issued")))
      .groupBy(receipts.paymentMode);
    const split = (["cash", "transfer", "pos", "cheque"] as const).map((mode) => {
      const r = byMode.find((b) => b.mode === mode);
      return { mode, count: r?.n ?? 0, totalKobo: Number(r?.total ?? 0) };
    });
    current = {
      openedAt: shift.openedAt.toISOString(),
      openingFloatKobo: shift.openingFloatKobo,
      split,
      receiptCount: split.reduce((s, m) => s + m.count, 0),
    };
  }
  return { role: "cashier", shift: current, awaiting, billedNotPaid: { count: billed?.n ?? 0, balanceKobo: Number(billed?.balance ?? 0) } };
}

async function pharmacy(): Promise<RoleDashboard> {
  const { start } = todayBounds();
  const [rows, queue, [dispensed]] = await Promise.all([
    getStockOverview(db, { withCost: true }),
    getDispenseQueue(db),
    db
      .select({ n: sql<number>`count(distinct coalesce(${stockMovements.prescriptionId}::text, ${stockMovements.id}::text))::int` })
      .from(stockMovements)
      .where(and(eq(stockMovements.kind, "dispense"), isNull(stockMovements.voidedAt), gte(stockMovements.movedAt, start))),
  ]);
  const alerts = stockAlerts(rows);
  const within30 = alerts.expiring.find((e) => e.days === 30)!;
  const today = lagosToday();
  const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
  const label = (name: string, strength: string) => [name, strength].filter(Boolean).join(" ");
  const fmt = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const attention: DrugAttention[] = [
    ...alerts.expired.map((e) => ({ key: `x-${e.batchId}`, name: e.name, issue: `Batch ${e.batchNo} expired ${fmt(e.expiryDate)} · ${e.remaining} left`, tone: "overdue" as const })),
    ...alerts.negative.map((n) => ({ key: `n-${n.id}`, name: n.name, issue: `${n.onHand} on hand: count it`, tone: "overdue" as const })),
    ...rows
      .filter((r) => r.isStocked)
      .flatMap((r) =>
        r.batches
          .filter((b) => b.expiryDate >= today && b.expiryDate <= soon)
          .map((b) => ({ key: `e-${b.id}`, name: label(r.name, r.strength), issue: `Batch ${b.batchNo} expires ${fmt(b.expiryDate)} · ${b.remaining} left`, tone: "overdue" as const })),
      ),
    ...alerts.low.map((l) => ({ key: `l-${l.id}`, name: l.name, issue: `${l.onHand} on hand · reorder at ${l.reorderLevel}`, tone: "attention" as const })),
  ];
  return {
    role: "pharmacist",
    queue: queue
      .map((q) => ({ prescriptionId: q.prescriptionId, patientName: q.patientName, hospitalNo: q.hospitalNo, items: q.items.length, waitingSince: q.completedAt }))
      .sort((a, b) => a.waitingSince.localeCompare(b.waitingSince)),
    low: alerts.low.length,
    expiring: { batches: within30.batches, valueKobo: within30.valueKobo ?? 0 },
    dispensedToday: dispensed?.n ?? 0,
    attention,
  };
}

async function superAdmin(): Promise<RoleDashboard> {
  const { start } = todayBounds();
  const [[cash], [seen], onWard, summary, activity, staff, signals, bills, rows, stale] = await Promise.all([
    db
      .select({ total: sql<number>`coalesce(sum(${receipts.totalKobo}), 0)::bigint` })
      .from(receipts)
      .where(and(eq(receipts.status, "issued"), gte(receipts.issuedAt, start))),
    // Seen = a clinical form written for them today.
    db
      .select({ n: sql<number>`count(distinct ${formRecords.patientId})::int` })
      .from(formRecords)
      .where(and(gte(formRecords.createdAt, start), isNull(formRecords.deletedAt))),
    admittedCount(),
    billingSummary(db),
    db
      .select({ id: activityEvents.id, at: activityEvents.occurredAt, who: activityEvents.actorLabel, summary: activityEvents.summary })
      .from(activityEvents)
      .orderBy(desc(activityEvents.occurredAt))
      .limit(14),
    db
      .select({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt, banned: user.banned, deletedAt: user.deletedAt })
      .from(user)
      .where(isNull(user.deletedAt)),
    loadRoleSignals(),
    db
      .select({ id: dischargeBills.id, billNo: dischargeBills.billNo, balanceKobo: dischargeBills.balanceKobo, name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})` })
      .from(dischargeBills)
      .innerJoin(patients, eq(dischargeBills.patientId, patients.id))
      .where(eq(dischargeBills.status, "awaiting_approval"))
      .orderBy(asc(dischargeBills.preparedAt)),
    getStockOverview(db, { withCost: false }),
    getStaleShiftCount(),
  ]);
  const [unpriced, labPrices] = await Promise.all([unpricedDeskServices(), labPricesToCheck()]);
  const roleLabel = (r: string | null) => ROLE_LABELS[(r ?? "patient") as Role] ?? r;
  const decisions: Decision[] = [
    ...staff.flatMap((u) => {
      const reasons = reasonsFor(u, signals);
      return reasons.length ? [{ key: `r-${u.id}`, kind: "Role", text: `${u.name} (${roleLabel(u.role)}): ${reasons[0]}`, href: "/settings?tab=users" }] : [];
    }),
    ...bills.map((b) => ({ key: `b-${b.id}`, kind: "Bill", text: `Bill Nº ${String(b.billNo).padStart(6, "0")} for ${b.name} awaits approval`, href: "/admissions" })),
    ...stockAlerts(rows).low.map((l) => ({ key: `d-${l.id}`, kind: "Stock", text: `${l.name}: ${l.onHand} on hand, reorder at ${l.reorderLevel}`, href: "/pharmacy" })),
    // Step 60: lab prices nobody has confirmed yet (the seven ₦30,000 haematology tests and the hormones).
    ...(labPrices > 0
      ? [{ key: "lab-prices", kind: "Price", text: `${labPrices} lab test price${labPrices === 1 ? "" : "s"} to check: confirm or correct each on Tests & prices`, href: "/lab-tests" }]
      : []),
    ...(stale > 0
      ? [{ key: "stale", kind: "Shift", text: `${stale} cashier shift${stale === 1 ? " has" : "s have"} been open over ${STALE_SHIFT_HOURS} hours`, href: "/settings?tab=metrics" }]
      : []),
  ];
  return {
    role: "super_admin",
    cashTodayKobo: Number(cash?.total ?? 0),
    patientsSeen: seen?.n ?? 0,
    onWard,
    owedKobo: summary.totalOwedKobo,
    unpriced,
    activity: activity.map((a) => ({ id: a.id, at: a.at.toISOString(), who: a.who ?? "System", summary: a.summary })),
    decisions,
  };
}

/** Active services the desk can't charge until a super admin prices them (src/lib/service-pricing.ts, Step 49). */
async function unpricedDeskServices(): Promise<string[]> {
  const rows = await db
    .select({ name: services.name, priceKobo: services.priceKobo, allowCustomAmount: services.allowCustomAmount, category: serviceCategories.name })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(and(eq(services.active, true), lte(services.priceKobo, 0)))
    .orderBy(asc(serviceCategories.sortOrder), asc(services.sortOrder));
  return rows.filter((r) => needsPrice(r, r.category)).map((r) => r.name);
}

/** Step 59: what's waiting, what's being run, what's done today. Payment as a chip, never an amount. */
async function laboratory(): Promise<RoleDashboard> {
  const c = await labCounts();
  return { role: "laboratory", waiting: c.waiting, inProgress: c.inProgress, completedToday: c.completedToday, awaitingPayment: c.awaitingPayment };
}

export async function loadRoleDashboard(role: StaffRole, userId: string): Promise<RoleDashboard> {
  switch (role) {
    case "reception":
      return reception();
    case "doctor":
      return doctor(userId);
    case "nurse":
      return nurse();
    case "cashier":
      return cashier(userId);
    case "pharmacist":
      return pharmacy();
    case "laboratory":
      return laboratory();
    case "super_admin":
      return superAdmin();
  }
}

