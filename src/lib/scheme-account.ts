import "server-only";
import { sql } from "drizzle-orm";
import type { Client } from "@/lib/accounts";
import { ARRANGEMENT_LABELS, type PaymentArrangement } from "@/lib/payment-arrangement";

/**
 * Step 38, section D: what an NHIS, KACHMA or Corporate account page shows
 * about its scheme. Not a claims workflow: nothing in the system marks a
 * charge as claimed yet (the Claims page, Step 26, is a report of covered
 * receipt lines), so "not yet claimed" is every covered line on record.
 */

export type SchemeMember = { patientId: string; name: string; schemeNumber: string | null; validTo: string | null };

export type SchemeSection = {
  /** "NHIS", "KACHMA", or "Corporate · Dangote". */
  name: string;
  members: SchemeMember[];
  /** The patient-portion rule, in words. */
  rule: string;
  /** Covered value on issued receipts for this account's members: what the scheme owes, per the claims report. */
  coveredKobo: number;
  coveredLines: number;
  oldestCovered: string | null;
};

export const SCHEME_COVERS: readonly PaymentArrangement[] = ["nhis", "kachma", "corporate"];

export async function getSchemeSection(
  client: Client,
  account: { id: string; arrangement: PaymentArrangement; allowBillingBalance: boolean },
): Promise<SchemeSection | null> {
  if (!SCHEME_COVERS.includes(account.arrangement)) return null;
  const members = (await client.execute(sql`
    SELECT id, trim(first_names || ' ' || surname) AS name, scheme_number, scheme_valid_to, company_name
    FROM patients WHERE account_id = ${account.id}
    ORDER BY surname, first_names`)) as unknown as { id: string; name: string; scheme_number: string | null; scheme_valid_to: string | null; company_name: string | null }[];
  const [covered] = (await client.execute(sql`
    SELECT coalesce(sum(l.covered_kobo), 0)::bigint AS kobo, count(*)::int AS n, min(r.issued_at) AS oldest
    FROM receipt_lines l
    JOIN receipts r ON r.id = l.receipt_id
    JOIN patients p ON p.id = r.patient_id
    WHERE p.account_id = ${account.id} AND r.status = 'issued' AND l.covered_kobo > 0`)) as unknown as { kobo: string; n: number; oldest: Date | string | null }[];

  const company = members.find((m) => m.company_name)?.company_name ?? null;
  const name = account.arrangement === "corporate" && company ? `Corporate · ${company}` : ARRANGEMENT_LABELS[account.arrangement];
  const rule =
    account.arrangement === "corporate"
      ? "No patient portion: every charge goes on this account and the company settles it."
      : account.allowBillingBalance
        ? "The scheme covers its part; the patient's portion, if any, goes on this account."
        : "The scheme covers its part; the patient pays any portion at the desk.";

  return {
    name,
    members: members.map((m) => ({ patientId: m.id, name: m.name, schemeNumber: m.scheme_number, validTo: m.scheme_valid_to })),
    rule,
    coveredKobo: Number(covered?.kobo ?? 0),
    coveredLines: covered?.n ?? 0,
    oldestCovered: covered?.oldest ? new Date(covered.oldest).toISOString().slice(0, 10) : null,
  };
}
