"use server";

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { labPatientCover } from "@/lib/lab/requests";

/**
 * Step 62: what the patient strip on a prescription or medical report shows beside
 * the name: the allergies as recorded (blank = nobody asked) and the cover. Clinical,
 * so for those who read clinical records.
 */
export async function formPatientStripAction(patientId: string): Promise<{ allergies: string; cover: string | null } | null> {
  await requireCan("clinical.read");
  const id = String(patientId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [p] = await db.select({ allergies: patients.allergies }).from(patients).where(eq(patients.id, id)).limit(1);
  if (!p) return null;
  const cover = await labPatientCover(id);
  return { allergies: (p.allergies ?? "").trim(), cover: cover?.label ?? null };
}
