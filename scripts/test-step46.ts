/**
 * Step 46: one page heading in the app bar, and docs/UI.md rule 19 (one shrinking column).
 *
 *   npx tsx scripts/test-step46.ts
 *
 * No server, no database. The 1280/1440/1920 screenshots are the other half of the check.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

const shell = read("src/components/layout/app-shell.tsx");
check("app bar: 10px vertical padding", /py-\[10px\]/.test(shell));
check("app bar: sticky with a bottom border", /<header className="sticky top-0[^"]*border-b/.test(shell));
check("app bar: hides its own title while a page bar is mounted", /bars === 0 \? <h1/.test(shell));
check("app bar: global search compact on such pages", /<GlobalSearch compact=\{bars > 0\} \/>/.test(shell));
const gs = read("src/components/search/global-search.tsx");
check("global search: Ctrl+F still opens it", /e\.ctrlKey\) && e\.key\.toLowerCase\(\) === "f"/.test(gs));

const pages: [string, string, boolean][] = [
  ["src/components/patients/patients-view.tsx", "Patients", true],
  ["src/components/records/records-view.tsx", "Medical records", true],
  ["src/app/(billing)/billing/page.tsx", "Billing", true],
  ["src/components/admin/users-roles-view.tsx", "Settings", true],
  ["src/components/pharmacy/pharmacy-view.tsx", "Pharmacy stock", false],
];
for (const [file, title, table] of pages) {
  const s = read(file);
  check(`${title}: heading in the app bar`, s.includes(`<PageHeader`) && s.includes(`title="${title}"`));
  check(`${title}: no page <h1> of its own`, !/<h1[\s>]/.test(s));
  if (table) {
    // Settings holds two tables (roles, accounts): one shrinking column each.
    const tables = (s.match(/<table/g) ?? []).length;
    check(`${title}: exactly one shrinking column per table`, (s.match(/<th className="col-name/g) ?? []).length === tables);
    check(`${title}: no table min-width / table-fixed`, !/<table className="[^"]*(min-w-|table-fixed)/.test(s));
  }
}
const patients = read("src/components/patients/patients-view.tsx");
check("Patients: status column fixed width", /<th className="col-status/.test(patients) && /<td className="col-status/.test(patients));
check("Patients: Open column fits", /<th className="col-fit pr-\[14px\]"><span className="sr-only">Open/.test(patients));
check("Patients: status chip never truncates", !/getStatusBadge[\s\S]{0,400}truncate/.test(patients));

const css = read("src/app/globals.css");
check("globals.css: col-fit", /:is\(th, td\)\.col-fit \{ width: 1%; white-space: nowrap; \}/.test(css));
check("globals.css: col-status 176px", /:is\(th, td\)\.col-status \{ width: 176px; max-width: 176px; \}/.test(css));
check("globals.css: col-name", /:is\(th, td\)\.col-name \{ max-width: 0; \}/.test(css));
check("docs/UI.md: rule 19", /19\. In a table, exactly one column may shrink/.test(read("docs/UI.md")));

console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
process.exit(fail ? 1 : 0);
