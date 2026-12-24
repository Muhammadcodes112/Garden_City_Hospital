import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Client } from "@/lib/accounts";
import { lagosToday } from "@/lib/accounts";
import { PAYMENT_ARRANGEMENTS, type PaymentArrangement } from "@/lib/payment-arrangement";

/**
 * The Billing page (Step 38): every account the hospital carries a balance
 * on, whoever settles it. One query does it all on the server: the search
 * (hospital number, account name, holder, ANY member's name, phone; trigram
 * indexed, scripts/step38-billing.ts), the filters, the balance and the
 * ageing. The page, the count line and the Excel export all read the rows
 * this returns, so they agree row for row.
 *
 * Ageing is first in, first out, exactly as the Money page's receivables
 * (src/lib/finance.ts): every payment settles the oldest charge first, and a
 * charge's age is today minus its entry date.
 */

export const BILLING_STATUSES = ["owing", "settled", "credit"] as const;
export const BILLING_AGES = ["30", "60", "90"] as const;
export const BILLING_ACTIVITY = ["month", "3months", "dormant"] as const;

export type BillingFilter = {
  q: string;
  cover: PaymentArrangement | "all";
  status: (typeof BILLING_STATUSES)[number] | "all";
  age: (typeof BILLING_AGES)[number] | "any";
  activity: (typeof BILLING_ACTIVITY)[number] | "any";
};

export type BillingRow = {
  id: string;
  hospitalNo: string;
  displayName: string;
  holderName: string | null;
  cover: PaymentArrangement;
  members: number;
  /** The last ledger posting, or the day the account opened. */
  lastActivity: string;
  balanceKobo: number;
  /** The oldest charge not yet paid; null when nothing is owed. */
  oldestUnpaid: string | null;
  aging: { currentKobo: number; d30Kobo: number; d60Kobo: number; d90Kobo: number };
};

export type BillingList = { rows: BillingRow[]; count: number; owedKobo: number; creditKobo: number };

export type BillingSummary = {
  totalOwedKobo: number;
  /** Billing + Cash: chased by phone. */
  patientsOwedKobo: number;
  /** NHIS + KACHMA + Corporate: chased by a claim. */
  schemesOwedKobo: number;
  creditAccounts: number;
  creditKobo: number;
};

type Params = Partial<Record<keyof BillingFilter, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const pick = <T extends string>(v: string, allowed: readonly T[], fallback: T): T => ((allowed as readonly string[]).includes(v) ? (v as T) : fallback);

export function parseBillingFilter(p: Params): BillingFilter {
  return {
    q: one(p.q).trim().slice(0, 80),
    cover: pick(one(p.cover), [...PAYMENT_ARRANGEMENTS, "all"] as const, "all"),
    status: pick(one(p.status), [...BILLING_STATUSES, "all"] as const, "all"),
    age: pick(one(p.age), [...BILLING_AGES, "any"] as const, "any"),
    activity: pick(one(p.activity), [...BILLING_ACTIVITY, "any"] as const, "any"),
  };
}

/** The filter as a query string, dropping defaults: what links, the search box and the export share. */
export function billingQuery(f: BillingFilter, patch: Partial<BillingFilter> = {}): string {
  const next = { ...f, ...patch };
  const q = new URLSearchParams();
  if (next.q) q.set("q", next.q);
  if (next.cover !== "all") q.set("cover", next.cover);
  if (next.status !== "all") q.set("status", next.status);
  if (next.age !== "any") q.set("age", next.age);
  if (next.activity !== "any") q.set("activity", next.activity);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Per account: balance, last activity, FIFO ageing. Draft accounts (a form's placeholder patient) are not accounts the hospital carries. */
function accountsWithMoney(today: string): SQL {
  return sql`
    WITH e AS (
      SELECT id, account_id, entry_date, posted_at, amount_kobo FROM account_entries WHERE voided_at IS NULL
    ), tot AS (
      SELECT account_id, sum(amount_kobo)::bigint AS bal,
             coalesce(-sum(amount_kobo) FILTER (WHERE amount_kobo < 0), 0)::bigint AS paid,
             max(posted_at) AS last_posted
      FROM e GROUP BY account_id
    ), ch AS (
      SELECT account_id, entry_date, amount_kobo,
             sum(amount_kobo) OVER (PARTITION BY account_id ORDER BY entry_date, posted_at, id ROWS UNBOUNDED PRECEDING) AS cum
      FROM e WHERE amount_kobo > 0
    ), unpaid AS (
      SELECT ch.account_id, ch.entry_date, least(ch.amount_kobo, ch.cum - tot.paid) AS owed,
             (${today}::date - ch.entry_date) AS days
      FROM ch JOIN tot USING (account_id)
      WHERE ch.cum > tot.paid
    ), aged AS (
      SELECT account_id, min(entry_date) AS oldest,
             coalesce(sum(owed) FILTER (WHERE days < 30), 0)::bigint AS a0,
             coalesce(sum(owed) FILTER (WHERE days >= 30 AND days < 60), 0)::bigint AS a30,
             coalesce(sum(owed) FILTER (WHERE days >= 60 AND days < 90), 0)::bigint AS a60,
             coalesce(sum(owed) FILTER (WHERE days >= 90), 0)::bigint AS a90
      FROM unpaid GROUP BY account_id
    ), mem AS (
      SELECT account_id, count(*)::int AS n FROM patients GROUP BY account_id
    )
    SELECT a.id, a.hospital_no, a.display_name, a.holder_name, a.holder_phone, a.payment_arrangement,
           coalesce(mem.n, 0) AS members,
           coalesce(tot.bal, 0)::bigint AS bal,
           greatest(tot.last_posted, a.opened_at) AS last_activity,
           aged.oldest, coalesce(aged.a0, 0) AS a0, coalesce(aged.a30, 0) AS a30, coalesce(aged.a60, 0) AS a60, coalesce(aged.a90, 0) AS a90
    FROM accounts a
    LEFT JOIN tot ON tot.account_id = a.id
    LEFT JOIN aged ON aged.account_id = a.id
    LEFT JOIN mem ON mem.account_id = a.id
    WHERE a.hospital_no NOT LIKE 'DRAFT-%'`;
}

function like(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function where(f: BillingFilter, today: string): SQL[] {
  const w: SQL[] = [];
  if (f.q) {
    const pat = like(f.q);
    const digits = f.q.replace(/\D/g, "");
    // A phone typed with spaces or dashes still matches the digits stored.
    const phone = digits.length >= 4 ? like(digits) : pat;
    w.push(sql`(
      x.hospital_no ILIKE ${pat} OR x.display_name ILIKE ${pat}
      OR x.holder_name ILIKE ${pat} OR x.holder_phone ILIKE ${phone}
      OR EXISTS (SELECT 1 FROM patients p WHERE p.account_id = x.id
                 AND ((p.first_names || ' ' || p.surname) ILIKE ${pat} OR p.phone ILIKE ${phone} OR p.hospital_number ILIKE ${pat}))
    )`);
  }
  if (f.cover !== "all") w.push(sql`x.payment_arrangement = ${f.cover}`);
  if (f.status === "owing") w.push(sql`x.bal > 0`);
  if (f.status === "settled") w.push(sql`x.bal = 0`);
  if (f.status === "credit") w.push(sql`x.bal < 0`);
  if (f.age !== "any") w.push(sql`x.oldest IS NOT NULL AND x.oldest <= ${today}::date - ${Number(f.age)}::int`);
  const lagosDay = sql`(x.last_activity AT TIME ZONE 'Africa/Lagos')::date`;
  if (f.activity === "month") w.push(sql`${lagosDay} >= date_trunc('month', ${today}::date)::date`);
  if (f.activity === "3months") w.push(sql`${lagosDay} >= (${today}::date - interval '3 months')::date`);
  if (f.activity === "dormant") w.push(sql`${lagosDay} < (${today}::date - interval '6 months')::date`);
  return w;
}

type Raw = {
  id: string;
  hospital_no: string;
  display_name: string;
  holder_name: string | null;
  payment_arrangement: PaymentArrangement;
  members: number;
  bal: string | number;
  last_activity: Date | string;
  oldest: Date | string | null;
  a0: string | number;
  a30: string | number;
  a60: string | number;
  a90: string | number;
};

const day = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

export async function listBillingAccounts(client: Client, f: BillingFilter, today = lagosToday()): Promise<BillingList> {
  const w = where(f, today);
  const rows = (await client.execute(sql`
    SELECT * FROM (${accountsWithMoney(today)}) x
    ${w.length ? sql`WHERE ${sql.join(w, sql` AND `)}` : sql``}
    ORDER BY x.bal DESC, x.hospital_no`)) as unknown as Raw[];
  const out: BillingRow[] = rows.map((r) => ({
    id: r.id,
    hospitalNo: r.hospital_no,
    displayName: r.display_name,
    holderName: r.holder_name,
    cover: r.payment_arrangement,
    members: Number(r.members),
    lastActivity: new Date(r.last_activity).toISOString(),
    balanceKobo: Number(r.bal),
    oldestUnpaid: r.oldest ? day(r.oldest) : null,
    aging: { currentKobo: Number(r.a0), d30Kobo: Number(r.a30), d60Kobo: Number(r.a60), d90Kobo: Number(r.a90) },
  }));
  return {
    rows: out,
    count: out.length,
    owedKobo: out.reduce((s, r) => s + Math.max(0, r.balanceKobo), 0),
    creditKobo: out.reduce((s, r) => s + Math.max(0, -r.balanceKobo), 0),
  };
}

const PATIENT_COVERS: readonly PaymentArrangement[] = ["billing", "cash"];

/**
 * The summary bar, over every account (filters don't change it). Total owed
 * is what accounts owing money owe; an account in credit doesn't net it
 * down: the hospital owes that back, shown apart.
 */
export async function billingSummary(client: Client, today = lagosToday()): Promise<BillingSummary> {
  const { rows } = await listBillingAccounts(client, { q: "", cover: "all", status: "all", age: "any", activity: "any" }, today);
  const owing = rows.filter((r) => r.balanceKobo > 0);
  const sum = (list: BillingRow[]) => list.reduce((s, r) => s + r.balanceKobo, 0);
  const credit = rows.filter((r) => r.balanceKobo < 0);
  return {
    totalOwedKobo: sum(owing),
    patientsOwedKobo: sum(owing.filter((r) => PATIENT_COVERS.includes(r.cover))),
    schemesOwedKobo: sum(owing.filter((r) => !PATIENT_COVERS.includes(r.cover))),
    creditAccounts: credit.length,
    creditKobo: -sum(credit),
  };
}
