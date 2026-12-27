/**
 * Step 47: one heading per page through the shared PageHeader, Users & roles as a
 * table, no Staff door, and prescriber names stored bare and shown one way.
 *
 *   npx tsx scripts/test-step47.ts
 *
 * No server, no database. The 1440x900 screenshots are the other half of the check.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripDoctorTitle, withDoctorTitle } from "../src/lib/doctor-title";
import { prescriptionDataSchema, prescriptionCompleteSchema } from "../src/lib/validators/prescription";
import { labRequestDataSchema } from "../src/lib/validators/lab-request";
import { medicalReportDataSchema } from "../src/lib/validators/medical-report";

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

// A. Every page through PageHeader, none with an <h1> of its own.
const PAGES = [
  "src/components/dashboard/dash-ui.tsx",
  "src/components/patients/patients-view.tsx",
  "src/components/records/records-view.tsx",
  "src/components/admissions/admissions-view.tsx",
  "src/components/ward/vitals-board.tsx",
  "src/components/ward/medication-round.tsx",
  "src/app/(billing)/billing/page.tsx",
  "src/components/pharmacy/pharmacy-view.tsx",
  "src/components/inventory/inventory-view.tsx",
  "src/components/admin/price-list-view.tsx",
  "src/components/admin/users-roles-view.tsx",
  "src/components/admin/activity-log-view.tsx",
  "src/app/(staff)/(super)/settings/page.tsx",
];
for (const f of PAGES) {
  const s = read(f);
  check(`${f}: uses PageHeader`, /<PageHeader\b/.test(s));
  check(`${f}: no <h1> of its own`, !/<h1[\s>]/.test(s));
}
check("one shared component", existsSync(join(ROOT, "src/components/layout/page-header.tsx")) && !existsSync(join(ROOT, "src/components/layout/page-bar.tsx")));
check("Metrics: no heading of its own", !/<h1[\s>]/.test(read("src/components/admin/cash-metrics-view.tsx")));
check("descriptions gone", !/Manage every account — patients and hospital staff/.test(read("src/components/admin/users-roles-view.tsx")) && !/Complete, immutable system audit trail/.test(read("src/components/admin/activity-log-view.tsx")) && !/Every price the cashier charges comes from this list/.test(read("src/components/admin/price-list-view.tsx")));

// B. Users & roles: a table of the seven roles, one line each.
const users = read("src/components/admin/users-roles-view.tsx");
const lines = [...users.matchAll(/\{ role: "(\w+)", line: "([^"]+)" \}/g)];
check("seven roles in the table", lines.length === 7, String(lines.length));
check("each role one sentence-ish line under 90 chars", lines.every((m) => m[2].length <= 90));
check("roles table rows 45px", /<tr key=\{role\} className="h-\[45px\]">/.test(users));
check("View opens the detail", /setRoleDetail\(role\)/.test(users) && /TIER_CARDS\.find\(\(t\) => t\.role === roleDetail\)/.test(users));
check("no role cards grid", !/TIER CARDS/.test(users));
check("Settings tabs in the app bar", /nav=\{nav\}/.test(read("src/app/(staff)/(super)/settings/page.tsx")));

// C. No Staff door.
check("/users route deleted", !existsSync(join(ROOT, "src/app/(staff)/(super)/users/page.tsx")));
check("Staff nav item gone", !/href: "\/users"/.test(read("src/components/layout/nav-items.ts")));
check("middleware no longer lists /users", !/"\/users"/.test(read("src/middleware.ts")));

// D. Names: stored bare, shown one way.
for (const [typed, stored, shown] of [
  ["Dr Amir", "Amir", "Dr. Amir"],
  ["Dr. Amir", "Amir", "Dr. Amir"],
  ["DR AMINU", "Aminu", "Dr. Aminu"],
  ["amir", "Amir", "Dr. Amir"],
  ["drbarmani", "Barmani", "Dr. Barmani"],
  ["Dr. Amir Ahmed Ibrahim", "Amir Ahmed Ibrahim", "Dr. Amir Ahmed Ibrahim"],
  ["dr abubakar", "Abubakar", "Dr. Abubakar"],
  ["McDonald", "McDonald", "Dr. McDonald"],
  ["o'neil", "O'Neil", "Dr. O'Neil"],
] as const) {
  check(`stored ${JSON.stringify(typed)}`, stripDoctorTitle(typed) === stored, stripDoctorTitle(typed));
  check(`shown ${JSON.stringify(typed)}`, withDoctorTitle(typed) === shown, withDoctorTitle(typed));
}
check("prescription draft saves bare", prescriptionDataSchema.parse({ prescriberName: "DR AMINU" }).prescriberName === "Aminu");
check("prescription complete saves bare", prescriptionCompleteSchema.safeParse({ prescriberName: "Dr Amir", items: [{ drugName: "x", dose: "1", frequency: "bd" }] }).data?.prescriberName === "Amir");
check("lab request saves bare", labRequestDataSchema.safeParse({ referringDoctor: "Dr. Amir" }).data?.referringDoctor === "Amir");
check("medical report saves bare", medicalReportDataSchema.safeParse({ doctorName: "dr amir" }).data?.doctorName === "Amir");
for (const f of ["src/lib/pdf-templates/prescription.ts", "src/lib/pdf-templates/lab-request.ts", "src/lib/pdf-templates/medical-report.ts", "src/components/prescription/prescription-letterhead-preview.tsx", "src/components/lab/lab-letterhead-preview.tsx", "src/components/medical-report/medical-report-letterhead-preview.tsx"]) {
  check(`${f}: renders through withDoctorTitle`, /withDoctorTitle\(/.test(read(f)));
}

console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
process.exit(fail ? 1 : 0);
