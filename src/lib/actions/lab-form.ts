"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, countChangedFields, type ActorRole } from "@/lib/activity";
import {
  defaultLabRequestData,
  labRequestCompleteSchema,
  labRequestDataSchema,
  type LabRequestData,
} from "@/lib/validators/lab-request";
import { draftPatientSchema, patientSchema, type PatientInput } from "@/lib/validators/patient";
import { createDraftPatient } from "@/lib/actions/patients";
import { autopostCompletedForm } from "@/lib/accounts";
import { buildSearchText } from "@/lib/search";
import { getSavedSignatureUrl } from "@/lib/signature";

export type LabFormBundle = {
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
  data: LabRequestData;
};

export async function createLabDraftRecord(): Promise<{ recordId: string }> {
  const session = await requireCan("clinical.write");
  const { patientId } = await createDraftPatient();
  const data = defaultLabRequestData();
  const savedSignatureUrl = await getSavedSignatureUrl(session.user.id);
  if (savedSignatureUrl) {
    data.doctorSignature = { mode: "image", data: savedSignatureUrl };
  }
  const patientRow = await db.select().from(patients).where(eq(patients.id, patientId)).limit(1);
  const searchText = patientRow[0] ? buildSearchText(patientRow[0], data, "lab") : "";

  const [record] = await db
    .insert(formRecords)
    .values({
      type: "lab",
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
    summary: `${actorLabel} created a new lab request`,
    actorId: session.user.id,
    actorRoleAtTime: actorRole,
    actorLabel,
    targetType: "form_record",
    targetId: record!.id,
    metadata: { formType: "lab" },
  });

  return { recordId: record!.id };
}

export async function getLabFormRecord(recordId: string): Promise<LabFormBundle | null> {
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
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "lab")))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    recordId: row.recordId,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    savedSignatureUrl: await getSavedSignatureUrl(session.user.id),
    canEdit: allows(session.role, "clinical.write"),
    data: labRequestDataSchema.parse(row.data),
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

export type SaveLabFormInput = {
  recordId: string;
  patient: PatientInput & { id: string };
  data: LabRequestData;
  clientUpdatedAt?: string;
};

export async function saveLabForm(input: SaveLabFormInput): Promise<{ updatedAt: string }> {
  const session = await requireCan("clinical.write");
  const patientParsed = draftPatientSchema.parse(input.patient);
  const dataParsed = labRequestDataSchema.parse(input.data);

  const existing = await getLabFormRecord(input.recordId);
  if (!existing) throw new Error("Form not found");
  if (existing.status === "completed") throw new Error("Completed forms cannot be edited");

  await db
    .update(patients)
    .set({ ...patientParsed, updatedAt: new Date() })
    .where(eq(patients.id, input.patient.id));

  const searchText = buildSearchText(patientParsed, dataParsed, "lab");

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
      summary: `${session.user.name} edited a lab request (${changedFields} field${changedFields === 1 ? "" : "s"} changed)`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "lab", changedFields },
    });
  }

  return { updatedAt: updated!.updatedAt.toISOString() };
}

export async function completeLabForm(
  input: SaveLabFormInput,
): Promise<{ success: true; updatedAt: string } | { success: false; error: string }> {
  const session = await requireCan("clinical.write");
  try {

    const patientResult = patientSchema.safeParse(input.patient);
    if (!patientResult.success) {
      const issue = patientResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please fill in all required patient info";
      return { success: false, error: `Patient Info Required: ${msg}` };
    }

    const dataResult = labRequestCompleteSchema.safeParse(input.data);
    if (!dataResult.success) {
      const issue = dataResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please select at least one test and fill in referring doctor";
      return { success: false, error: `Lab Request Incomplete: ${msg}` };
    }

    const patientParsed = patientResult.data;
    const dataParsed = dataResult.data;

    const existing = await getLabFormRecord(input.recordId);
    if (!existing) return { success: false, error: "Form not found" };
    if (existing.status === "completed") return { success: false, error: "Already completed" };

    await db
      .update(patients)
      .set({ ...patientParsed, updatedAt: new Date() })
      .where(eq(patients.id, input.patient.id));

    const searchText = buildSearchText(patientParsed, dataParsed, "lab");
    const now = new Date();
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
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
      // Step 29: the tests' charge on the patient's account, when the hospital has turned it on.
      await autopostCompletedForm(
        tx,
        { id: session.user.id, name: session.user.name, role: session.role },
        { recordId: input.recordId, type: "lab", patientId: input.patient.id, data: dataParsed },
      );
      return row;
    });

    await logEvent({
      category: "records",
      action: "record.completed",
      summary: `${session.user.name} completed a lab request`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "lab" },
    });

    return { success: true, updatedAt: updated!.updatedAt.toISOString() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to mark as completed";
    return { success: false, error: msg };
  }
}
