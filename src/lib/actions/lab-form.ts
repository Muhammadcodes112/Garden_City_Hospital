"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { labRequestDataSchema, type LabRequestData } from "@/lib/validators/lab-request";
import { getSavedSignatureUrl } from "@/lib/signature";

export type LabFormBundle = {
  recordId: string;
  status: "draft" | "completed";
  updatedAt: string;
  /** Step 54: the version this page was rendered from; null for a form made on a PC and not yet sent. */
  version: number | null;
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

export async function getLabFormRecord(recordId: string): Promise<LabFormBundle | null> {
  const session = await requireCan("lab.requests");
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
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "lab")))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    recordId: row.recordId,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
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
