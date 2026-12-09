/** Step 29 account and ledger vocabulary. Client-safe: used by screens and server alike. */

export const ACCOUNT_TYPES = ["individual", "family", "corporate"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  individual: "Individual",
  family: "Family",
  corporate: "Corporate",
};

export const ENTRY_KINDS = ["charge", "deposit", "payment", "adjustment", "balance_bf"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_KIND_LABELS: Record<EntryKind, string> = {
  charge: "Charge",
  deposit: "Deposit",
  payment: "Payment",
  adjustment: "Adjustment",
  balance_bf: "Balance b/f",
};

export const ENTRY_CATEGORIES = ["consultation", "lab", "drugs", "scan", "admission", "other"] as const;
export type EntryCategory = (typeof ENTRY_CATEGORIES)[number];

export const ENTRY_CATEGORY_LABELS: Record<EntryCategory, string> = {
  consultation: "Consultation",
  lab: "Lab",
  drugs: "Drugs",
  scan: "Scan",
  admission: "Admission",
  other: "Other",
};

/** A desk sale line's ledger category, from its price-list category ("Scans" -> scan). */
export function categoryForServiceCategory(name: string | null | undefined): EntryCategory {
  const n = (name ?? "").toLowerCase();
  if (n.includes("consult")) return "consultation";
  if (n.includes("scan") || n.includes("x-ray") || n.includes("radiol")) return "scan";
  if (n.includes("lab")) return "lab";
  if (n.includes("drug") || n.includes("pharm")) return "drugs";
  if (n.includes("admission") || n.includes("ward")) return "admission";
  return "other";
}
