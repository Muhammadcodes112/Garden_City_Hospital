import { getLogoMarkDataUri, getSerifFontFaces } from "@/lib/pdf-assets";
import { formatAmount } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { escapeHtml } from "@/lib/pdf-templates/shared";

/**
 * The MEDICAL BILL (Step 30), laid out as the hospital's paper form: ruled
 * rows with the label on the left and the value printed on the line,
 * "Prepared By" and "MGT" signature lines at the foot. A standalone A4
 * document with its own @page rules; nothing from the app's styles.
 * Figures come from the bill's frozen snapshot, never from live data.
 */

export type MedicalBillDoc = {
  billNo: string;
  /** Set on a revised bill: the number it replaces. */
  supersedesBillNo: string | null;
  /** Set when a later bill replaced this one. */
  supersededByBillNo: string | null;
  patientName: string;
  fileNo: string;
  phone: string;
  admittedAt: string;
  dischargeDate: string;
  ward: string;
  totalKobo: number;
  depositKobo: number;
  balanceKobo: number;
  preparedByName: string;
  /** Null until management approves in the system. */
  approvedByName: string | null;
};

export function formatBillNo(n: number): string {
  return n.toString().padStart(7, "0");
}

export function medicalBillHtml(d: MedicalBillDoc): string {
  const row = (label: string, value: string) =>
    `<div class="row"><span class="label">${label}:</span><span class="value">${escapeHtml(value)}</span></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<title>Medical Bill ${escapeHtml(d.billNo)}</title>
<style>
${getSerifFontFaces()}
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; }
body { font-family: "Lora", "Times New Roman", serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: 210mm; height: 297mm; padding: 16mm 20mm 18mm; position: relative; overflow: hidden; }
@media screen { body { background: #e5e5e5; } .page { margin: 8mm auto; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.25); } }
header { display: flex; align-items: flex-start; gap: 4mm; padding-bottom: 2mm; border-bottom: 1.4pt solid #111; }
header img { width: 22mm; height: auto; margin-top: 1mm; }
.brand { flex: 1; text-align: center; }
.brand h1 { margin: 0; font-size: 19pt; font-weight: 700; letter-spacing: 0.06em; white-space: nowrap; }
.brand p { margin: 0; font-size: 9pt; line-height: 1.35; }
.meta { display: flex; justify-content: flex-end; font-size: 9pt; margin-top: 2mm; min-height: 4mm; }
h2 { text-align: center; font-size: 14pt; font-weight: 700; margin: 8mm 0 1mm; letter-spacing: 0.02em; }
.revised { text-align: center; font-size: 10pt; font-weight: 700; margin: 0; }
.superseded { text-align: center; font-size: 10pt; font-weight: 700; margin: 2mm 0 0; padding: 1.5mm; border: 1.2pt solid #111; }
.rows { margin-top: 9mm; }
.row { display: flex; align-items: flex-end; gap: 2mm; height: 15.5mm; }
.label { font-weight: 700; font-size: 12pt; white-space: nowrap; }
.value { flex: 1; border-bottom: 0.9pt solid #111; font-size: 12pt; padding: 0 2mm 1mm; min-height: 6mm; }
.money .value { font-variant-numeric: tabular-nums; }
footer { position: absolute; left: 20mm; right: 20mm; top: 228mm; display: flex; justify-content: space-between; }
.sign { width: 62mm; }
.sign.mgt { width: 48mm; text-align: left; }
.sign .title { font-weight: 700; font-size: 12pt; }
.sign .line { border-bottom: 0.9pt solid #111; height: 14mm; }
.sign .name { font-size: 10pt; margin-top: 1.5mm; min-height: 5mm; }
</style></head>
<body><div class="page">
<header>
  <img src="${getLogoMarkDataUri()}" alt="" />
  <div class="brand">
    <h1>GARDEN CITY SPECIALIST HOSPITAL</h1>
    <p>No. 2 Sultan Road Ungwar Rimi GRA, Kaduna.</p>
    <p>E-mail: gardencityspecialisthospital@yahoo.com</p>
    <p>Tel: 08072372888, 08075004800, 08023095497</p>
  </div>
</header>
<div class="meta"><span>Bill No. ${escapeHtml(d.billNo)}</span></div>
<h2>MEDICAL BILL</h2>
${d.supersedesBillNo ? `<p class="revised">REVISED — supersedes bill ${escapeHtml(d.supersedesBillNo)}</p>` : ""}
${d.supersededByBillNo ? `<p class="superseded">SUPERSEDED by bill ${escapeHtml(d.supersededByBillNo)}: do not use this copy</p>` : ""}
<div class="rows">
  ${row("Patient Name", d.patientName)}
  ${row("File No", d.fileNo)}
  ${row("Phone No", d.phone)}
  ${row("Date of Admin", formatDate(d.admittedAt))}
  ${row("Date of Discharge", formatDate(d.dischargeDate))}
  ${row("Ward", d.ward)}
  <div class="money">
    ${row("Total Discharge Bill", formatAmount(d.totalKobo))}
    ${row("Deposit", formatAmount(d.depositKobo))}
    ${row("Balance", formatAmount(d.balanceKobo))}
  </div>
</div>
<footer>
  <div class="sign"><div class="title">Prepared By</div><div class="line"></div><div class="name">${escapeHtml(d.preparedByName)}</div></div>
  <div class="sign mgt"><div class="title">MGT</div><div class="line"></div><div class="name">${escapeHtml(d.approvedByName ?? "")}</div></div>
</footer>
</div></body></html>`;
}
