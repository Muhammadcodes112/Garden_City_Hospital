"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, countChangedFields, type ActorRole } from "@/lib/activity";
import {
  defaultMedicalReportData,
  medicalReportCompleteSchema,
  medicalReportDataSchema,
  type MedicalReportData,
} from "@/lib/validators/medical-report";
import { draftPatientSchema, patientSchema, type PatientInput } from "@/lib/validators/patient";
import { createDraftPatient } from "@/lib/actions/patients";
import { buildSearchText } from "@/lib/search";
import { getSavedSignatureUrl } from "@/lib/signature";

export type MedicalReportFormBundle = {
  recordId: string;
  status: "draft" | "completed";
  updatedAt: string;
  savedSignatureUrl: string | null;
  /** Step 37: false for a nurse, who reads the form but cannot change it. */
  canEdit: boolean;
  patient: {
    id: string;
    surname: string;
    firstNames: string;
    age: string;
    sex: string;
    phone: string;
    address: string;
    hospitalNumber: string;
  };
  data: MedicalReportData;
};

async function generateRefNo(): Promise<string> {
  const currentYear = new Date().getFullYear();
  const rows = await db
    .select({ id: formRecords.id })
    .from(formRecords)
    .where(eq(formRecords.type, "medical_report"));

  const seq = (rows.length + 1).toString().padStart(4, "0");
  return `GCSH/MR/${currentYear}/${seq}`;
}

export async function createMedicalReportDraftRecord(): Promise<{ recordId: string }> {
  const session = await requireCan("clinical.write");
  const { patientId } = await createDraftPatient();
  const refNo = await generateRefNo();
  const data = defaultMedicalReportData(refNo);
  const savedSignatureUrl = await getSavedSignatureUrl(session.user.id);
  if (savedSignatureUrl) {
    data.doctorSignature = { mode: "image", data: savedSignatureUrl };
  }

  const patientRow = await db.select().from(patients).where(eq(patients.id, patientId)).limit(1);
  const searchText = patientRow[0] ? buildSearchText(patientRow[0], data, "medical_report") : "";

  const [record] = await db
    .insert(formRecords)
    .values({
      type: "medical_report",
      patientId,
      status: "draft",
      data,
      searchText,
      createdBy: session.user.id,
    })
    .returning({ id: formRecords.id });

  const actorLabel = session.user.name;
  const actorRole = (session.user as { role?: ActorRole }).role ?? null;
  await logEvent({
    category: "records",
    action: "record.created",
    summary: `${actorLabel} created a new medical report`,
    actorId: session.user.id,
    actorRoleAtTime: actorRole,
    actorLabel,
    targetType: "form_record",
    targetId: record!.id,
    metadata: { formType: "medical_report" },
  });

  return { recordId: record!.id };
}

export async function getMedicalReportFormRecord(
  recordId: string,
): Promise<MedicalReportFormBundle | null> {
  const session = await requireCan("clinical.read");
  const rows = await db
    .select({
      recordId: formRecords.id,
      status: formRecords.status,
      updatedAt: formRecords.updatedAt,
      data: formRecords.data,
      patientId: patients.id,
      surname: patients.surname,
      firstNames: patients.firstNames,
      age: patients.age,
      sex: patients.sex,
      phone: patients.phone,
      address: patients.address,
      hospitalNumber: patients.hospitalNumber,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "medical_report")))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    recordId: row.recordId,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    savedSignatureUrl: await getSavedSignatureUrl(session.user.id),
    canEdit: allows(session.role, "clinical.write"),
    data: medicalReportDataSchema.parse(row.data),
    patient: {
      id: row.patientId,
      surname: row.surname,
      firstNames: row.firstNames,
      age: row.age ?? "",
      sex: row.sex ?? "",
      phone: row.phone ?? "",
      address: row.address ?? "",
      hospitalNumber: row.hospitalNumber,
    },
  };
}

export type SaveMedicalReportFormInput = {
  recordId: string;
  patient: PatientInput & { id: string };
  data: MedicalReportData;
};

export async function saveMedicalReportForm(
  input: SaveMedicalReportFormInput,
): Promise<{ updatedAt: string }> {
  const session = await requireCan("clinical.write");
  const patientParsed = draftPatientSchema.parse(input.patient);
  const dataParsed = medicalReportDataSchema.parse(input.data);

  const existing = await getMedicalReportFormRecord(input.recordId);
  if (!existing) throw new Error("Medical report not found");
  if (existing.status === "completed") throw new Error("Completed reports cannot be edited");

  await db
    .update(patients)
    .set({ ...patientParsed, updatedAt: new Date() })
    .where(eq(patients.id, input.patient.id));

  const searchText = buildSearchText(patientParsed, dataParsed, "medical_report");

  const [updated] = await db
    .update(formRecords)
    .set({
      patientId: input.patient.id,
      data: dataParsed,
      searchText,
      updatedAt: new Date(),
    })
    .where(eq(formRecords.id, input.recordId))
    .returning({ updatedAt: formRecords.updatedAt });

  const changedFields = countChangedFields(existing.data as Record<string, unknown>, dataParsed as Record<string, unknown>);
  if (changedFields > 0) {
    await logEvent({
      category: "records",
      action: "record.edited",
      summary: `${session.user.name} edited a medical report (${changedFields} field${changedFields === 1 ? "" : "s"} changed)`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "medical_report", changedFields },
    });
  }

  return { updatedAt: updated!.updatedAt.toISOString() };
}

export async function completeMedicalReportForm(
  input: SaveMedicalReportFormInput,
): Promise<{ success: true; updatedAt: string } | { success: false; error: string }> {
  const session = await requireCan("clinical.write");
  try {

    const patientResult = patientSchema.safeParse(input.patient);
    if (!patientResult.success) {
      const issue = patientResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please fill in all required patient info";
      return { success: false, error: `Patient Info Required: ${msg}` };
    }

    const dataResult = medicalReportCompleteSchema.safeParse(input.data);
    if (!dataResult.success) {
      const issue = dataResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please fill in doctor's name and report sections";
      return { success: false, error: `Report Incomplete: ${msg}` };
    }

    const patientParsed = patientResult.data;
    const dataParsed = dataResult.data;

    const existing = await getMedicalReportFormRecord(input.recordId);
    if (!existing) return { success: false, error: "Medical report not found" };
    if (existing.status === "completed") return { success: false, error: "Report is already completed" };

    await db
      .update(patients)
      .set({ ...patientParsed, updatedAt: new Date() })
      .where(eq(patients.id, input.patient.id));

    const searchText = buildSearchText(patientParsed, dataParsed, "medical_report");
    const now = new Date();
    const [updated] = await db
      .update(formRecords)
      .set({
        patientId: input.patient.id,
        data: dataParsed,
        status: "completed",
        searchText,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(formRecords.id, input.recordId))
      .returning({ updatedAt: formRecords.updatedAt });

    await logEvent({
      category: "records",
      action: "record.completed",
      summary: `${session.user.name} completed a medical report`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "medical_report" },
    });

    return { success: true, updatedAt: updated!.updatedAt.toISOString() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to mark as completed";
    return { success: false, error: msg };
  }
}
