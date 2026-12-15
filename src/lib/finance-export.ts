import "server-only";
import { getBaseFontFaces, getLogoMarkDataUri, getWordmarkDataUri } from "@/lib/pdf-assets";
import { escapeHtml } from "@/lib/pdf-templates/shared";
import { formatAmount } from "@/lib/money";
import { percentChange } from "@/lib/finance-period";
import { EXPENSE_LABELS } from "@/lib/finance-labels";
import { HOSPITAL_NAME } from "@/lib/brand";
import type { FinanceReport, Row } from "@/lib/finance";
import type { Cell, Sheet } from "@/lib/xlsx";

/**
 * The money page's exports (Step 34): an Excel workbook with one sheet per
 * breakdown, and a one-page PDF for board meetings. Both are built from the
 * same report object the page shows, so their figures are the screen's.
 */

type Comparison = { current: FinanceReport; previous: FinanceReport };

const ADDRESS = "NO. 2 Sultan Road, Ungwar Rimi, GRA, Kaduna";
const bold = (text: string): Cell => ({ text, bold: true });
const money = (kobo: number, b = false): Cell => ({ kobo, bold: b });
const pct = (now: number, before: number) => {
  const p = percentChange(now, before);
  return p === null ? "new" : `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
};

function header(c: Comparison, title: string): Cell[][] {
  return [[bold(HOSPITAL_NAME)], [ADDRESS], [bold(title)], [`Period: ${c.current.period.label}`], [`Compared with: ${c.previous.period.label}`], []];
}

function rowsSheet(c: Comparison, name: string, title: string, rows: Row[], opts: { count?: string; extra?: (r: Row) => Cell[]; extraHead?: string[] } = {}): Sheet {
  const total = rows.reduce((s, r) => s + r.kobo, 0);
  const count = rows.reduce((s, r) => s + r.count, 0);
  return {
    name,
    widths: [34, 14, 18, ...(opts.extraHead ?? []).map(() => 18)],
    rows: [
      ...header(c, title),
      [bold("Item"), bold(opts.count ?? "Count"), bold("Amount (NGN)"), ...(opts.extraHead ?? []).map(bold)],
      ...rows.map((r) => [r.label, r.count, money(r.kobo), ...(opts.extra?.(r) ?? [])]),
      [bold("TOTAL"), count, money(total, true)],
    ],
  };
}

export function financeWorkbook(c: Comparison): Sheet[] {
  const r = c.current;
  const p = c.previous;
  const h = r.headline;
  return [
    {
      name: "Summary",
      widths: [40, 20, 20, 12],
      rows: [
        ...header(c, "MONEY IN AND OUT"),
        [bold("Figure"), bold("This period (NGN)"), bold("Previous (NGN)"), bold("Change")],
        ["Cash received (money that arrived)", money(h.cashKobo), money(p.headline.cashKobo), pct(h.cashKobo, p.headline.cashKobo)],
        ["Revenue earned (services rendered, paid or not)", money(h.revenueKobo), money(p.headline.revenueKobo), pct(h.revenueKobo, p.headline.revenueKobo)],
        ["Expenses", money(h.expensesKobo), money(p.headline.expensesKobo), pct(h.expensesKobo, p.headline.expensesKobo)],
        [bold("Net (cash received − expenses)"), money(h.netKobo, true), money(p.headline.netKobo, true), pct(h.netKobo, p.headline.netKobo)],
        [],
        ["Voided receipts", r.voided.count, money(r.voided.kobo)],
        [],
        [bold(`Owed to the hospital, as at ${r.receivables.asOf}`)],
        ["Current (under 30 days)", null, money(r.receivables.currentKobo)],
        ["30 to 59 days", null, money(r.receivables.d30Kobo)],
        ["60 to 89 days", null, money(r.receivables.d60Kobo)],
        ["90 days and over", null, money(r.receivables.d90Kobo)],
        [bold("Total receivables"), null, money(r.receivables.totalKobo, true)],
      ],
    },
    rowsSheet(c, "Cash by method", "CASH RECEIVED BY METHOD", r.cashByMethod, { count: "Receipts" }),
    rowsSheet(c, "Cash by category", "CASH RECEIVED BY WHAT IT PAID FOR", r.cashByCategory, { count: "Lines" }),
    rowsSheet(c, "Revenue by category", "REVENUE EARNED BY CATEGORY", r.revenueByCategory, { count: "Lines" }),
    rowsSheet(c, "Registration folders", "REGISTRATION (FOLDERS): REVENUE", r.folders, { count: "Sold" }),
    rowsSheet(c, "By arrangement", "CASH RECEIVED BY PAYMENT ARRANGEMENT", r.cashByArrangement, { count: "Receipts" }),
    rowsSheet(c, "By cashier", "CASH RECEIVED BY CASHIER", r.byCashier, {
      count: "Receipts",
      extraHead: ["Average (NGN)"],
      extra: (x) => [money((x as Row & { averageKobo: number }).averageKobo)],
    }),
    rowsSheet(c, "Consultations by doctor", "CONSULTATION REVENUE BY DOCTOR", r.consultationByDoctor),
    rowsSheet(c, "Expenses by category", "EXPENSES BY CATEGORY", r.expensesByCategory),
    {
      name: "Expenses",
      widths: [12, 18, 40, 22, 12, 16, 18, 10],
      rows: [
        ...header(c, "EXPENSES IN THE PERIOD"),
        [bold("Date"), bold("Category"), bold("Description"), bold("Payee"), bold("Method"), bold("Reference"), bold("Amount (NGN)"), bold("Status")],
        ...r.expenseList.map((e) => [e.date, EXPENSE_LABELS[e.category], e.description, e.payee ?? "", e.method ?? "", e.reference ?? "", money(e.kobo), e.voided ? `VOIDED: ${e.voidReason}` : ""]),
        [bold("TOTAL (not voided)"), null, null, null, null, null, money(r.headline.expensesKobo, true)],
      ],
    },
    {
      name: "Drug margin",
      widths: [36, 18, 18, 18],
      rows: [
        ...header(c, "DRUG MARGIN"),
        ["Drug revenue", money(r.drugMargin.revenueKobo)],
        ["Cost of drugs dispensed", money(r.drugMargin.costKobo)],
        [bold("Gross margin"), money(r.drugMargin.marginKobo, true)],
        ["Gross margin %", r.drugMargin.marginPct === null ? "" : `${r.drugMargin.marginPct.toFixed(1)}%`],
        ["Revenue not tied to one drug", money(r.drugMargin.unattributedRevenueKobo)],
        ["Units dispensed with no batch (cost unknown)", r.drugMargin.unbatchedUnits],
        [],
        [bold("Top drugs by margin"), bold("Revenue (NGN)"), bold("Cost (NGN)"), bold("Margin (NGN)")],
        ...r.drugMargin.top.map((d) => [d.name, money(d.revenueKobo), money(d.costKobo), money(d.marginKobo)]),
      ],
    },
    {
      name: "Over time",
      widths: [14, 18, 18],
      rows: [
        ...header(c, `CASH IN AND EXPENSES BY ${r.series.granularity === "day" ? "DAY" : "MONTH"}`),
        [bold(r.series.granularity === "day" ? "Day" : "Month"), bold("Cash received (NGN)"), bold("Expenses (NGN)")],
        ...r.series.points.map((p2) => [p2.key, money(p2.cashKobo), money(p2.expensesKobo)]),
        [bold("TOTAL"), money(r.headline.cashKobo, true), money(r.headline.expensesKobo, true)],
      ],
    },
  ];
}

/** The one-page board summary. */
export function financePdfHtml(c: Comparison): string {
  const r = c.current;
  const p = c.previous;
  const h = r.headline;
  const amt = (k: number) => escapeHtml(formatAmount(k));
  const line = (label: string, now: number, before: number, strong = false) =>
    `<tr${strong ? ' class="strong"' : ""}><td>${escapeHtml(label)}</td><td class="n">${amt(now)}</td><td class="n">${amt(before)}</td><td class="n">${escapeHtml(pct(now, before))}</td></tr>`;
  const list = (rows: Row[], limit = 8) =>
    rows
      .slice(0, limit)
      .map((x) => `<tr><td>${escapeHtml(x.label)}</td><td class="n">${amt(x.kobo)}</td></tr>`)
      .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="pdf-margin" content="10mm 12mm 10mm 12mm" />
<style>
${getBaseFontFaces()}
@page { size: A4 portrait; margin: 10mm 12mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Inter", sans-serif; color: #111; font-size: 9pt; font-variant-numeric: tabular-nums; }
.letterhead { display: flex; align-items: center; gap: 3mm; border-bottom: 1pt solid #111; padding-bottom: 3mm; }
.letterhead .mark { width: 16mm; }
.letterhead .word img { width: 52mm; }
.letterhead .addr { margin-left: auto; font-size: 8pt; text-align: right; line-height: 1.4; }
h1 { font-size: 13pt; margin: 4mm 0 0; letter-spacing: 0.5pt; }
.period { margin: 1mm 0 3mm; font-size: 9pt; }
table { width: 100%; border-collapse: collapse; }
td, th { padding: 1.2mm 1.5mm; border-bottom: 0.4pt solid #bbb; text-align: left; }
th { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.3pt; border-bottom: 0.8pt solid #111; }
.n { text-align: right; white-space: nowrap; }
.strong td { font-weight: 700; border-top: 0.8pt solid #111; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; margin-top: 4mm; }
h2 { font-size: 9.5pt; margin: 0 0 1mm; text-transform: uppercase; letter-spacing: 0.4pt; }
.note { font-size: 7.5pt; color: #444; margin-top: 3mm; }
</style></head><body>
<div class="letterhead">
  <img class="mark" src="${getLogoMarkDataUri()}" alt="" />
  <div class="word"><img src="${getWordmarkDataUri()}" alt="${escapeHtml(HOSPITAL_NAME)}" /></div>
  <div class="addr">${escapeHtml(ADDRESS)}<br />Financial summary · prepared ${escapeHtml(new Date().toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }))}</div>
</div>
<h1>MONEY IN AND OUT</h1>
<p class="period">${escapeHtml(r.period.label)} · compared with ${escapeHtml(p.period.label)}. Amounts in naira.</p>
<table>
  <thead><tr><th>Figure</th><th class="n">This period</th><th class="n">Previous</th><th class="n">Change</th></tr></thead>
  <tbody>
    ${line("Cash received (money that arrived)", h.cashKobo, p.headline.cashKobo)}
    ${line("Revenue earned (services rendered, paid or not)", h.revenueKobo, p.headline.revenueKobo)}
    ${line("Expenses", h.expensesKobo, p.headline.expensesKobo)}
    ${line("Net (cash received − expenses)", h.netKobo, p.headline.netKobo, true)}
  </tbody>
</table>
<div class="grid">
  <div><h2>Revenue earned by category</h2><table>${list(r.revenueByCategory)}</table></div>
  <div><h2>Cash received by method</h2><table>${list(r.cashByMethod)}<tr><td>Voided receipts (${r.voided.count})</td><td class="n">${amt(r.voided.kobo)}</td></tr></table></div>
  <div><h2>Owed to the hospital (as at ${escapeHtml(r.receivables.asOf)})</h2><table>
    <tr><td>Under 30 days</td><td class="n">${amt(r.receivables.currentKobo)}</td></tr>
    <tr><td>30 to 59 days</td><td class="n">${amt(r.receivables.d30Kobo)}</td></tr>
    <tr><td>60 to 89 days</td><td class="n">${amt(r.receivables.d60Kobo)}</td></tr>
    <tr><td>90 days and over</td><td class="n">${amt(r.receivables.d90Kobo)}</td></tr>
    <tr class="strong"><td>Total</td><td class="n">${amt(r.receivables.totalKobo)}</td></tr>
  </table></div>
  <div><h2>Expenses by category</h2><table>${list(r.expensesByCategory)}</table></div>
  <div><h2>Drug margin</h2><table>
    <tr><td>Drug revenue</td><td class="n">${amt(r.drugMargin.revenueKobo)}</td></tr>
    <tr><td>Cost of drugs dispensed</td><td class="n">${amt(r.drugMargin.costKobo)}</td></tr>
    <tr class="strong"><td>Gross margin${r.drugMargin.marginPct === null ? "" : ` (${r.drugMargin.marginPct.toFixed(1)}%)`}</td><td class="n">${amt(r.drugMargin.marginKobo)}</td></tr>
  </table></div>
  <div><h2>Cash received by arrangement</h2><table>${list(r.cashByArrangement.filter((x) => x.kobo !== 0))}</table></div>
</div>
<p class="note">Cash received is money that arrived (receipts, voids excluded). Revenue earned is services rendered in the period, paid or not: desk sales plus charges posted to accounts. The difference is owed to the hospital. Negative amounts are shown in brackets.</p>
</body></html>`;
}
