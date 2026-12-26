import "server-only";
import { and, asc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { admissions, formRecords, medicationAdministrations, patientVitals, patients } from "@/db/schema";
import { lagosToday } from "@/lib/accounts";
import { lagosTimeToUtc } from "@/lib/appointments/types";
import { prescriptionDataSchema } from "@/lib/validators/prescription";
import { doseItemKey, type DoseSlot } from "@/lib/validators/medication-chart";
import { doseState, lagosMinutes, slotsForFrequency, type DoseState } from "@/lib/ward-schedule";

/**
 * Step 41: the ward as the nurse works it. Everyone admitted, with their last
 * observations, and today's doses from their prescriptions. Callers check the
 * role first (clinical.read at least): this reads clinical data.
 */

/** Admitted with no observations for this long: overdue. */
export const OBSERVATIONS_DUE_HOURS = 6;

export type WardPatient = {
  admissionId: string;
  patientId: string;
  patientName: string;
  hospitalNo: string;
  ward: string;
  bed: string | null;
  admittedAt: string;
  admittedBy: string;
  lastObservedAt: string | null;
  temperature: string | null;
  bloodPressure: string | null;
  pulse: number | null;
  spo2: number | null;
  obsOverdue: boolean;
};

export async function wardList(now = new Date()): Promise<WardPatient[]> {
  const rows = await db
    .select({
      admissionId: admissions.id,
      patientId: admissions.patientId,
      name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})`,
      hospitalNo: patients.hospitalNumber,
      ward: admissions.ward,
      bed: admissions.bed,
      admittedAt: admissions.admittedAt,
      admittedBy: admissions.admittedBy,
    })
    .from(admissions)
    .innerJoin(patients, eq(admissions.patientId, patients.id))
    .where(and(isNull(admissions.dischargedAt), ne(admissions.status, "discharged")))
    .orderBy(asc(admissions.ward), asc(admissions.bed));
  if (!rows.length) return [];
  // The latest reading per patient.
  const last = await db
    .selectDistinctOn([patientVitals.patientId], {
      patientId: patientVitals.patientId,
      at: patientVitals.recordedAt,
      temperature: patientVitals.temperature,
      bloodPressure: patientVitals.bloodPressure,
      pulse: patientVitals.pulse,
      spo2: patientVitals.spo2,
    })
    .from(patientVitals)
    .where(inArray(patientVitals.patientId, rows.map((r) => r.patientId)))
    .orderBy(patientVitals.patientId, sql`${patientVitals.recordedAt} desc`);
  const lastBy = new Map(last.map((l) => [l.patientId, l]));
  const cutoff = now.getTime() - OBSERVATIONS_DUE_HOURS * 3_600_000;
  return rows.map((r) => {
    const v = lastBy.get(r.patientId);
    return {
      admissionId: r.admissionId,
      patientId: r.patientId,
      patientName: r.name,
      hospitalNo: r.hospitalNo,
      ward: r.ward,
      bed: r.bed,
      admittedAt: r.admittedAt,
      admittedBy: r.admittedBy,
      lastObservedAt: v ? v.at.toISOString() : null,
      temperature: v?.temperature ?? null,
      bloodPressure: v?.bloodPressure ?? null,
      pulse: v?.pulse ?? null,
      spo2: v?.spo2 ?? null,
      obsOverdue: !v || v.at.getTime() < cutoff,
    };
  });
}

export type WardDose = {
  formRecordId: string;
  itemId: string;
  slot: DoseSlot;
  patientId: string;
  patientName: string;
  ward: string;
  bed: string | null;
  drug: string;
  /** "500mg · oral" */
  directions: string;
  state: DoseState;
  recordedByName: string | null;
  reason: string | null;
};

/**
 * Today's doses for everyone on the ward: each completed prescription written
 * since the patient was admitted, each line in the slots its frequency calls
 * for, with what was recorded against it today.
 */
export async function wardDoses(ward: WardPatient[], now = new Date()): Promise<WardDose[]> {
  if (!ward.length) return [];
  const byPatient = new Map(ward.map((w) => [w.patientId, w]));
  const scripts = await db
    .select({ id: formRecords.id, patientId: formRecords.patientId, data: formRecords.data, createdAt: formRecords.createdAt })
    .from(formRecords)
    .where(
      and(
        eq(formRecords.type, "prescription"),
        eq(formRecords.status, "completed"),
        isNull(formRecords.deletedAt),
        inArray(formRecords.patientId, [...byPatient.keys()]),
      ),
    )
    .orderBy(asc(formRecords.createdAt));
  const current = scripts.filter((s) => {
    const w = byPatient.get(s.patientId);
    return w && s.createdAt.getTime() >= lagosTimeToUtc(w.admittedAt, "00:00").getTime();
  });
  if (!current.length) return [];

  const today = lagosToday();
  const recorded = await db
    .select({
      formRecordId: medicationAdministrations.formRecordId,
      itemId: medicationAdministrations.itemId,
      slot: medicationAdministrations.slot,
      given: medicationAdministrations.given,
      reason: medicationAdministrations.reason,
      recordedByName: medicationAdministrations.recordedByName,
    })
    .from(medicationAdministrations)
    .where(and(eq(medicationAdministrations.date, today), inArray(medicationAdministrations.formRecordId, current.map((s) => s.id))));
  const key = (f: string, i: string, s: string) => `${f}|${i}|${s}`;
  const rec = new Map(recorded.map((r) => [key(r.formRecordId, r.itemId, r.slot), r]));
  const nowMins = lagosMinutes(now);

  const doses: WardDose[] = [];
  for (const s of current) {
    const w = byPatient.get(s.patientId)!;
    const parsed = prescriptionDataSchema.safeParse(s.data);
    if (!parsed.success) continue;
    parsed.data.items.forEach((item, i) => {
      if (!item.drugName.trim()) return;
      const itemId = doseItemKey(item, i);
      for (const slot of slotsForFrequency(item.frequency)) {
        const r = rec.get(key(s.id, itemId, slot));
        doses.push({
          formRecordId: s.id,
          itemId,
          slot,
          patientId: w.patientId,
          patientName: w.patientName,
          ward: w.ward,
          bed: w.bed,
          drug: [item.drugName, item.strength].filter(Boolean).join(" "),
          directions: [item.dose, item.route].filter(Boolean).join(" · "),
          state: doseState(slot, r, nowMins),
          recordedByName: r?.recordedByName ?? null,
          reason: r?.reason ?? null,
        });
      }
    });
  }
  return doses;
}

/** Doses recorded as given since `since` (the start of the nurse's shift). */
export async function dosesGivenSince(since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(medicationAdministrations)
    .where(and(eq(medicationAdministrations.given, true), gte(medicationAdministrations.recordedAt, since)));
  return row?.n ?? 0;
}
