"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import {
  defaultMedicalReportData,
  medicalReportDataSchema,
  type MedicalReportData,
} from "@/lib/validators/medical-report";
import { createDraftPatient } from "@/lib/actions/patients";
import { buildSearchText } from "@/lib/search";
import { getSavedSignatureUrl } from "@/lib/signature";

export type MedicalReportFormBundle = {
  recordId: string;
  status: "draft" | "completed";
  updatedAt: string;
  /** Step 54: the version this page was rendered from; null for a form made on a PC and not yet sent. */
  version: number | null;
  savedSignatureUrl: string | null;
  /** Step 62: the signed-in doctor: "Seen by" when the report has no name yet. */
  userName: string;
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
      version: formRecords.version,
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
    version: row.version,
    savedSignatureUrl: await getSavedSignatureUrl(session.user.id),
    userName: session.user.name,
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
