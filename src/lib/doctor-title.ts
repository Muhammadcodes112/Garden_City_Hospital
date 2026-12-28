/**
 * Steps 45 and 47: a doctor's name is stored WITHOUT a title and in its natural case
 * ("Amir", "Aminu"), and shown with exactly one title ("Dr. Amir"). Doctors typed
 * "Dr Amir", "Dr. Amir", "DR AMINU" and "drbarmani" into the forms; the form schemas
 * pass every save through stripDoctorTitle, and every screen and PDF renders through
 * withDoctorTitle, so the list reads one way whatever was typed.
 */

/** "Dr", "Dr.", "Doctor", repeated ("Dr. Dr Amir"). */
const DR = /^(dr|doctor)\b\.?\s*/i;
/** "drbarmani": the title typed with no space. No name starts "Dr" + consonant (Drew, Dramani, Dryden all have a vowel). */
const GLUED = /^dr(?=[^aeiouy\s.\W])/i;
/** Titles that replace "Dr." rather than follow it. */
const OWN_TITLE = /^(prof|professor)\b/i;

/** A whole word in one case (AMINU, amir) gets a capital first letter; a mixed-case word (McDonald, O'Neil) is left alone. */
export function naturalCase(word: string): string {
  const letters = word.replace(/[^A-Za-z]/g, "");
  if (!letters || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return word;
  return word.toLowerCase().replace(/(^|[-'’])([a-z])/g, (_, sep: string, c: string) => sep + c.toUpperCase());
}

/** The name as stored: no "Dr", natural case, single spaces. */
export function stripDoctorTitle(name: string | null | undefined): string {
  let n = (name ?? "").trim().replace(/\s+/g, " ");
  while (DR.test(n)) n = n.replace(DR, "");
  if (GLUED.test(n)) n = n.slice(2);
  return n.split(" ").filter(Boolean).map(naturalCase).join(" ");
}

/** The name as shown: one title. Empty in, empty out. */
export function withDoctorTitle(name: string | null | undefined): string {
  const n = stripDoctorTitle(name);
  if (!n) return "";
  return OWN_TITLE.test(n) ? n : `Dr. ${n}`;
}
