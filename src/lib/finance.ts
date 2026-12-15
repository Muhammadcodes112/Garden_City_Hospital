import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { expenses } from "@/db/schema";
import { logEvent, type ActorRole } from "@/lib/activity";
import type { Client } from "@/lib/accounts";
import { daysIn, previousPeriod, type Period } from "@/lib/finance-period";
import { PAYMENT_MODES, type PaymentMode } from "@/lib/validators/cashier";
import { ARRANGEMENT_LABELS, PAYMENT_ARRANGEMENTS, type PaymentArrangement } from "@/lib/payment-arrangement";
import { EXPENSE_CATEGORIES, EXPENSE_LABELS, type ExpenseCategory } from "@/lib/finance-labels";
import { formatKobo, MAX_PRICE_KOBO } from "@/lib/money";

/**
 * The money page (Step 34). Every figure is computed from the source tables
 * when asked for, in integer kobo; nothing is cached or stored.
 *
 *   CASH RECEIVED  = money that arrived: issued (not voided) receipts, by issue date.
 *   REVENUE EARNED = services rendered, paid or not: what was sold at the desk
 *                    (the full line value, including what a scheme covers) plus
 *                    charges posted to accounts, by service date. A payment
 *                    onto an account is cash, never revenue: the charge it
 *                    settles was the revenue.
 *   EXPENSES       = non-voided expenses, by expense date.
 *   NET            = cash received − expenses.
 */

export type Row = { key: string; label: string; count: number; kobo: number };

export type FinanceReport = {
  period: Period;
  headline: { cashKobo: number; revenueKobo: number; expensesKobo: number; netKobo: number };
  cashByMethod: Row[];
  /** Cash by what it paid for, including billing payments and deposits; adds up to cash received. */
  cashByCategory: Row[];
  revenueByCategory: Row[];
  /** Registration folders and books, by colour or name: revenue. */
  folders: Row[];
  cashByArrangement: Row[];
  byCashier: (Row & { averageKobo: number })[];
  consultationByDoctor: Row[];
  voided: { count: number; kobo: number };
  expensesByCategory: Row[];
  expenseList: { id: string; date: string; category: ExpenseCategory; description: string; payee: string | null; method: PaymentMode | null; reference: string | null; kobo: number; fromStock: boolean; voided: boolean; voidReason: string | null }[];
  receivables: { asOf: string; currentKobo: number; d30Kobo: number; d60Kobo: number; d90Kobo: number; totalKobo: number };
  series: { granularity: "day" | "month"; points: { key: string; label: string; cashKobo: number; expensesKobo: number }[] };
  drugMargin: {
    revenueKobo: number;
    costKobo: number;
    marginKobo: number;
    marginPct: number | null;
    /** Drug revenue that can't be tied to one catalogue drug (older lines, the generic "Drugs" service). */
    unattributedRevenueKobo: number;
    /** Units dispensed with no batch behind them (negative stock): their cost is unknown. */
    unbatchedUnits: number;
    top: { drugId: string; name: string; revenueKobo: number; costKobo: number; marginKobo: number }[];
  };
};

const LAGOS_DAY = (col: string) => sql.raw(`(${col} AT TIME ZONE 'Africa/Lagos')::date`);
const n = (v: unknown) => Number(v ?? 0);

export const CATEGORY_LABELS: Record<string, string> = {
  registration: "Registration (folders)",
  consultation: "Consultations",
  laboratory: "Laboratory",
  scans: "Scans",
  drugs: "Drugs",
  admissions: "Admissions",
  other: "Other services",
  billing_payment: "Billing payments",
  deposit: "Deposits",
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);

/** A desk line's revenue category, from its price-list category and service. */
function lineCategory(l: { drugId: string | null; category: string | null; service: string | null }): string {
  if (l.drugId) return "drugs";
  const c = (l.category ?? "").toLowerCase();
  const s = (l.service ?? "").toLowerCase();
  if (c.startsWith("registration")) return "registration";
  if (c.startsWith("consult")) return "consultation";
  if (c.startsWith("scan") || /x-?ray/.test(s)) return "scans";
  if (/\blab/.test(s)) return "laboratory";
  if (s === "drugs") return "drugs";
  if (/admission|discharge/.test(s)) return "admissions";
  return "other";
}

const LEDGER_CATEGORY: Record<string, string> = { consultation: "consultation", lab: "laboratory", drugs: "drugs", scan: "scans", admission: "admissions", other: "other" };

/** A folder line's name: "Pink folder", or the service ("Gynaecology (GYU)"). */
function folderName(colour: string | null, service: string | null): string {
  return colour ? `${colour[0]!.toUpperCase()}${colour.slice(1)} folder` : service ?? "Other";
}

/** "General Doctor: follow-up" / "Dr. Amir ×2" -> the doctor. */
function doctorOf(text: string): string {
  return text.split(/[:×(]/)[0]!.trim() || "Unnamed";
}

function bump(map: Map<string, Row>, key: string, label: string, kobo: number, count = 1) {
  const r = map.get(key) ?? { key, label, count: 0, kobo: 0 };
  r.count += count;
  r.kobo += kobo;
  map.set(key, r);
}
const sorted = (m: Map<string, Row>) => [...m.values()].sort((a, b) => b.kobo - a.kobo);

function bucketKey(day: string, g: "day" | "month") {
  return g === "day" ? day : day.slice(0, 7);
}

export async function getFinanceReport(client: Client, period: Period): Promise<FinanceReport> {
  const { from, to } = period;

  // --- Receipts: cash received, by method, cashier, arrangement; voids -------------------
  const receiptRows = (await client.execute(sql`
    SELECT r.id, r.total_kobo, r.payment_mode, r.status, ${LAGOS_DAY("r.issued_at")} AS day,
      coalesce(cs.cashier_name, u.name) AS cashier,
      e.kind AS entry_kind, ea.payment_arrangement AS entry_arr,
      coalesce(p.payment_arrangement, pa.payment_arrangement) AS patient_arr
    FROM receipts r
    JOIN cashier_shifts cs ON cs.id = r.shift_id
    JOIN "user" u ON u.id = r.issued_by
    LEFT JOIN account_entries e ON e.receipt_id = r.id
    LEFT JOIN accounts ea ON ea.id = e.account_id
    LEFT JOIN patients p ON p.id = r.patient_id
    LEFT JOIN accounts pa ON pa.id = p.account_id
    WHERE ${LAGOS_DAY("r.issued_at")} BETWEEN ${from}::date AND ${to}::date`)) as unknown as {
    id: string;
    total_kobo: string;
    payment_mode: PaymentMode;
    status: "issued" | "voided";
    day: string | Date;
    cashier: string;
    entry_kind: "deposit" | "payment" | null;
    entry_arr: PaymentArrangement | null;
    patient_arr: PaymentArrangement | null;
  }[];
  const issued = receiptRows.filter((r) => r.status === "issued");
  const dayOf = (d: string | Date) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

  const byMethod = new Map<string, Row>(PAYMENT_MODES.map((m) => [m, { key: m, label: m === "pos" ? "POS" : m[0]!.toUpperCase() + m.slice(1), count: 0, kobo: 0 }]));
  const byCashier = new Map<string, Row>();
  const byArrangement = new Map<string, Row>(PAYMENT_ARRANGEMENTS.map((a) => [a, { key: a, label: a === "cash" ? "Cash patients" : ARRANGEMENT_LABELS[a], count: 0, kobo: 0 }]));
  const cashByCategory = new Map<string, Row>();
  for (const r of issued) {
    const kobo = n(r.total_kobo);
    bump(byMethod, r.payment_mode, "", kobo);
    bump(byCashier, r.cashier, r.cashier, kobo);
    // A payment onto an account counts under that account's arrangement; a walk-in pays cash.
    const arr = r.entry_arr ?? r.patient_arr ?? "cash";
    bump(byArrangement, arr, "", kobo);
    if (r.entry_kind) bump(cashByCategory, r.entry_kind === "deposit" ? "deposit" : "billing_payment", CATEGORY_LABELS[r.entry_kind === "deposit" ? "deposit" : "billing_payment"]!, kobo);
  }

  // --- Desk lines: what was sold (revenue) and what of it was paid (cash) -----------------
  const lineRows = (await client.execute(sql`
    SELECT l.receipt_id, l.line_total_kobo, l.paid_kobo, l.drug_id, l.description,
      s.name AS service, s.folder_colour, c.name AS category
    FROM receipt_lines l
    JOIN receipts r ON r.id = l.receipt_id
    LEFT JOIN services s ON s.id = l.service_id
    LEFT JOIN service_categories c ON c.id = s.category_id
    WHERE r.status = 'issued'
      AND ${LAGOS_DAY("r.issued_at")} BETWEEN ${from}::date AND ${to}::date
      AND NOT EXISTS (SELECT 1 FROM account_entries e WHERE e.receipt_id = r.id)`)) as unknown as {
    receipt_id: string;
    line_total_kobo: string;
    paid_kobo: string;
    drug_id: string | null;
    description: string;
    service: string | null;
    folder_colour: string | null;
    category: string | null;
  }[];
  const revenueByCategory = new Map<string, Row>();
  const folders = new Map<string, Row>();
  const doctors = new Map<string, Row>();
  const drugRevenue = new Map<string, number>();
  let drugRevenueKobo = 0;
  for (const l of lineRows) {
    const cat = lineCategory({ drugId: l.drug_id, category: l.category, service: l.service });
    const value = n(l.line_total_kobo);
    const paid = n(l.paid_kobo);
    bump(revenueByCategory, cat, CATEGORY_LABELS[cat]!, value);
    if (paid > 0) bump(cashByCategory, cat, CATEGORY_LABELS[cat]!, paid);
    if (cat === "registration") bump(folders, folderName(l.folder_colour, l.service), folderName(l.folder_colour, l.service), value);
    if (cat === "consultation") bump(doctors, doctorOf(l.service ?? l.description), doctorOf(l.service ?? l.description), value);
    if (cat === "drugs") {
      drugRevenueKobo += value;
      if (l.drug_id) drugRevenue.set(l.drug_id, (drugRevenue.get(l.drug_id) ?? 0) + value);
    }
  }

  // --- Charges posted to accounts: revenue, never cash -----------------------------------
  const chargeRows = (await client.execute(sql`
    SELECT category, description, drug_id, amount_kobo FROM account_entries
    WHERE kind = 'charge' AND voided_at IS NULL AND entry_date BETWEEN ${from}::date AND ${to}::date`)) as unknown as {
    category: string;
    description: string;
    drug_id: string | null;
    amount_kobo: string;
  }[];
  for (const c of chargeRows) {
    const cat = LEDGER_CATEGORY[c.category] ?? "other";
    const kobo = n(c.amount_kobo);
    bump(revenueByCategory, cat, CATEGORY_LABELS[cat]!, kobo);
    if (cat === "consultation") bump(doctors, doctorOf(c.description), doctorOf(c.description), kobo);
    if (cat === "drugs") {
      drugRevenueKobo += kobo;
      if (c.drug_id) drugRevenue.set(c.drug_id, (drugRevenue.get(c.drug_id) ?? 0) + kobo);
    }
  }

  // --- Expenses --------------------------------------------------------------------------
  const expenseRows = await client
    .select()
    .from(expenses)
    .where(sql`${expenses.expenseDate} BETWEEN ${from}::date AND ${to}::date`)
    .orderBy(sql`${expenses.expenseDate} desc, ${expenses.recordedAt} desc`);
  const expensesByCategory = new Map<string, Row>();
  for (const e of expenseRows) if (!e.voidedAt) bump(expensesByCategory, e.category, EXPENSE_LABELS[e.category], e.amountKobo);

  // --- Drug cost: what the batches dispensed in the period cost --------------------------
  const costRows = (await client.execute(sql`
    SELECT m.drug_id, i.name, i.strength,
      sum(-m.quantity * b.unit_cost_kobo) FILTER (WHERE b.id IS NOT NULL)::bigint AS cost,
      sum(-m.quantity) FILTER (WHERE b.id IS NULL)::int AS unbatched
    FROM stock_movements m
    JOIN inventory_items i ON i.id = m.drug_id
    LEFT JOIN stock_batches b ON b.id = m.batch_id
    WHERE m.kind = 'dispense' AND m.voided_at IS NULL AND ${LAGOS_DAY("m.moved_at")} BETWEEN ${from}::date AND ${to}::date
    GROUP BY m.drug_id, i.name, i.strength`)) as unknown as { drug_id: string; name: string; strength: string | null; cost: string | null; unbatched: number | null }[];
  const drugCost = new Map(costRows.map((c) => [c.drug_id, n(c.cost)]));
  const drugNames = new Map(costRows.map((c) => [c.drug_id, [c.name, c.strength].filter(Boolean).join(" ")]));
  const missingNames = [...drugRevenue.keys()].filter((id) => !drugNames.has(id));
  if (missingNames.length) {
    const named = (await client.execute(sql`SELECT id, name, strength FROM inventory_items WHERE id IN (${sql.join(missingNames.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as {
      id: string;
      name: string;
      strength: string | null;
    }[];
    for (const d of named) drugNames.set(d.id, [d.name, d.strength].filter(Boolean).join(" "));
  }
  const drugCostKobo = [...drugCost.values()].reduce((s, v) => s + v, 0);
  const attributed = [...drugRevenue.values()].reduce((s, v) => s + v, 0);
  const top = [...new Set([...drugRevenue.keys(), ...drugCost.keys()])]
    .map((id) => {
      const revenueKobo = drugRevenue.get(id) ?? 0;
      const costKobo = drugCost.get(id) ?? 0;
      return { drugId: id, name: drugNames.get(id) ?? "Unknown drug", revenueKobo, costKobo, marginKobo: revenueKobo - costKobo };
    })
    .sort((a, b) => b.marginKobo - a.marginKobo)
    .slice(0, 10);

  // --- Receivables as at the end of the period, aged by charge (oldest paid first) -------
  const ledger = (await client.execute(sql`
    SELECT account_id, entry_date, amount_kobo FROM account_entries
    WHERE voided_at IS NULL AND entry_date <= ${to}::date
    ORDER BY account_id, entry_date, posted_at`)) as unknown as { account_id: string; entry_date: string | Date; amount_kobo: string }[];
  const receivables = { asOf: to, currentKobo: 0, d30Kobo: 0, d60Kobo: 0, d90Kobo: 0, totalKobo: 0 };
  const byAccount = new Map<string, { day: string; kobo: number }[]>();
  for (const e of ledger) {
    const list = byAccount.get(e.account_id) ?? [];
    list.push({ day: dayOf(e.entry_date), kobo: n(e.amount_kobo) });
    byAccount.set(e.account_id, list);
  }
  for (const entries of byAccount.values()) {
    let credit = -entries.reduce((s, e) => s + Math.min(0, e.kobo), 0);
    for (const e of entries) {
      if (e.kobo <= 0) continue;
      const settled = Math.min(credit, e.kobo);
      credit -= settled;
      const owed = e.kobo - settled;
      if (owed <= 0) continue;
      const age = daysIn(e.day, to) - 1;
      if (age >= 90) receivables.d90Kobo += owed;
      else if (age >= 60) receivables.d60Kobo += owed;
      else if (age >= 30) receivables.d30Kobo += owed;
      else receivables.currentKobo += owed;
      receivables.totalKobo += owed;
    }
  }

  // --- Over time ---------------------------------------------------------------------------
  const granularity: "day" | "month" = daysIn(from, to) <= 62 ? "day" : "month";
  const points = new Map<string, { key: string; label: string; cashKobo: number; expensesKobo: number }>();
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    const key = bucketKey(day, granularity);
    if (!points.has(key)) {
      const label =
        granularity === "day"
          ? d.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" })
          : d.toLocaleDateString("en-GB", { timeZone: "UTC", month: "short", year: "2-digit" });
      points.set(key, { key, label, cashKobo: 0, expensesKobo: 0 });
    }
  }
  for (const r of issued) {
    const p = points.get(bucketKey(dayOf(r.day), granularity));
    if (p) p.cashKobo += n(r.total_kobo);
  }
  for (const e of expenseRows) {
    if (e.voidedAt) continue;
    const p = points.get(bucketKey(e.expenseDate, granularity));
    if (p) p.expensesKobo += e.amountKobo;
  }

  const cashKobo = issued.reduce((s, r) => s + n(r.total_kobo), 0);
  const revenueKobo = sorted(revenueByCategory).reduce((s, r) => s + r.kobo, 0);
  const expensesKobo = sorted(expensesByCategory).reduce((s, r) => s + r.kobo, 0);
  const voided = receiptRows.filter((r) => r.status === "voided");
  const byOrder = (m: Map<string, Row>) => [...m.values()].sort((a, b) => CATEGORY_ORDER.indexOf(a.key) - CATEGORY_ORDER.indexOf(b.key));

  return {
    period,
    headline: { cashKobo, revenueKobo, expensesKobo, netKobo: cashKobo - expensesKobo },
    cashByMethod: [...byMethod.values()],
    cashByCategory: byOrder(cashByCategory),
    revenueByCategory: sorted(revenueByCategory),
    folders: sorted(folders),
    cashByArrangement: [...byArrangement.values()],
    byCashier: sorted(byCashier).map((r) => ({ ...r, averageKobo: r.count ? Math.round(r.kobo / r.count) : 0 })),
    consultationByDoctor: sorted(doctors),
    voided: { count: voided.length, kobo: voided.reduce((s, r) => s + n(r.total_kobo), 0) },
    expensesByCategory: EXPENSE_CATEGORIES.map((c) => expensesByCategory.get(c)).filter((r): r is Row => Boolean(r)),
    expenseList: expenseRows.map((e) => ({
      id: e.id,
      date: e.expenseDate,
      category: e.category,
      description: e.description,
      payee: e.payee,
      method: e.paymentMethod,
      reference: e.reference,
      kobo: e.amountKobo,
      fromStock: Boolean(e.stockBatchId),
      voided: Boolean(e.voidedAt),
      voidReason: e.voidReason,
    })),
    receivables,
    series: { granularity, points: [...points.values()] },
    drugMargin: {
      revenueKobo: drugRevenueKobo,
      costKobo: drugCostKobo,
      marginKobo: drugRevenueKobo - drugCostKobo,
      marginPct: drugRevenueKobo > 0 ? ((drugRevenueKobo - drugCostKobo) / drugRevenueKobo) * 100 : null,
      unattributedRevenueKobo: drugRevenueKobo - attributed,
      unbatchedUnits: costRows.reduce((s, c) => s + n(c.unbatched), 0),
      top,
    },
  };
}

/** The period and the one before it: the page shows them side by side. */
export async function getFinanceComparison(client: Client, period: Period): Promise<{ current: FinanceReport; previous: FinanceReport }> {
  const [current, previous] = await Promise.all([getFinanceReport(client, period), getFinanceReport(client, previousPeriod(period))]);
  return { current, previous };
}

/** Who looked at the hospital's finances, and at what period (Step 34). */
export async function logFinanceView(actor: { id: string; name: string; role: ActorRole }, period: Period, what: "page" | "excel" | "pdf") {
  await logEvent({
    category: "billing",
    action: what === "page" ? "finance.viewed" : "finance.exported",
    summary: `${actor.name} ${what === "page" ? "opened the money page" : `exported the money page as ${what === "excel" ? "Excel" : "PDF"}`} for ${period.label}`,
    actorId: actor.id,
    actorLabel: actor.name,
    actorRoleAtTime: actor.role,
    targetType: "finance_report",
    targetId: `${period.from}..${period.to}`,
    metadata: { from: period.from, to: period.to, preset: period.preset, what },
  });
}

// ---------------------------------------------------------------------------
// Expenses: entered by hand (drug purchases post themselves on receipt)
// ---------------------------------------------------------------------------

export type ExpenseInput = {
  expenseDate: string;
  category: ExpenseCategory;
  description: string;
  amountKobo: number;
  payee?: string | null;
  paymentMethod?: PaymentMode | null;
  reference?: string | null;
};

type Actor = { id: string; name: string; role: ActorRole };
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export async function recordExpense(client: Client, actor: Actor, input: ExpenseInput): Promise<Result<{ id: string }>> {
  if (actor.role !== "super_admin") return { ok: false, error: "Only a super admin records expenses" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expenseDate ?? "")) return { ok: false, error: "Enter the date" };
  if (!EXPENSE_CATEGORIES.includes(input.category)) return { ok: false, error: "Choose a category" };
  if (input.category === "drug_purchase") return { ok: false, error: "Drug purchases are recorded by receiving the stock in the pharmacy" };
  if (!input.description?.trim()) return { ok: false, error: "Describe the expense" };
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0 || input.amountKobo > MAX_PRICE_KOBO) return { ok: false, error: "Enter the amount" };
  if (input.paymentMethod && !PAYMENT_MODES.includes(input.paymentMethod)) return { ok: false, error: "Choose how it was paid" };
  const id = await client.transaction(async (tx) => {
    const [e] = await tx
      .insert(expenses)
      .values({
        expenseDate: input.expenseDate,
        category: input.category,
        description: input.description.trim(),
        amountKobo: input.amountKobo,
        payee: input.payee?.trim() || null,
        paymentMethod: input.paymentMethod ?? null,
        reference: input.reference?.trim() || null,
        recordedBy: actor.id,
      })
      .returning({ id: expenses.id });
    await logEvent({
      tx,
      category: "billing",
      action: "expense.recorded",
      summary: `${actor.name} recorded an expense of ${formatKobo(input.amountKobo)} (${input.category}): ${input.description.trim()}`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "expense",
      targetId: e!.id,
      metadata: { ...input },
    });
    return e!.id;
  });
  return { ok: true, value: { id } };
}

export async function voidExpense(client: Client, actor: Actor, id: string, reason: string): Promise<Result<{ voided: true }>> {
  if (actor.role !== "super_admin") return { ok: false, error: "Only a super admin voids expenses" };
  if (reason.trim().length < 3) return { ok: false, error: "Give a reason" };
  return client.transaction(async (tx) => {
    const [e] = await tx
      .update(expenses)
      .set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: reason.trim() })
      .where(and(eq(expenses.id, id), isNull(expenses.voidedAt)))
      .returning({ amountKobo: expenses.amountKobo, description: expenses.description });
    if (!e) return { ok: false as const, error: "Expense not found, or already voided" };
    await logEvent({
      tx,
      category: "billing",
      action: "expense.voided",
      summary: `${actor.name} voided the expense of ${formatKobo(e.amountKobo)} (${e.description}): ${reason.trim()}`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "expense",
      targetId: id,
      metadata: { reason: reason.trim() },
    });
    return { ok: true as const, value: { voided: true as const } };
  });
}
