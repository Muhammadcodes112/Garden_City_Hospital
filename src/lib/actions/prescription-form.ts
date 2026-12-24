"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, inventoryItems, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, countChangedFields, type ActorRole } from "@/lib/activity";
import {
  defaultPrescriptionData,
  prescriptionCompleteSchema,
  prescriptionDataSchema,
  type PrescriptionData,
} from "@/lib/validators/prescription";
import { draftPatientSchema, patientSchema, type PatientInput } from "@/lib/validators/patient";
import { createDraftPatient } from "@/lib/actions/patients";
import { buildSearchText } from "@/lib/search";
import { getSavedSignatureUrl } from "@/lib/signature";
import { autopostCompletedForm } from "@/lib/accounts";

export type PrescriptionFormBundle = {
  recordId: string;
  status: "draft" | "completed";
  updatedAt: string;
  savedSignatureUrl: string | null;
  /** Step 37: false for a nurse, who reads the form but cannot change it. */
  canEdit: boolean;
  /** Step 37: a nurse records doses on the medication chart; a doctor reads it. */
  canAdminister: boolean;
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
  data: PrescriptionData;
};

export async function createPrescriptionDraftRecord(): Promise<{ recordId: string }> {
  const session = await requireCan("clinical.write");
  const { patientId } = await createDraftPatient();
  const data = defaultPrescriptionData();
  const savedSignatureUrl = await getSavedSignatureUrl(session.user.id);
  if (savedSignatureUrl) {
    data.prescriberSignature = { mode: "image", data: savedSignatureUrl };
  }
  const patientRow = await db.select().from(patients).where(eq(patients.id, patientId)).limit(1);
  const searchText = patientRow[0] ? buildSearchText(patientRow[0], data, "prescription") : "";

  const [record] = await db
    .insert(formRecords)
    .values({
      type: "prescription",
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
    summary: `${actorLabel} created a new prescription`,
    actorId: session.user.id,
    actorRoleAtTime: actorRole,
    actorLabel,
    targetType: "form_record",
    targetId: record!.id,
    metadata: { formType: "prescription" },
  });

  return { recordId: record!.id };
}

export async function getPrescriptionFormRecord(
  recordId: string,
): Promise<PrescriptionFormBundle | null> {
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
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "prescription")))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    recordId: row.recordId,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    savedSignatureUrl: await getSavedSignatureUrl(session.user.id),
    canEdit: allows(session.role, "clinical.write"),
    canAdminister: allows(session.role, "medication.administer"),
    data: prescriptionDataSchema.parse(row.data),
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

export type SavePrescriptionFormInput = {
  recordId: string;
  patient: PatientInput & { id: string };
  data: PrescriptionData;
};

export async function savePrescriptionForm(
  input: SavePrescriptionFormInput,
): Promise<{ updatedAt: string }> {
  const session = await requireCan("clinical.write");
  const patientParsed = draftPatientSchema.parse(input.patient);
  const dataParsed = prescriptionDataSchema.parse(input.data);

  const existing = await getPrescriptionFormRecord(input.recordId);
  if (!existing) throw new Error("Prescription form not found");
  if (existing.status === "completed") throw new Error("Completed forms cannot be edited");

  await db
    .update(patients)
    .set({ ...patientParsed, updatedAt: new Date() })
    .where(eq(patients.id, input.patient.id));

  const searchText = buildSearchText(patientParsed, dataParsed, "prescription");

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
      summary: `${session.user.name} edited a prescription (${changedFields} field${changedFields === 1 ? "" : "s"} changed)`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "prescription", changedFields },
    });
  }

  return { updatedAt: updated!.updatedAt.toISOString() };
}

export async function completePrescriptionForm(
  input: SavePrescriptionFormInput,
): Promise<{ success: true; updatedAt: string } | { success: false; error: string }> {
  const session = await requireCan("clinical.write");
  try {

    const patientResult = patientSchema.safeParse(input.patient);
    if (!patientResult.success) {
      const issue = patientResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please fill in all required patient info";
      return { success: false, error: `Patient Info Required: ${msg}` };
    }

    const dataResult = prescriptionCompleteSchema.safeParse(input.data);
    if (!dataResult.success) {
      const issue = dataResult.error.issues[0];
      const msg = issue ? `${issue.message}` : "Please fill in required drug items and prescriber name";
      return { success: false, error: `Prescription Incomplete: ${msg}` };
    }

    const patientParsed = patientResult.data;
    const dataParsed = dataResult.data;

    const existing = await getPrescriptionFormRecord(input.recordId);
    if (!existing) return { success: false, error: "Prescription form not found" };
    if (existing.status === "completed") return { success: false, error: "Form is already completed" };

    await db
      .update(patients)
      .set({ ...patientParsed, updatedAt: new Date() })
      .where(eq(patients.id, input.patient.id));

    const searchText = buildSearchText(patientParsed, dataParsed, "prescription");
    const now = new Date();
    // Each catalogue drug on the prescription counts once, so the picker learns
    // what the hospital actually prescribes. Same transaction as the completion.
    const drugIds = [...new Set(dataParsed.items.map((i) => i.inventoryItemId).filter((id): id is string => Boolean(id)))];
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
      if (drugIds.length) {
        await tx
          .update(inventoryItems)
          .set({ dispenseCount: sql`${inventoryItems.dispenseCount} + 1` })
          .where(inArray(inventoryItems.id, drugIds));
      }
      // Step 29: the drugs' charge on the patient's account, when the hospital has turned it on.
      await autopostCompletedForm(
        tx,
        { id: session.user.id, name: session.user.name, role: session.role },
        { recordId: input.recordId, type: "prescription", patientId: input.patient.id, data: dataParsed },
      );
      return row;
    });

    await logEvent({
      category: "records",
      action: "record.completed",
      summary: `${session.user.name} completed a prescription`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { formType: "prescription" },
    });

    return { success: true, updatedAt: updated!.updatedAt.toISOString() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to mark as completed";
    return { success: false, error: msg };
  }
}

const COMMON_DRUGS = [
  "Paracetamol",
  "Amoxicillin",
  "Artemether / Lumefantrine (Coartem)",
  "Ciprofloxacin",
  "Metronidazole (Flagyl)",
  "Ibuprofen",
  "Omeprazole",
  "Azithromycin",
  "Cefuroxime",
  "Augmentin (Amoxicillin/Clavulanate)",
  "Tramadol",
  "Diclofenac Sodium",
  "Cetirizine",
  "Loperamide",
  "Prednisolone",
  "Hyoscine Butylbromide (Buscopan)",
  "Vitamin C",
  "Multivitamin",
  "Folic Acid",
  "Ferrous Sulphate",
];

export async function getDrugAutocompleteSuggestions(query: string): Promise<string[]> {
  await requireCan("clinical.write");
  const q = query.trim().toLowerCase();
  if (!q) return COMMON_DRUGS.slice(0, 10);

  const rows = await db
    .select({ data: formRecords.data })
    .from(formRecords)
    .where(eq(formRecords.type, "prescription"))
    .limit(50);

  const set = new Set<string>();
  for (const row of rows) {
    const data = row.data as { items?: { drugName?: string }[] };
    if (Array.isArray(data?.items)) {
      for (const item of data.items) {
        if (item.drugName && item.drugName.toLowerCase().includes(q)) {
          set.add(item.drugName.trim());
        }
      }
    }
  }

  for (const d of COMMON_DRUGS) {
    if (d.toLowerCase().includes(q)) {
      set.add(d);
    }
  }

  return Array.from(set).slice(0, 15);
}
