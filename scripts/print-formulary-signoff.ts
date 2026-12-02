/**
 * Step 28: prints the formulary exactly as scripts/seed-formulary.ts will seed
 * it, grouped as the picker shows it, for the pharmacist to check and sign
 * before it goes live. Each drug lists any similar drug already in the
 * catalogue (with its price), so duplicates can be spotted.
 *
 *   npx tsx scripts/print-formulary-signoff.ts [output.pdf | output.html]
 */
import "dotenv/config";
import fs from "fs";
import postgres from "postgres";
import { FORMULARY, FORMULARY_GROUPS, FORM_DEFAULTS, DRUG_FORM_LABELS, drugDisplayName, type FormularyEntry } from "../src/lib/formulary";
import { renderPdf } from "../src/lib/pdf";
import { escapeHtml } from "../src/lib/pdf-templates/shared";

type Existing = { name: string; strength: string; unit: string | null; unit_price: number };

/** Lower-case letters only, with y→i so "Amoxycillin" meets "Amoxicillin". */
const norm = (s: string) => s.toLowerCase().replace(/y/g, "i").replace(/[^a-z]/g, "");

const STOP = new Set(["vitamin", "solution", "dextrose", "saline", "strength", "water", "penicillin"]);

/** Similar drugs already in the catalogue: the generic's main word or the brand appears in the name. */
function similar(e: FormularyEntry, existing: Existing[]): Existing[] {
  const keys = [e.generic.split(/[\s/]+/)[0]!, e.brand ?? ""]
    .map(norm)
    .filter((k) => k.length >= 4 && !STOP.has(k));
  if (keys.length === 0) return [];
  return existing.filter((x) => keys.some((k) => norm(x.name).includes(k))).slice(0, 4);
}

function naira(n: number): string {
  return `₦${n.toLocaleString("en-NG")}`;
}

async function main() {
  const out = process.argv[2] ?? "formulary-signoff.pdf";
  const sql = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1, connect_timeout: 30 });
  const existing = await sql<Existing[]>`
    SELECT name, coalesce(strength, '') AS strength, unit, unit_price FROM inventory_items
    WHERE NOT in_formulary ORDER BY name`;
  await sql.end();

  let n = 0;
  let withMatches = 0;
  const groups = FORMULARY_GROUPS.map((g) => {
    const rows = FORMULARY.filter((e) => g.forms.includes(e.form))
      .map((e) => {
        n++;
        const matches = similar(e, existing);
        if (matches.length) withMatches++;
        const matchHtml = matches.length
          ? matches
              .map((m) => `${escapeHtml(m.name)}${m.strength ? ` ${escapeHtml(m.strength)}` : ""} <span class="muted">(${escapeHtml(m.unit ?? "")} ${naira(m.unit_price)})</span>`)
              .join("<br>")
          : `<span class="muted">—</span>`;
        return `<tr>
          <td class="num">${n}</td>
          <td><b>${escapeHtml(drugDisplayName(e))}</b></td>
          <td>${escapeHtml(e.strength ?? "")}</td>
          <td>${DRUG_FORM_LABELS[e.form]}</td>
          <td>${FORM_DEFAULTS[e.form].unit}</td>
          <td class="match">${matchHtml}</td>
          <td class="tick"></td>
        </tr>`;
      })
      .join("");
    return `<h2>${escapeHtml(g.label)}</h2>
      <table>
        <thead><tr><th class="num">#</th><th>Drug (generic, brand in brackets)</th><th>Strength</th><th>Form</th><th>Price per</th><th>Similar drug already in the catalogue</th><th class="tick">OK ✓</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }).join("");

  const today = new Date().toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" });
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 14mm 12mm; }
    html, body { background: #fff; }
    body { font-family: Arial, sans-serif; font-size: 9pt; color: #111; }
    h1 { font-size: 15pt; margin: 0; }
    h2 { font-size: 11pt; margin: 14px 0 4px; border-bottom: 1px solid #111; padding-bottom: 2px; }
    .sub { margin: 2px 0 8px; }
    ul { margin: 4px 0 6px 16px; padding: 0; }
    table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
    tr { page-break-inside: avoid; }
    th, td { border: 0.5px solid #888; padding: 3px 4px; text-align: left; vertical-align: top; }
    th { background: #eee; font-size: 8pt; }
    .num { width: 18px; text-align: right; }
    .tick { width: 34px; }
    .match { font-size: 7.5pt; width: 36%; }
    .muted { color: #666; }
    .sign { margin-top: 18px; page-break-inside: avoid; }
    .sign .line { display: flex; gap: 10px; margin-top: 16px; }
    .sign .line span { flex: 1; border-bottom: 1px solid #111; height: 16px; }
    .sign .changes { border: 1px solid #111; height: 90px; margin-top: 6px; }
  </style></head><body>
    <h1>Garden City Specialist Hospital: formulary for sign-off</h1>
    <p class="sub">Printed ${today}. ${n} drugs in ${FORMULARY_GROUPS.length} groups, in the order the prescription picker will show them. ${withMatches} have a similar drug already in the catalogue.</p>
    <ul>
      <li>Each drug is stored generic name first with the brand in brackets, so doctors find it by either name. Strength is kept separate and prints on its own line on the prescription.</li>
      <li>Every drug here is added <b>without a price</b>. It shows "Set price" and can't be sold at the cashier until the pharmacy prices it. "Price per" is the unit that price will be for. Correct it if wrong.</li>
      <li>"Similar drug already in the catalogue" is the existing priced list. If one is the same product, note it below so the two aren't sold as separate items.</li>
      <li>Tick each correct row; write any change (name, strength, form, unit, or a drug to add or drop) in the box at the end.</li>
    </ul>
    ${groups}
    <div class="sign">
      <b>Changes required</b>
      <div class="changes"></div>
      <div class="line"><b>Pharmacist</b><span></span><b>Signature</b><span></span><b>Date</b><span></span></div>
    </div>
  </body></html>`;

  fs.writeFileSync(out, out.endsWith(".html") ? html : await renderPdf(html));
  console.log(`Wrote ${out}: ${n} drugs, ${withMatches} with a similar existing entry.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
