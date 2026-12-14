import type { PatientScheme } from "@/lib/patient-scheme";

/**
 * Step 31: how an account pays. The arrangement answers "when does money
 * arrive?"; the scheme (accounts.scheme) answers "who pays?". It is set on the
 * ACCOUNT, so every member inherits it; a patient's own record may override it
 * for the exceptional case. Client-safe: forms, chips and the server alike.
 */

export const PAYMENT_ARRANGEMENTS = ["cash", "billing", "nhis", "kachma", "corporate"] as const;
export type PaymentArrangement = (typeof PAYMENT_ARRANGEMENTS)[number];

export const ARRANGEMENT_LABELS: Record<PaymentArrangement, string> = {
  cash: "Cash",
  billing: "Billing",
  nhis: "NHIS",
  kachma: "KACHMA",
  corporate: "Corporate",
};

export const ARRANGEMENT_HINTS: Record<PaymentArrangement, string> = {
  cash: "Pays in full at the desk every visit",
  billing: "Charges go on the account and the patient settles later",
  nhis: "Covered by NHIS, with an optional patient portion",
  kachma: "Covered by KACHMA, with an optional patient portion",
  corporate: "An employer or organisation settles the account",
};

/** Who pays, for an arrangement: what accounts.scheme and the desk's scheme logic read. Cash and Billing are self-paying. */
export function schemeForArrangement(a: PaymentArrangement): PatientScheme {
  return a === "nhis" ? "nhis" : a === "kachma" ? "kachma" : a === "corporate" ? "company" : "self_paying";
}

/** accounts.scheme: null unless a scheme pays. */
export function accountSchemeFor(a: PaymentArrangement): Exclude<PatientScheme, "self_paying"> | null {
  const s = schemeForArrangement(a);
  return s === "self_paying" ? null : s;
}

/** The arrangement a pre-Step 31 scheme maps to. Self-paying becomes Cash: Billing is a deliberate choice. */
export function arrangementForScheme(s: PatientScheme | null | undefined): PaymentArrangement {
  return s === "nhis" ? "nhis" : s === "kachma" ? "kachma" : s === "company" ? "corporate" : "cash";
}

/** Only NHIS and KACHMA have a patient portion that can stay on the account. */
export function hasPatientPortion(a: PaymentArrangement): boolean {
  return a === "nhis" || a === "kachma";
}

/** Charges accrue on the account (rather than being paid at the desk). */
export function chargesGoOnAccount(a: PaymentArrangement): boolean {
  return a === "billing" || a === "corporate";
}
