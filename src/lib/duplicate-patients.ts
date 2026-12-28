import "server-only";
import { and, eq, ilike, not, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { describeReasons, isStrongMatch, matchReasons, nameWords, phoneKey, type MatchPerson, type MatchReasons } from "@/lib/duplicate-match";

/**
 * Step 49: the queries behind duplicate detection; the matching itself is in
 * src/lib/duplicate-match.ts. Drafts (DRAFT-...) are placeholders, never matches.
 */

export type DuplicateCandidate = {
  id: string;
  name: string;
  hospitalNumber: string;
  accountId: string;
  age: string;
  dob: string;
  reasons: string;
  strong: boolean;
};

const notDraft = not(ilike(patients.hospitalNumber, "DRAFT-%"));

const columns = {
  id: patients.id,
  firstNames: patients.firstNames,
  surname: patients.surname,
  hospitalNumber: patients.hospitalNumber,
  accountId: patients.accountId,
  age: patients.age,
  dob: patients.dob,
  phone: patients.phone,
};
type Row = { id: string; firstNames: string; surname: string; hospitalNumber: string; accountId: string; age: string | null; dob: string | null; phone: string | null };

function candidate(r: Row, reasons: MatchReasons): DuplicateCandidate {
  return {
    id: r.id,
    name: `${r.firstNames} ${r.surname}`.trim(),
    hospitalNumber: r.hospitalNumber,
    accountId: r.accountId,
    age: r.age ?? "",
    dob: r.dob ?? "",
    reasons: describeReasons(reasons),
    strong: isStrongMatch(reasons),
  };
}

/** Patients a registration may be duplicating, strongest first. */
export async function findDuplicateCandidates(person: MatchPerson): Promise<DuplicateCandidate[]> {
  const words = nameWords(person.firstNames, person.surname);
  if (words.length === 0) return [];
  // Cast a wide net in SQL (a name word's first three letters, or the same phone, DOB or account), then match properly.
  const near = words.map((w) => w.slice(0, 3)).flatMap((p) => [ilike(patients.surname, `%${p}%`), ilike(patients.firstNames, `%${p}%`)]);
  const phone = phoneKey(person.phone);
  if (phone) near.push(sql`right(regexp_replace(${patients.phone}, '\\D', '', 'g'), 10) = ${phone.slice(-10)}`);
  if (person.dob?.trim()) near.push(eq(patients.dob, person.dob.trim()));
  if (person.accountId) near.push(eq(patients.accountId, person.accountId));
  const rows = await db.select(columns).from(patients).where(and(notDraft, or(...near))).limit(500);

  return rows
    .map((r) => ({ r, reasons: matchReasons(person, r) }))
    .filter((x): x is { r: Row; reasons: MatchReasons } => x.reasons !== null)
    .sort((a, b) => Number(isStrongMatch(b.reasons)) - Number(isStrongMatch(a.reasons)))
    .slice(0, 10)
    .map(({ r, reasons }) => candidate(r, reasons));
}

export type DuplicatePair = { a: DuplicateCandidate; b: DuplicateCandidate; reasons: string; strong: boolean };

/** Every likely pair already on file, for the super admin's report. Words are bucketed by their first three letters, so only plausible pairs are compared. */
export async function duplicatePairs(): Promise<DuplicatePair[]> {
  const rows = await db.select(columns).from(patients).where(notDraft);
  const buckets = new Map<string, number[]>();
  rows.forEach((r, i) => {
    for (const w of new Set(nameWords(r.firstNames, r.surname).map((x) => x.slice(0, 3)))) {
      buckets.set(w, [...(buckets.get(w) ?? []), i]);
    }
  });
  const seen = new Set<string>();
  const pairs: DuplicatePair[] = [];
  for (const idx of buckets.values()) {
    for (let x = 0; x < idx.length; x++) {
      for (let y = x + 1; y < idx.length; y++) {
        const [i, j] = [idx[x]!, idx[y]!];
        const key = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const reasons = matchReasons(rows[i]!, rows[j]!);
        if (!reasons) continue;
        pairs.push({ a: candidate(rows[i]!, reasons), b: candidate(rows[j]!, reasons), reasons: describeReasons(reasons), strong: isStrongMatch(reasons) });
      }
    }
  }
  return pairs.sort((p, q) => Number(q.strong) - Number(p.strong) || p.a.name.localeCompare(q.a.name));
}
