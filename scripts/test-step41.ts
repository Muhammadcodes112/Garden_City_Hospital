/**
 * Step 41: each role locked to its own tabs. Pure, no database, no server.
 *
 *   npx tsx --conditions=react-server scripts/test-step41.ts          pass/fail
 *   npx tsx --conditions=react-server scripts/test-step41.ts --table  also print role × route × status
 *
 * 1. Every page's guard, narrowed by the guards of the layouts above it, gives
 *    the roles that may open it. A tab page opens for exactly the roles whose
 *    tab list has it; every other role gets a 403. A detail page (a form, an
 *    account, a shift report) is never open to a role without its tab.
 * 2. The sidebar's per-role tab order (ROLE_TABS) is the same set the
 *    permission table gives each role.
 * 3. The cashier's patient JSON carries no clinical field; the pharmacy gets none.
 * 4. The ward schedule: frequencies to slots, due/overdue, the nurse's shift.
 *
 * This reads the authorisation each page declares. The same matrix over real
 * HTTP, signed in as each role, runs against a Neon branch (Step 41, section D).
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PERMISSIONS, ROLES, STAFF_ROLES, type Action, type Role } from "../src/lib/permissions";
import { NAV_ITEMS, ROLE_TABS, navHrefsFor } from "../src/components/layout/nav-items";
import { patientFieldsFor } from "../src/lib/patient-summary";
import { doseState, isFebrile, lagosMinutes, shiftStart, slotsForFrequency } from "../src/lib/ward-schedule";

const APP = join(__dirname, "..", "src", "app");
let fail = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else fail++;
  if (!ok) console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
}

// ---------------------------------------------------------------------------
// 1. Role × route, from the guards
// ---------------------------------------------------------------------------

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** The roles a file's first guard admits; null when it declares none. */
function rolesOf(file: string): readonly Role[] | null {
  if (!existsSync(file)) return null;
  const src = readFileSync(file, "utf8");
  // A page declared public (a redirect) is narrowed only by the layouts above it.
  if (/publicRoute\(/.test(src)) return ROLES;
  const can = src.match(/requireCan\("([^"]+)"\)/);
  if (can) return PERMISSIONS[can[1] as Action] as readonly Role[];
  const role = src.match(/requireRole\(([^)]*)\)/);
  if (role) {
    if (/\.\.\.STAFF_ROLES/.test(role[1]!)) return STAFF_ROLES;
    return [...role[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1] as Role);
  }
  return null;
}

type Route = { url: string; roles: readonly Role[] };
const routes: Route[] = [];
for (const file of walk(APP).filter((f) => f.endsWith(`${sep}page.tsx`))) {
  const segs = relative(APP, file).split(sep).slice(0, -1);
  if (segs[0] === "(public)" || segs.length === 0) continue; // sign-in, booking, share links, the root redirect
  if (segs.join("/") === "offline") continue; // Step 54: the service worker's "not saved on this PC" page, for anyone
  let roles: readonly Role[] = rolesOf(file) ?? [];
  for (let i = 1; i <= segs.length; i++) {
    const r = rolesOf(join(APP, ...segs.slice(0, i), "layout.tsx"));
    if (r) roles = roles.filter((x) => r.includes(x));
  }
  routes.push({ url: "/" + segs.filter((s) => !s.startsWith("(")).join("/"), roles });
}
routes.sort((a, b) => a.url.localeCompare(b.url));

// Step 57: the patient portal has Settings beside My appointments.
const TABS: Record<Role, readonly string[]> = { ...ROLE_TABS, super_admin: navHrefsFor("super_admin"), patient: ["/patient", "/patient/settings"] };
const TAB_PAGES = new Set(Object.values(TABS).flat());

/** A detail page belongs to the tab it is opened from (Step 59: or tabs: the lab opens /lab from Lab requests). */
const PARENT: Record<string, string | string[]> = {
  "/accounts/[id]": "/patients",
  "/cashier/reports": "/cashier",
  "/cashier/reports/[shiftId]": "/cashier",
  // Step 55: every role reaches /documents/[recordId] (Messages attachments, the pharmacy queue);
  // canViewForm() decides each document inside, which test-step37 checks row by row.
  "/documents/[recordId]": "/messages",
  "/lab": ["/records", "/lab-requests"],
  // Step 60: the lab's own request form opens from Lab requests.
  "/lab-requests/new": ["/lab-requests", "/doctors-workstation"], // Step 61: the doctor reaches it too
  "/lab/draft": "/doctors-workstation",
  "/prescription": "/records",
  "/prescription/[id]": "/records",
  "/prescription/new": "/doctors-workstation",
  "/prescription/draft": "/doctors-workstation", // Step 54: a new form that starts on the PC
  "/medical-report": "/records",
  "/medical-report/[id]": "/records",
  "/medical-report/new": "/doctors-workstation",
  "/medical-report/draft": "/doctors-workstation",
  "/messages/[userId]": "/messages",
  "/patient/appointments": "/patient",
  "/records/trash": "/settings",
  "/metrics": "/settings",
};

const opens = (r: Route, role: Role) => r.roles.includes(role);
for (const r of routes) {
  const parent = PARENT[r.url];
  check(`${r.url} is a tab or belongs to one`, TAB_PAGES.has(r.url) || Boolean(parent), "add it to a role's tabs or to PARENT");
  for (const role of ROLES) {
    if (TAB_PAGES.has(r.url)) {
      const expect = TABS[role].includes(r.url);
      check(`${role} ${expect ? "opens" : "is refused"} ${r.url}`, opens(r, role) === expect, `guard gives ${opens(r, role) ? 200 : 403}`);
    } else if (parent && ![parent].flat().some((p) => TABS[role].includes(p))) {
      check(`${role} is refused ${r.url} (no ${[parent].flat().join(" or ")} tab)`, !opens(r, role), "guard gives 200");
    }
  }
}
for (const role of ROLES) for (const href of TABS[role]) check(`${role}'s tab ${href} is a page`, routes.some((r) => r.url === href));

if (process.argv.includes("--table")) {
  const cols: [Role, string][] = [["reception", "reception"], ["doctor", "doctor"], ["nurse", "nurse"], ["cashier", "cashier"], ["pharmacist", "pharmacy"], ["laboratory", "lab"], ["patient", "patient"], ["super_admin", "super"]];
  const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - s.length));
  console.log(`\n| ${pad("route", 28)} | ${cols.map(([, l]) => pad(l, 9)).join(" | ")} |`);
  console.log(`|${"-".repeat(30)}|${cols.map(() => "-".repeat(11)).join("|")}|`);
  for (const r of routes) console.log(`| ${pad(r.url, 28)} | ${cols.map(([c]) => pad(opens(r, c) ? "200" : "403", 9)).join(" | ")} |`);
  console.log("");
}

// ---------------------------------------------------------------------------
// 2. The sidebar's tabs are the permission table's
// ---------------------------------------------------------------------------

for (const role of Object.keys(ROLE_TABS) as (keyof typeof ROLE_TABS)[]) {
  const permitted = NAV_ITEMS.filter((i) => i.roles.includes(role)).map((i) => i.href).sort();
  const ordered = [...ROLE_TABS[role]].sort();
  check(`${role}'s tab list matches the permission table`, JSON.stringify(permitted) === JSON.stringify(ordered), `table gives ${permitted.join(", ")}`);
}
check("a patient sees no staff link", navHrefsFor("patient").length === 0);

// The price list: reception and the cashier read it, only a super admin writes it.
const priceSrc = readFileSync(join(__dirname, "..", "src", "lib", "actions", "price-list.ts"), "utf8");
const writers = priceSrc
  .split("export async function ")
  .slice(1)
  .map((chunk) => [chunk, chunk.match(/^(\w+)/)![1]!, chunk.match(/requireCan\("([^"]+)"\)/)?.[1] ?? "none"] as const);
for (const [, fn, action] of writers) {
  if (fn === "getPriceList") continue;
  for (const role of ["reception", "cashier"] as const) check(`${role} is refused the price-list write ${fn}`, !(PERMISSIONS[action as Action] as readonly string[]).includes(role), action);
}
check("every price-list action was read", writers.length >= 5, String(writers.length));
check("only a super admin edits prices", JSON.stringify(PERMISSIONS["priceList.edit"]) === JSON.stringify(["super_admin"]));

// ---------------------------------------------------------------------------
// 3. Patient JSON per role
// ---------------------------------------------------------------------------

const CLINICAL = ["bloodGroup", "rhesus", "genotype", "allergies", "xRayNumber", "caseFileData"];
const cashierFields = patientFieldsFor("cashier");
check("the cashier gets no clinical field", CLINICAL.every((f) => !cashierFields.includes(f)), cashierFields.join(","));
check("the cashier gets identity and the account", cashierFields.includes("hospitalNumber") && cashierFields.includes("balanceKobo"));
check("the pharmacy gets no patient fields", patientFieldsFor("pharmacist").length === 0);
check("a nurse gets the clinical fields", CLINICAL.every((f) => patientFieldsFor("nurse").includes(f)));

// ---------------------------------------------------------------------------
// 4. The ward schedule
// ---------------------------------------------------------------------------

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
check("BD is morning and evening", same(slotsForFrequency("BD"), ["morning", "evening"]));
check("tds is three times", same(slotsForFrequency("tds x 5/7"), ["morning", "afternoon", "evening"]));
check("8 hourly is three times", same(slotsForFrequency("8 hourly"), ["morning", "afternoon", "evening"]));
check("QDS is all four", same(slotsForFrequency("QDS"), ["morning", "afternoon", "evening", "night"]));
check("nocte is night", same(slotsForFrequency("Nocte"), ["night"]));
check("OD is morning", same(slotsForFrequency("od"), ["morning"]));
check("PRN is never scheduled", same(slotsForFrequency("PRN"), []));
check("'take on empty stomach' is not read as nocte", !same(slotsForFrequency("take on empty stomach"), ["night"]));
check("an unreadable frequency gets every slot", slotsForFrequency("as directed").length === 4);

const lagos = (hhmm: string) => new Date(`2026-12-26T${hhmm}:00+01:00`);
check("Lagos minutes", lagosMinutes(lagos("08:30")) === 510);
check("morning dose at 07:30 is due", doseState("morning", undefined, lagosMinutes(lagos("07:30"))) === "due");
check("morning dose at 08:45 is still due", doseState("morning", undefined, lagosMinutes(lagos("08:45"))) === "due");
check("morning dose at 09:30 is overdue", doseState("morning", undefined, lagosMinutes(lagos("09:30"))) === "overdue");
check("evening dose at 09:30 is later", doseState("evening", undefined, lagosMinutes(lagos("09:30"))) === "later");
check("a recorded dose is given, not overdue", doseState("morning", { given: true }, lagosMinutes(lagos("15:00"))) === "given");
check("day shift starts 08:00", shiftStart(lagos("13:10")).getTime() === lagos("08:00").getTime());
check("night shift after 20:00", shiftStart(lagos("21:40")).getTime() === lagos("20:00").getTime());
check("night shift before 08:00 began the evening before", shiftStart(lagos("03:00")).getTime() === new Date("2026-12-25T20:00:00+01:00").getTime());
check("38.4 is febrile, 37.9 is not", isFebrile("38.4") && !isFebrile("37.9") && !isFebrile(null));

console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
process.exit(fail ? 1 : 0);
