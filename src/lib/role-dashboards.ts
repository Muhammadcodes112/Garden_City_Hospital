import "server-only";
import { and, asc, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { getCashierDb } from "@/db/cashier";
import { admissions, appointments, doctors, patientVitals, patients, receipts } from "@/db/schema";
import { lagosToday } from "@/lib/accounts";
import { lagosTimeToUtc } from "@/lib/appointments/types";
import { awaitingFolderPayment, type AwaitingFolder } from "@/lib/registration";
import { getDispenseQueue, getStockOverview, stockAlerts, type DispenseQueueItem } from "@/lib/stock";
import type { StaffRole } from "@/lib/permissions";

/**
 * The dashboard for each role (Step 37). A super admin keeps the overview
 * (src/lib/dashboard.ts); every other role gets the few lists their day runs
 * on. Called only from the dashboard page, after requireCan("dashboard"):
 * each loader reads only what that role may see.
 */

/** Admitted with no observations for this long: overdue on the nurse's dashboard. */
export const OBSERVATIONS_DUE_HOURS = 6;

export type TodayAppointment = { id: string; time: string; patientName: string; doctorName: string; status: string; reason: string | null };
export type WardPatient = {
  admissionId: string;
  patientId: string;
  patientName: string;
  hospitalNo: string;
  ward: string;
  bed: string | null;
  admittedAt: string;
  lastObservedAt: string | null;
};

export type RoleDashboard =
  | { role: "doctor"; appointments: TodayAppointment[]; admitted: WardPatient[] }
  | { role: "nurse"; ward: WardPatient[]; overdue: WardPatient[] }
  | { role: "reception"; appointments: TodayAppointment[]; awaiting: AwaitingFolder[] }
  | {
      role: "cashier";
      shift: { openedAt: string; receiptCount: number; totalKobo: number } | null;
      todayKobo: number;
      todayReceipts: number;
      awaiting: AwaitingFolder[];
    }
  | {
      role: "pharmacist";
      low: { id: string; name: string; onHand: number; reorderLevel: number }[];
      expiring: { drugId: string; name: string; batchNo: string; expiryDate: string; remaining: number }[];
      queue: DispenseQueueItem[];
    };

function todayBounds(): { start: Date; end: Date } {
  const today = lagosToday();
  const start = lagosTimeToUtc(today, "00:00");
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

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
    doctorName: r.doctorName,
    status: r.status,
    reason: r.reason,
  }));
}

async function wardList(): Promise<WardPatient[]> {
  const rows = await db
    .select({
      admissionId: admissions.id,
      patientId: admissions.patientId,
      firstNames: patients.firstNames,
      surname: patients.surname,
      hospitalNo: patients.hospitalNumber,
      ward: admissions.ward,
      bed: admissions.bed,
      admittedAt: admissions.admittedAt,
    })
    .from(admissions)
    .innerJoin(patients, eq(admissions.patientId, patients.id))
    .where(and(isNull(admissions.dischargedAt), ne(admissions.status, "discharged")))
    .orderBy(asc(admissions.ward), asc(admissions.bed));
  if (!rows.length) return [];
  const last = await db
    .select({ patientId: patientVitals.patientId, at: sql<Date>`max(${patientVitals.recordedAt})` })
    .from(patientVitals)
    .where(inArray(patientVitals.patientId, rows.map((r) => r.patientId)))
    .groupBy(patientVitals.patientId);
  const lastBy = new Map(last.map((l) => [l.patientId, new Date(l.at).toISOString()]));
  return rows.map((r) => ({
    admissionId: r.admissionId,
    patientId: r.patientId,
    patientName: `${r.firstNames} ${r.surname}`.trim(),
    hospitalNo: r.hospitalNo,
    ward: r.ward,
    bed: r.bed,
    admittedAt: r.admittedAt,
    lastObservedAt: lastBy.get(r.patientId) ?? null,
  }));
}

export function observationsOverdue(ward: WardPatient[], now = Date.now()): WardPatient[] {
  const cutoff = now - OBSERVATIONS_DUE_HOURS * 3_600_000;
  return ward.filter((w) => !w.lastObservedAt || Date.parse(w.lastObservedAt) < cutoff);
}

async function cashierToday(cashierId: string) {
  const client = getCashierDb();
  const { start } = todayBounds();
  const [today] = await client
    .select({ n: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${receipts.totalKobo}), 0)::bigint` })
    .from(receipts)
    .where(and(eq(receipts.issuedBy, cashierId), eq(receipts.status, "issued"), gte(receipts.issuedAt, start)));
  return { todayKobo: Number(today?.total ?? 0), todayReceipts: today?.n ?? 0 };
}

export async function loadRoleDashboard(
  role: Exclude<StaffRole, "super_admin">,
  userId: string,
  openShift: () => Promise<{ openedAt: string; receiptCount: number; totalKobo: number } | null>,
): Promise<RoleDashboard> {
  switch (role) {
    case "doctor": {
      // A doctor linked to a bookable doctor profile sees their own list; otherwise the day's whole list.
      const [mine] = await db.select({ id: doctors.id }).from(doctors).where(eq(doctors.userId, userId)).limit(1);
      const [list, admitted] = await Promise.all([todaysAppointments(mine ? userId : undefined), wardList()]);
      return { role, appointments: list, admitted };
    }
    case "nurse": {
      const ward = await wardList();
      return { role, ward, overdue: observationsOverdue(ward) };
    }
    case "reception": {
      const [list, awaiting] = await Promise.all([todaysAppointments(), awaitingFolderPayment(db)]);
      return { role, appointments: list, awaiting };
    }
    case "cashier": {
      const [shift, today, awaiting] = await Promise.all([openShift(), cashierToday(userId), awaitingFolderPayment(getCashierDb())]);
      return { role, shift, ...today, awaiting };
    }
    case "pharmacist": {
      const [rows, queue] = await Promise.all([getStockOverview(db, { withCost: false }), getDispenseQueue(db)]);
      const alerts = stockAlerts(rows);
      const today = lagosToday();
      const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
      const expiring = rows
        .filter((r) => r.isStocked)
        .flatMap((r) =>
          r.batches
            .filter((b) => b.remaining > 0 && b.expiryDate >= today && b.expiryDate <= soon)
            .map((b) => ({ drugId: r.id, name: [r.name, r.strength].filter(Boolean).join(" "), batchNo: b.batchNo, expiryDate: b.expiryDate, remaining: b.remaining })),
        )
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
      return { role, low: alerts.low, expiring, queue };
    }
  }
}
