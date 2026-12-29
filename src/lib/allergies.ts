/**
 * Step 55, after Step 45's AllergyLine (patients-view.tsx): blank means nobody asked;
 * "None"/"NKDA" (or the typo "NON") means someone asked and the answer was no.
 */
export function allergyState(allergies: string | null | undefined): "not_recorded" | "none_known" | "allergic" {
  const a = (allergies ?? "").trim();
  if (!a) return "not_recorded";
  return /^(none|non\b|nil|no\b|nkda|nka|n\/a\b)/i.test(a) ? "none_known" : "allergic";
}
