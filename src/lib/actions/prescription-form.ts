"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import {
  defaultPrescriptionData,
  prescriptionDataSchema,
  type PrescriptionData,
} from "@/lib/validators/prescription";
import { createDraftPatient } from "@/lib/actions/patients";
import { buildSearchText } from "@/lib/search";
import { getSavedSignatureUrl } from "@/lib/signature";

export type PrescriptionFormBundle = {
  recordId: string;
  status: "draft" | "completed";
  updatedAt: string;
  /** Step 54: the version this page was rendered from; null for a form made on a PC and not yet sent. */
  version: number | null;
  savedSignatureUrl: string | null;
  /** Step 62: the signed-in doctor, the prescriber when the form has none yet. */
  userName: string;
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
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "prescription")))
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
