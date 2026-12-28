"use server";

import { eq, ilike, inArray, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { can, getRole, requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import { PatientDeletionBlocked, deletePatientsCascade } from "@/lib/patient-deletion";
import { registerPatient } from "@/lib/accounts";
import { patientSchema, type PatientInput } from "@/lib/validators/patient";
import { personName } from "@/lib/person-name";

export type PatientRow = {
  id: string;
  surname: string;
  firstNames: string;
  age: string;
  sex: string;
  phone: string;
  address: string;
  hospitalNumber: string;
};

/** Identity only: every staff role may find a patient (Step 37). */
export async function searchPatients(query: string): Promise<PatientRow[]> {
  await requireCan("patients.search");
  const q = query.trim();
  if (q.length < 2) return [];

  const pattern = `%${q}%`;
  const rows = await db
    .select()
    .from(patients)
    .where(
      or(
        ilike(patients.surname, pattern),
        ilike(patients.firstNames, pattern),
        ilike(patients.hospitalNumber, pattern),
      ),
    )
    .limit(30);

  return rows
    .filter(
      (r) => !r.hospitalNumber.startsWith("DRAFT-") || r.hospitalNumber.toLowerCase().includes(q.toLowerCase()),
    )
    .map((r) => ({
      id: r.id,
      surname: r.surname,
      firstNames: r.firstNames,
      age: r.age ?? "",
      sex: r.sex ?? "",
      phone: r.phone ?? "",
      address: r.address ?? "",
      hospitalNumber: r.hospitalNumber,
    }));
}

export async function upsertPatientForForm(
  patientId: string | null,
  input: PatientInput,
): Promise<{ patientId: string }> {
  const session = await requireCan("clinical.write");
  // A brand-new patient is a registration: reception's (or a super admin's) job.
  if (!patientId) can(session, "patients.register");
  const raw = patientSchema.parse(input);
  // Step 49: stored without titles, in natural case.
  const parsed = { ...raw, surname: personName(raw.surname), firstNames: personName(raw.firstNames) };

  if (patientId) {
    await db
      .update(patients)
      .set({
        ...parsed,
        updatedAt: new Date(),
      })
      .where(eq(patients.id, patientId));
    return { patientId };
  }

  return { patientId: await registerOnOwnAccount(session, parsed) };
}

/** A patient created from a form gets their own individual account under the number typed. */
async function registerOnOwnAccount(
  session: Awaited<ReturnType<typeof requireCan>>,
  values: Omit<PatientInput, "hospitalNumber"> & { hospitalNumber: string },
): Promise<string> {
  const { hospitalNumber, ...rest } = values;
  const actor = { id: session.user.id, name: session.user.name, role: getRole(session) };
  return db.transaction(async (tx) => {
    const res = await registerPatient(tx, actor, rest, { mode: "new", account: { type: "individual", hospitalNo: hospitalNumber } });
    if (!res.ok) throw new Error(res.error);
    return res.value.patientId;
  });
}

/** Super-admin-only bulk delete, used by the Patients page's multi-select action bar. */
export async function bulkDeletePatients(patientIds: string[]): Promise<{ count: number; error?: string }> {
  const session = await requireCan("patients.delete");
  if (!patientIds || patientIds.length === 0) return { count: 0 };

  const rows = await db
    .select({ id: patients.id, surname: patients.surname, firstNames: patients.firstNames, hospitalNumber: patients.hospitalNumber })
    .from(patients)
    .where(inArray(patients.id, patientIds));
  if (rows.length === 0) return { count: 0 };

  const actorLabel = session.user.name;
  const actorRole: ActorRole = session.role;

  try {
    await db.transaction(async (tx) => {
      await deletePatientsCascade(tx, rows.map((r) => r.id));

      for (const row of rows) {
        await logEvent({
          tx,
          category: "records",
          action: "patient.deleted",
          summary: `${actorLabel} deleted patient file ${row.firstNames} ${row.surname} (${row.hospitalNumber}) (bulk action)`,
          actorId: session.user.id,
          actorRoleAtTime: actorRole,
          actorLabel,
          targetType: "patient",
          targetId: row.id,
          metadata: { bulk: true, bulkCount: rows.length },
        });
      }
    });
  } catch (err) {
    // Thrown errors lose their message in production server actions; return it instead.
    if (err instanceof PatientDeletionBlocked) return { count: 0, error: err.message };
    throw err;
  }

  revalidatePath("/patients");
  revalidatePath("/dashboard");
  return { count: rows.length };
}

/** The placeholder patient a new form starts on (DRAFT-...): not a registration, never awaits a folder fee. */
export async function createDraftPatient(): Promise<{ patientId: string; hospitalNumber: string }> {
  const session = await requireCan("clinical.write");
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  const hospitalNumber = `DRAFT-${suffix}`;
  const patientId = await registerOnOwnAccount(session, { surname: "", firstNames: "", age: "", sex: "", phone: "", address: "", hospitalNumber });
  return { patientId, hospitalNumber };
}
