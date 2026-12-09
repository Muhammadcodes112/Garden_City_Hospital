import { getBaseFontFaces, getLogoMarkDataUri, getWordmarkDataUri } from "@/lib/pdf-assets";
import { formatAmount } from "@/lib/money";
import { statementDate, type Statement } from "@/lib/statement";
import { escapeHtml } from "@/lib/pdf-templates/shared";

/**
 * The STATEMENT OF ACCOUNT (Step 30), laid out as the hospital's paper
 * statement: letterhead, the account's name and FILE number, then a ruled
 * table. The letterhead, name and column headings sit in <thead>, which the
 * print engine repeats on every page; the totals are ordinary rows at the
 * end, so they print once, on the last page. Standalone A4 document.
 */

export type StatementDoc = {
  displayName: string;
  hospitalNo: string;
  from: string;
  to: string;
  statement: Statement;
};

/** Physical margins for puppeteer (it ignores @page margins; see src/lib/pdf.ts). */
const MARGIN = "10mm 10mm 12mm 10mm";

export function statementHtml(d: StatementDoc): string {
  const s = d.statement;
  const cols = s.columns;
  const blank = "";
  const money = (kobo: number | null | undefined) => (kobo === null || kobo === undefined ? blank : formatAmount(kobo));
  const cells = (amounts: Record<string, number>) => cols.map((c) => `<td class="n">${money(amounts[c.key])}</td>`).join("");
  const emptyCells = cols.map(() => `<td></td>`).join("");
  const colCount = 4 + cols.length;

  const body = [
    s.opening
      ? `<tr><td class="d">${statementDate(s.opening.date)}</td><td>BALS BF</td>${emptyCells}<td></td><td class="n">${money(s.opening.totalKobo)}</td></tr>`
      : "",
    ...s.rows.map(
      (r) =>
        `<tr><td class="d">${statementDate(r.date)}</td><td>${escapeHtml(r.name)}</td>${cells(r.amounts)}<td class="n">${r.depositKobo ? money(r.depositKobo) : ""}</td><td class="n">${money(r.totalKobo)}</td></tr>`,
    ),
  ].join("");

  const totals = `
    <tr class="tot"><td></td><td>SUB TOTAL</td>${cells(s.subTotal.amounts)}<td></td><td class="n">${money(s.subTotal.totalKobo)}</td></tr>
    <tr class="tot"><td></td><td>LESS DEPOSIT</td>${emptyCells}<td></td><td class="n">${formatAmount(-s.lessDepositKobo)}</td></tr>
    <tr class="tot pay"><td></td><td>AMOUNT TO PAY</td>${emptyCells}<td></td><td class="n">${money(s.amountToPayKobo)}</td></tr>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="pdf-margin" content="${MARGIN}" />
<title>Statement ${escapeHtml(d.hospitalNo)}</title>
<style>
${getBaseFontFaces()}
@page { size: A4 portrait; margin: ${MARGIN}; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; }
body { font-family: "Inter", Calibri, Arial, sans-serif; font-size: 9.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@media screen { body { width: 190mm; margin: 8mm auto; } }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
.grid .lh td { border: none; padding: 0; }
.letterhead { display: flex; align-items: center; gap: 3mm; padding-bottom: 3mm; }
.letterhead .mark { width: 22mm; height: auto; }
.letterhead .word { display: flex; flex-direction: column; }
.letterhead .word img { width: 62mm; height: auto; }
.letterhead .tag { color: #c8102e; font-style: italic; font-weight: 600; font-size: 9pt; margin-left: 9mm; }
.letterhead .addr { margin-left: auto; border-left: 1.2pt solid #111; padding-left: 3mm; font-size: 8.5pt; line-height: 1.4; text-align: left; }
.grid .acct td { border: none; padding: 0 1mm; height: 6.5mm; font-weight: 700; font-size: 10.5pt; }
.grid th, .grid td { border: 0.75pt solid #000; padding: 1mm 1.5mm; height: 6.5mm; font-size: 10pt; }
.grid th { text-align: left; font-weight: 400; }
td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.d { text-align: right; white-space: nowrap; }
.pay td { font-weight: 700; }
.sign { margin-top: 10mm; break-inside: avoid; page-break-inside: avoid; width: 60mm; }
.sign .line { border-bottom: 0.8pt solid #111; height: 12mm; }
.sign p { margin: 2mm 0 0; }
</style></head>
<body>
<table class="grid">
  <thead>
    <tr class="lh"><td colspan="${colCount}">
      <div class="letterhead">
        <img class="mark" src="${getLogoMarkDataUri()}" alt="" />
        <div class="word"><img src="${getWordmarkDataUri()}" alt="GARDEN CITY SPECIALIST HOSPITAL" /><span class="tag">...Hospitality in Hospital</span></div>
        <div class="addr">NO. 2 Sultan Road, Ungwar Rimi, GRA, Kaduna<br />E-mail: gardencityspecialisthospital@yahoo.com<br />Tel: 062293293, 08077062451</div>
      </div>
    </td></tr>
    <tr class="acct"><td colspan="${colCount}">${escapeHtml(d.displayName.toUpperCase())}</td></tr>
    <tr class="acct"><td colspan="${colCount}" style="padding-bottom:1mm">FILE:${escapeHtml(d.hospitalNo)}</td></tr>
    <tr><th>DATE</th><th>NAME</th>${cols.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}<th>DEPOSIT</th><th>TOTAL</th></tr>
  </thead>
  <tbody>${body}${totals}</tbody>
</table>
<div class="sign"><div class="line"></div><p>MANAGEMENT.</p></div>
</body></html>`;
}
