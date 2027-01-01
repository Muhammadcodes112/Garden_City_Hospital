/**
 * Step 42: reception reads payments and never moves money; the cashier has no
 * Admissions. Pure, no database, no server.
 *
 *   npx tsx --conditions=react-server scripts/test-step42.ts
 *
 * Every exported server action and route handler in the money files is read
 * for the guard it runs first (requireCan, or the file's billingActor()/actor()
 * helper). Any that reception passes must be a read, listed in READS below; a
 * new write reception could reach fails here until someone decides.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PERMISSIONS, allows, type Action } from "../src/lib/permissions";
import { NAV_ITEMS, navHrefsFor } from "../src/components/layout/nav-items";

const ROOT = join(__dirname, "..");
let fail = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else fail++;
  if (!ok) console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
}

// ---------------------------------------------------------------------------
// Reception and money
// ---------------------------------------------------------------------------

check("reception reads payment history", allows("reception", "billing.history"));
for (const a of ["billing.ledger", "cashier.desk", "admissions.billing", "priceList.edit", "finance"] as Action[]) check(`reception may not ${a}`, !allows("reception", a));

/** What reception may call in the money files: each one only reads (or, for the arrangement, changes no money). */
const READS = new Set([
  "accounts.ts:getAccountPageData",
  "accounts.ts:getPatientAccountLink",
  "accounts.ts:findAccountForRegistration",
  "accounts.ts:getRegistrationFolders",
  "accounts.ts:getPatientPayments",
  "accounts.ts:changeArrangement", // who pays (cash, billing, NHIS...), not money; reception had it since Step 31
  "admissions.ts:getAdmissionsPageData",
  "price-list.ts:getPriceList",
  "api/accounts/[id]/receipts/[receiptId]:GET",
  "api/accounts/[id]/statement:GET",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Each exported function's name and the permission its first guard asks for. */
function guards(file: string): { name: string; action: string }[] {
  const src = readFileSync(file, "utf8");
  return src
    .split(/export async function /)
    .slice(1)
    .map((chunk) => {
      const name = chunk.match(/^(\w+)/)![1]!;
      const body = chunk.slice(0, 1500);
      const can = body.match(/requireCan\("([^"]+)"\)/);
      const helper = body.match(/(?:billingActor|actor)\(("([^"]+)")?\)/);
      const role = body.match(/requireRole\(/);
      const action = can && (!helper || body.indexOf(can[0]) < body.indexOf(helper[0])) ? can[1]! : helper ? (helper[2] ?? "billing.ledger") : role ? "requireRole" : "none";
      return { name, action };
    });
}

const files = [
  ...["accounts.ts", "cashier.ts", "admissions.ts", "cash-metrics.ts", "billing-metrics.ts", "finance.ts", "price-list.ts"].map((f) => join(ROOT, "src", "lib", "actions", f)),
  ...["accounts", "cashier", "discharge-bills", "billing", "finance"].flatMap((d) => {
    try {
      return walk(join(ROOT, "src", "app", "api", d)).filter((f) => f.endsWith("route.ts"));
    } catch {
      return [];
    }
  }),
];
let seen = 0;
for (const file of files) {
  const label = file.includes(`${sep}api${sep}`)
    ? relative(join(ROOT, "src", "app"), file).split(sep).slice(0, -1).join("/")
    : relative(join(ROOT, "src", "lib", "actions"), file);
  for (const g of guards(file)) {
    seen++;
    const key = `${label}:${g.name}`;
    const receptionPasses = g.action in PERMISSIONS ? allows("reception", g.action as Action) : false;
    if (g.action === "none" || g.action === "requireRole") {
      check(`${key} declares a permission`, g.name.startsWith("_"), g.action);
      continue;
    }
    if (receptionPasses) check(`reception may call ${key} only because it reads`, READS.has(key), `guard ${g.action}: add it to READS if it only reads, or narrow the guard`);
  }
}
check("the money files were read", seen > 40, String(seen));

// The account page's write controls follow canWrite, which is billing.ledger.
const accountsSrc = readFileSync(join(ROOT, "src", "lib", "actions", "accounts.ts"), "utf8");
check("account page canWrite is billing.ledger", /canWrite: allows\(role, "billing\.ledger"\)/.test(accountsSrc));
const viewSrc = readFileSync(join(ROOT, "src", "components", "accounts", "account-view.tsx"), "utf8");
check("Post a charge sits behind canWrite", /\{canWrite \? \(\s*<Button[\s\S]{0,160}kind: "post"/.test(viewSrc));
check("Void sits behind canWrite", /const canVoid = \(r: LedgerRow\) =>\s*canWrite &&/.test(viewSrc));

// ---------------------------------------------------------------------------
// The cashier has no Admissions
// ---------------------------------------------------------------------------

check("the cashier may not view admissions", !allows("cashier", "admissions.view"));
check("the cashier has no Admissions tab", !navHrefsFor("cashier").includes("/admissions"));
check("the Admissions tab is guarded by admissions.view", NAV_ITEMS.find((i) => i.href === "/admissions")?.roles === PERMISSIONS["admissions.view"]);
const admissionsPage = readFileSync(join(ROOT, "src", "app", "(billing)", "admissions", "page.tsx"), "utf8");
check("/admissions starts with requireCan(admissions.view)", /await requireCan\("admissions\.view"\)/.test(admissionsPage));
const cashierLayout = readFileSync(join(ROOT, "src", "app", "(cashier)", "layout.tsx"), "utf8");
check("the Cashier desk header has no Admissions link", !/href="\/admissions"/.test(cashierLayout));
// Step 58b: Messages moved from the bar into the ☰ drawer the header opens.
check("the Cashier desk header links Messages", /<CashierDrawer \/>/.test(cashierLayout) && /"\/messages"/.test(readFileSync("src/components/cashier/cashier-drawer.tsx", "utf8")));

console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
process.exit(fail ? 1 : 0);
