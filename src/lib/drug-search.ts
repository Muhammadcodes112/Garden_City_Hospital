import { FORMULARY_GROUPS, type DrugForm } from "@/lib/formulary";

/**
 * Ordering and search for the prescription drug picker (Step 28). Pure, so
 * scripts/test-drug-picker.ts can check it against the real formulary.
 */

export type CatalogueDrug = {
  id: string;
  name: string;
  strength?: string | null;
  form?: DrugForm | null;
  inFormulary: boolean;
  dispenseCount: number;
  unitPrice: number;
  defaultFrequency?: string | null;
  defaultDuration?: string | null;
};

/** Lower-case letters and digits only, with y→i so "amoxycillin" meets "amoxicillin". */
const norm = (s: string) => s.toLowerCase().replace(/y/g, "i").replace(/[^a-z0-9]/g, "");

/** Most prescribed first, then by name; strengths of one drug stay in order. */
export function byUse(a: CatalogueDrug, b: CatalogueDrug): number {
  return (
    b.dispenseCount - a.dispenseCount ||
    a.name.localeCompare(b.name) ||
    (parseFloat(a.strength ?? "") || 0) - (parseFloat(b.strength ?? "") || 0) ||
    (a.strength ?? "").localeCompare(b.strength ?? "")
  );
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/** Closest catalogue names to a typed name that matched nothing, for the doctor to choose from. */
export function closestDrugs(query: string, items: CatalogueDrug[]): CatalogueDrug[] {
  const q = norm(query);
  if (q.length < 3) return [];
  const limit = Math.max(2, Math.floor(q.length / 3));
  return items
    .map((d) => {
      const words = d.name.split(/[\s()/]+/).map(norm).filter(Boolean);
      const score = Math.min(levenshtein(q, norm(d.name)), ...words.map((w) => levenshtein(q, w)));
      return { d, score };
    })
    .filter((x) => x.score <= limit)
    .sort((a, b) => a.score - b.score || byUse(a.d, b.d))
    .slice(0, 6)
    .map((x) => x.d);
}

/** The picker with nothing typed: formulary by form group, then "Other drugs". */
export function groupCatalogue(catalogue: CatalogueDrug[]): { label: string; items: CatalogueDrug[] }[] {
  const formulary = catalogue.filter((d) => d.inFormulary && d.form);
  return [
    ...FORMULARY_GROUPS.map((g) => ({ label: g.label, items: formulary.filter((d) => g.forms.includes(d.form!)).sort(byUse) })),
    { label: "Other drugs", items: catalogue.filter((d) => !(d.inFormulary && d.form)).sort(byUse) },
  ].filter((g) => g.items.length > 0);
}

/** Typing: every word must appear in the name or strength, across the whole catalogue. No grouping. */
export function searchCatalogue(query: string, catalogue: CatalogueDrug[]): CatalogueDrug[] {
  const words = query.trim().toLowerCase().split(/\s+/).map(norm).filter(Boolean);
  if (words.length === 0) return [];
  const q = norm(query);
  return catalogue
    .filter((d) => {
      const hay = norm(`${d.name} ${d.strength ?? ""}`);
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => {
      const aStarts = norm(a.name).startsWith(q) ? 0 : 1;
      const bStarts = norm(b.name).startsWith(q) ? 0 : 1;
      return aStarts - bStarts || Number(b.inFormulary) - Number(a.inFormulary) || byUse(a, b);
    });
}
