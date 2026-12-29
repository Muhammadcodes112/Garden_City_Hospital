/**
 * Step 56: a clinical screen never draws data it can't prove belongs to the patient
 * named at the top. Every record handed to a patient view carries its patient id; the
 * view checks it against the patient it is showing and refuses on any mismatch.
 * Pure (no React, no Sentry) so scripts/test-step56.ts can inject a wrong record.
 */
export const RECORD_MISMATCH_MESSAGE = "This record does not belong to this patient — reloading";

export type Mismatch = { expected: string; found: string; where: string };

/** The first id that isn't `expected`, or null when every one matches. A missing id is a mismatch. */
export function findMismatch(expected: string, ids: (string | null | undefined)[], where: string): Mismatch | null {
  for (const id of ids) if (id !== expected) return { expected, found: id ?? "(none)", where };
  return null;
}

type WithPatientId = { patientId?: string | null };

/** /api/patients/[id] as a patient view receives it: the patient and everything listed under them. */
export function historyMismatch(
  patientId: string,
  data: { patient?: { id?: string | null } | null; records?: WithPatientId[]; vitals?: WithPatientId[]; receipts?: WithPatientId[]; payments?: WithPatientId[] },
): Mismatch | null {
  return (
    findMismatch(patientId, [data.patient?.id], "patient history: patient") ??
    findMismatch(patientId, (data.records ?? []).map((r) => r.patientId), "patient history: records") ??
    findMismatch(patientId, (data.vitals ?? []).map((r) => r.patientId), "patient history: vitals") ??
    findMismatch(patientId, (data.receipts ?? []).map((r) => r.patientId), "patient history: receipts") ??
    findMismatch(patientId, (data.payments ?? []).map((r) => r.patientId), "patient history: payments")
  );
}
