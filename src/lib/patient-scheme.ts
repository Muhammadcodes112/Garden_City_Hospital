import { z } from "zod";
import { formatDate } from "@/lib/date";

/**
 * A patient's payment scheme lives on their record (Step 25). The front desk
 * sets it; the cashier reads it. Client-safe: used by forms, chips and the
 * server routes alike.
 */

export const PATIENT_SCHEMES = ["self_paying", "nhis", "kachma", "company"] as const;
export type PatientScheme = (typeof PATIENT_SCHEMES)[number];

export const SCHEME_LABELS: Record<PatientScheme, string> = {
  self_paying: "Self-paying",
  nhis: "NHIS",
  kachma: "KACHMA",
  company: "Company",
};

/** What the scheme number is called on the form. */
export const SCHEME_NUMBER_LABEL: Record<PatientScheme, string> = {
  self_paying: "",
  nhis: "NHIS enrollee number",
  kachma: "KACHMA enrollee number",
  company: "HMO number",
};

export type SchemeFields = {
  scheme: PatientScheme;
  schemeNumber: string | null;
  schemeValidTo: string | null;
  companyName: string | null;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates the scheme block of the patient form. Self-paying clears the
 * other three fields; any other scheme must carry its enrollee/HMO number,
 * and Company also its company name.
 */
export const schemeFieldsSchema = z
  .object({
    scheme: z.enum(PATIENT_SCHEMES, { errorMap: () => ({ message: "Choose a payment scheme" }) }),
    schemeNumber: z.string().trim().max(60).nullish(),
    schemeValidTo: z
      .string()
      .trim()
      .nullish()
      .refine((v) => !v || DATE_ONLY.test(v), "Valid-to must be a date"),
    companyName: z.string().trim().max(120).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.scheme === "self_paying") return;
    if (!v.schemeNumber) {
      ctx.addIssue({ code: "custom", path: ["schemeNumber"], message: `Enter the ${SCHEME_NUMBER_LABEL[v.scheme]}` });
    }
    if (v.scheme === "company" && !v.companyName) {
      ctx.addIssue({ code: "custom", path: ["companyName"], message: "Enter the company name" });
    }
  })
  .transform((v): SchemeFields =>
    v.scheme === "self_paying"
      ? { scheme: "self_paying", schemeNumber: null, schemeValidTo: null, companyName: null }
      : {
          scheme: v.scheme,
          schemeNumber: v.schemeNumber || null,
          schemeValidTo: v.schemeValidTo || null,
          companyName: v.scheme === "company" ? v.companyName || null : null,
        },
  );

/** Today as YYYY-MM-DD in the viewer's local time. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The valid-to date is the last day of cover: expired once it has passed. */
export function isSchemeExpired(scheme: PatientScheme, validTo: string | null | undefined, today = localToday()): boolean {
  return scheme !== "self_paying" && Boolean(validTo) && validTo! < today;
}

/** The chip's words: "NHIS", "Company · Dangote", "NHIS — expired 12/08/2026". */
export function schemeChipText(
  p: { scheme: PatientScheme; companyName?: string | null; schemeValidTo?: string | null },
  today?: string,
): string {
  const base = p.scheme === "company" && p.companyName ? `Company · ${p.companyName}` : SCHEME_LABELS[p.scheme];
  return isSchemeExpired(p.scheme, p.schemeValidTo, today) ? `${base} — expired ${formatDate(p.schemeValidTo)}` : base;
}
