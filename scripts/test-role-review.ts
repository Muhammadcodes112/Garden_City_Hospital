/**
 * Step 37-fix: the "review this role" rules (src/lib/role-review.ts). Pure, no database.
 *   npx tsx scripts/test-role-review.ts
 */
import { roleReviewReasons, type RoleSignals } from "../src/lib/role-review";

const NOW = new Date("2026-12-26T12:00:00Z");
const OLD = new Date("2026-10-01T00:00:00Z");
const NEW = new Date("2026-12-20T00:00:00Z");
const base: RoleSignals = { role: "doctor", email: "dr.bello@example.com", name: "Bello", createdAt: OLD, forms: 12, shiftsOpened: 0, receiptsIssued: 0, pharmacyActions: 0, lastLoggedRole: null, lastLoggedAt: null };

let fail = 0;
function check(name: string, s: Partial<RoleSignals>, expect: RegExp[] | "none") {
  const got = roleReviewReasons({ ...base, ...s }, NOW);
  const ok = expect === "none" ? got.length === 0 : expect.every((re) => got.some((g) => re.test(g))) && got.length === expect.length;
  if (!ok) fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${name}${ok ? "" : ` -> ${JSON.stringify(got)}`}`);
}

check("a working doctor is not flagged", {}, "none");
check("a doctor with a pharmacy email and no forms", { email: "pharmacy11@example.com", forms: 0 }, [/says pharmacy/, /never created a clinical form/]);
check("a doctor with a pharmacy email who wrote a prescription is still flagged for the email", { email: "pharmacy11@example.com", forms: 1 }, [/says pharmacy/]);
check("a new doctor with no forms yet is given time", { forms: 0, createdAt: NEW }, "none");
check("a doctor who opened cash shifts", { shiftsOpened: 1, receiptsIssued: 3 }, [/cashier work/]);
check("a cashier who never opened a shift", { role: "cashier", email: "desk@example.com", forms: 0 }, [/never opened a shift/]);
check("a cashier with shifts is not flagged", { role: "cashier", email: "desk@example.com", forms: 0, shiftsOpened: 18 }, "none");
check("a pharmacist who never touched stock", { role: "pharmacist", email: "pharmacy@example.com", forms: 0 }, [/never dispensed/]);
check("a pharmacist who created clinical forms", { role: "pharmacist", email: "pharmacy@example.com", forms: 2, pharmacyActions: 5 }, [/2 clinical forms/]);
check("role came back without a logged change", { forms: 0, createdAt: NEW, lastLoggedRole: "cashier", lastLoggedAt: OLD }, [/no change on record/]);
check("a logged 'admin' (before Step 37) matches doctor", { lastLoggedRole: "admin", lastLoggedAt: OLD }, "none");
check("super admins and patients are never flagged", { role: "super_admin", email: "pharmacy@example.com", forms: 0 }, "none");
check("patients are never flagged", { role: "patient", email: "pharmacy@example.com", forms: 0 }, "none");

console.log(fail ? `\n${fail} failed.` : "\nAll passed.");
process.exit(fail ? 1 : 0);
