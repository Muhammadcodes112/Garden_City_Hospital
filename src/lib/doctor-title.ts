/**
 * Step 45: a prescriber's name as typed on the form, with "Dr." added only when
 * it doesn't already carry a title. Doctors type "Dr Amir" or "Dr. Mrs. Okafor"
 * themselves, so prefixing blindly gave "Dr. Dr Amir".
 */
const TITLE = /^(dr|doctor|prof|professor|mr|mrs|ms|miss|pharm|nurse|sr|matron|consultant)\b\.?/i;
/** "drbarmani": the title typed with no space. No name starts "Dr" + consonant (Drew, Dramani, Dryden all have a vowel). */
const GLUED = /^dr(?=[^aeiouy\s.\W])/i;

export function withDoctorTitle(name: string | null | undefined): string {
  const n = (name ?? "").trim().replace(/\s+/g, " ");
  if (!n) return "";
  return TITLE.test(n) || GLUED.test(n) ? n : `Dr. ${n}`;
}
