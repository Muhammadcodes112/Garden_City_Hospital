import "server-only";
import { and, eq, ilike, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { logEvent } from "@/lib/activity";
import { PatientDeletionBlocked, deletePatientsCascade } from "@/lib/patient-deletion";

/** Step 49: a form's placeholder patient that still has no name after this long is deleted. */
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes nameless DRAFT-... patients older than a day, with their unfinished
 * forms. A draft with a completed form, or one the ledger still refers to, is
 * kept for a person to look at (deletePatientsCascade refuses those).
 */
export async function expireDrafts(now = new Date()): Promise<{ deleted: string[]; kept: string[] }> {
  const cutoff = new Date(now.getTime() - DRAFT_LIFETIME_MS);
  const rows = await db
    .select({ id: patients.id, hospitalNumber: patients.hospitalNumber })
    .from(patients)
    .where(
      and(
        ilike(patients.hospitalNumber, "DRAFT-%"),
        sql`trim(${patients.surname}) = '' and trim(${patients.firstNames}) = ''`,
        lt(patients.createdAt, cutoff),
        sql`not exists (select 1 from ${formRecords} where ${eq(formRecords.patientId, patients.id)} and ${formRecords.status} = 'completed')`,
      ),
    );

  const deleted: string[] = [];
  const kept: string[] = [];
  for (const r of rows) {
    try {
      await db.transaction(async (tx) => {
        await deletePatientsCascade(tx, [r.id]);
        await logEvent({
          tx,
          category: "records",
          action: "patient.draft_expired",
          summary: `Nameless draft patient ${r.hospitalNumber} was deleted after 24 hours, with its unfinished forms`,
          actorLabel: "System Cron",
          targetType: "patient",
          targetId: r.id,
          metadata: { automated: true, hospitalNumber: r.hospitalNumber },
        });
      });
      deleted.push(r.hospitalNumber);
    } catch (err) {
      if (!(err instanceof PatientDeletionBlocked)) throw err;
      kept.push(r.hospitalNumber);
    }
  }
  return { deleted, kept };
}
