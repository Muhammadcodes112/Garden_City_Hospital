/**
 * Step 45: three pages compressed (records, patients, the admin access code).
 *
 *   npx tsx scripts/test-step45.ts
 *
 * No server, no database:
 * - withDoctorTitle adds "Dr." once and never to a name that already has a title.
 * - The search API builds no "Dr. ${...}" string by hand any more.
 * - Records: no description line, no labels above the filters, one table at every width.
 * - Patients: one tab strip with a hidden scrollbar, Doctor and Last visit as two columns,
 *   the AWAITING PAYMENT chip only once in the panel, "not recorded" vs "none known".
 * - Access code: no countdown ring, the code at 19px.
 * The 1440x900 screenshots are the other half of the check.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withDoctorTitle } from "../src/lib/doctor-title";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
let fail = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

// Step 47 changed the rule: one format ("Dr. Name", natural case) whatever was typed.
for (const [input, want] of [
  ["Amir", "Dr. Amir"],
  ["Dr Amir", "Dr. Amir"],
  ["Dr. Amir", "Dr. Amir"],
  ["dr. amir", "Dr. Amir"],
  ["DR AMIR", "Dr. Amir"],
  ["Doctor Amir", "Dr. Amir"],
  ["Dr. Dr Amir", "Dr. Amir"],
  ["Prof. Bello", "Prof. Bello"],
  ["Mrs. Okafor", "Dr. Mrs. Okafor"],
  ["  Amir   Bello ", "Dr. Amir Bello"],
  ["Drew Barry", "Dr. Drew Barry"],
  ["Dramani Bello", "Dr. Dramani Bello"],
  ["drbarmani", "Dr. Barmani"],
  ["", ""],
  [null, ""],
] as const) {
  check(`withDoctorTitle(${JSON.stringify(input)})`, withDoctorTitle(input) === want, withDoctorTitle(input));
}
check("no doubled title from any input", ["Dr Amir", "Dr. Amir", "Dr.Amir"].every((n) => !/^dr\.?\s*dr/i.test(withDoctorTitle(n))));

const search = read("src/lib/search.ts");
check("search.ts: no hand-built Dr. prefix", !/Dr\. \$\{/.test(search));
check("search.ts: prescriber goes through withDoctorTitle", /prescriber: withDoctorTitle\(/.test(search));

const records = read("src/components/records/records-view.tsx");
check("records: description line removed", !/Search, filter, preview, download, and manage/.test(records));
check("records: no uppercase labels above filters", !/<label className="[^"]*uppercase/.test(records));
check("records: no card list, one table", !/xl:hidden|hidden xl:block/.test(records));
check("records: Prescriber column", />Prescriber</.test(records));
check("records: Open is the only text button", (records.match(/>Open</g) ?? []).length === 1);

const patients = read("src/components/patients/patients-view.tsx");
check("patients: tab strip hides its scrollbar", /\[scrollbar-width:none\]/.test(patients) && /\[&::-webkit-scrollbar\]:hidden/.test(patients));
check("patients: no DOCTOR / LAST VISIT header", !/DOCTOR \/ LAST VISIT/i.test(patients));
check("patients: Doctor and Last visit columns", />Doctor</.test(patients) && />Last visit</.test(patients));
check("patients: Scheme not set is a tab", /id: "unset", label: "Scheme not set"/.test(patients));
check("patients: Awaiting payment is a tab", /id: "awaiting", label: "Awaiting payment"/.test(patients));
check("patients: top 'Showing ... active patient records' line removed", !/active patient records/.test(patients));
check("patients: panel 308px", /lg:grid-cols-\[minmax\(0,1fr\)_308px\]/.test(patients));
check("patients: allergy says 'not recorded' and 'No known allergies' apart", /Allergies not recorded/.test(patients) && /No known allergies/.test(patients));
const link = read("src/components/accounts/account-link.tsx");
check("account row: no AWAITING PAYMENT chip (it sits with the other chips)", !/AwaitingPaymentChip/.test(link));
const caseFile = read("src/components/patients/patient-case-file-modal.tsx");
check("case file header still shows AWAITING PAYMENT", /registrationPaid === false \? <AwaitingPaymentChip/.test(caseFile));
const api = read("src/app/api/patients/route.ts");
check("patients API: per-tab counts", /counts,/.test(api) && /awaiting: sql/.test(api) && /unset: sql/.test(api));

const code = read("src/components/admin/access-code-card.tsx");
check("access code: no countdown ring", !/<circle/.test(code));
check("access code: code at 19px", /font-mono text-\[19px\]/.test(code));
check("access code: 5px bar", /h-\[5px\]/.test(code));

console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
process.exit(fail ? 1 : 0);
