import { personName } from "@/lib/person-name";

/**
 * Step 49: is this new registration someone already on file? Pure functions,
 * shared by registration (src/app/api/patients) and the super-admin duplicate
 * report (src/lib/duplicate-patients.ts). Client-safe.
 *
 * Names are compared as words in any order (surname and first names get
 * swapped), titles and case ignored, one slip of the keyboard forgiven in a
 * word of four letters or more ("Fatimah" = "Fatima"). A similar name alone is
 * common in Kaduna and not enough: it also needs the same date of birth, phone
 * or account. The exact same name is shown on its own, because two such
 * records are what has already happened.
 */

export type MatchPerson = { firstNames: string; surname: string; dob?: string | null; phone?: string | null; accountId?: string | null };
export type MatchReasons = { name: "same" | "similar"; dob: boolean; phone: boolean; account: boolean };

export function nameWords(firstNames: string, surname: string): string[] {
  return personName(`${firstNames} ${surname}`)
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .sort();
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(up + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

const wordsMatch = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && editDistance(a, b) <= 1);

/** "same": the same words. "similar": every word of the shorter name matches a different word of the other (two words at least). */
export function compareNames(a: string[], b: string[]): "same" | "similar" | null {
  if (a.length === 0 || b.length === 0) return null;
  if (a.join(" ") === b.join(" ")) return "same";
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2) return null;
  const used = new Set<number>();
  for (const w of short) {
    const i = long.findIndex((x, k) => !used.has(k) && wordsMatch(w, x));
    if (i < 0) return null;
    used.add(i);
  }
  return "similar";
}

/** 0803..., +234803..., 234 803 ... all read as 0803... */
export function phoneKey(phone: string | null | undefined): string {
  const d = (phone ?? "").replace(/\D/g, "").replace(/^234(?=\d{10}$)/, "0");
  return d.length >= 10 ? d : "";
}

export function matchReasons(a: MatchPerson, b: MatchPerson): MatchReasons | null {
  const name = compareNames(nameWords(a.firstNames, a.surname), nameWords(b.firstNames, b.surname));
  if (!name) return null;
  const dob = Boolean(a.dob?.trim() && a.dob.trim() === b.dob?.trim());
  const phone = Boolean(phoneKey(a.phone) && phoneKey(a.phone) === phoneKey(b.phone));
  const account = Boolean(a.accountId && a.accountId === b.accountId);
  if (name === "similar" && !dob && !phone && !account) return null;
  return { name, dob, phone, account };
}

/** Plain words for the prompt and the report: "Same name · same phone". */
export function describeReasons(r: MatchReasons): string {
  return [
    r.name === "same" ? "Same name" : "Similar name",
    r.dob ? "same date of birth" : null,
    r.phone ? "same phone" : null,
    r.account ? "same account" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A similar name with nothing else in common never gets here; a bare same name is the weakest kind. */
export function isStrongMatch(r: MatchReasons): boolean {
  return r.dob || r.phone || r.account;
}
