import { naturalCase } from "@/lib/doctor-title";

/**
 * Step 49: a person's name is stored WITHOUT a title and in natural case
 * ("MRS FATIMA YUSUF" -> "Fatima Yusuf", "musa" -> "Musa"); a title is added
 * only when a screen renders it (doctors: withDoctorTitle). Patients and staff
 * are saved through this. A mixed-case word (McDonald, O'Neil) is left alone.
 * Client-safe.
 */

/** Titles typed in front of a name. Never stripped when it is the only word left. */
const TITLE = /^(mr|mrs|ms|miss|dr|doctor|prof|professor|engr|barr|rev|alh|alhaji|alhaja|hajiya|hajia|mallam|malam)\b\.?\s+/i;

export function personName(name: string | null | undefined): string {
  let n = (name ?? "").trim().replace(/\s+/g, " ");
  while (TITLE.test(n) && n.replace(TITLE, "").trim()) n = n.replace(TITLE, "");
  return n.split(" ").filter(Boolean).map(naturalCase).join(" ");
}
