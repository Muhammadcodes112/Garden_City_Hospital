import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { SCHEME_LABELS, type PatientScheme } from "@/lib/patient-scheme";

/**
 * Claims (Step 26): every issued receipt line with a covered amount, i.e. what
 * NHIS, KACHMA or a company owes the hospital. The enrollee number and company
 * are the receipt's snapshot from the sale, not the patient's current record.
 * Voided receipts are left out. Dates are Lagos calendar days.
 */

export const CLAIM_SCHEMES = ["nhis", "kachma", "company"] as const;
export type ClaimScheme = (typeof CLAIM_SCHEMES)[number];

export type ClaimFilter = { scheme: ClaimScheme | "all"; from: string; to: string };

export type ClaimLine = {
  issuedAt: string;
  receiptNo: number;
  patientName: string;
  hospitalNumber: string | null;
  schemeLabel: string;
  schemeNumber: string | null;
  item: string;
  qty: number;
  valueKobo: number;
  coveredKobo: number;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function lagosToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

/** Reads ?scheme=&from=&to=; defaults to all schemes, the current month to date. */
export function parseClaimFilter(params: { scheme?: string | null; from?: string | null; to?: string | null }): ClaimFilter {
  const today = lagosToday();
  const scheme = CLAIM_SCHEMES.includes(params.scheme as ClaimScheme) ? (params.scheme as ClaimScheme) : "all";
  const from = params.from && DATE_ONLY.test(params.from) ? params.from : `${today.slice(0, 8)}01`;
  const to = params.to && DATE_ONLY.test(params.to) ? params.to : today;
  return { scheme, from, to };
}

export async function listClaimLines(f: ClaimFilter): Promise<ClaimLine[]> {
  const lagosDay = sql`(r.issued_at AT TIME ZONE 'Africa/Lagos')::date`;
  const rows = await db.execute<{
    issued_at: Date;
    receipt_no: string;
    patient_name: string;
    hospital_number: string | null;
    scheme: PatientScheme;
    company_name: string | null;
    scheme_number: string | null;
    description: string;
    qty: number;
    line_total_kobo: string;
    covered_kobo: string;
  }>(sql`
    SELECT r.issued_at, r.receipt_no,
           coalesce(nullif(trim(p.first_names || ' ' || p.surname), ''), r.payer_name) AS patient_name,
           p.hospital_number, r.scheme, r.company_name, r.scheme_number,
           l.description, l.qty, l.line_total_kobo, l.covered_kobo
    FROM receipt_lines l
    JOIN receipts r ON r.id = l.receipt_id
    LEFT JOIN patients p ON p.id = r.patient_id
    WHERE l.covered_kobo > 0
      AND r.status = 'issued'
      AND ${f.scheme === "all" ? sql`r.scheme IN ('nhis', 'kachma', 'company')` : sql`r.scheme = ${f.scheme}`}
      AND ${lagosDay} BETWEEN ${f.from}::date AND ${f.to}::date
    ORDER BY r.issued_at, r.receipt_no, l.id`);

  return rows.map((r) => ({
    issuedAt: new Date(r.issued_at).toISOString(),
    receiptNo: Number(r.receipt_no),
    patientName: r.patient_name,
    hospitalNumber: r.hospital_number,
    schemeLabel: r.scheme === "company" && r.company_name ? `Company · ${r.company_name}` : SCHEME_LABELS[r.scheme],
    schemeNumber: r.scheme_number,
    item: r.description,
    qty: r.qty,
    valueKobo: Number(r.line_total_kobo),
    coveredKobo: Number(r.covered_kobo),
  }));
}
