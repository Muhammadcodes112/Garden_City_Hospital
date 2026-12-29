/**
 * Step 49: the guards that keep test-data mess out of real records.
 *
 *   npx tsx --conditions=react-server scripts/test-step49.ts
 *       names, duplicate matching, the price rule, and the wiring. No database.
 *   STEP49_DB=1, run through the Neon-branch wrapper:
 *       also registers patients and drafts on the branch, runs the draft expiry
 *       and the duplicate search for real, and deletes what it made. Refuses
 *       to run against the DATABASE_URL in .env (live).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { personName } from "../src/lib/person-name";
import { withDoctorTitle } from "../src/lib/doctor-title";
import { describeReasons, isStrongMatch, matchReasons } from "../src/lib/duplicate-match";
import { needsPrice, takesTypedAmount } from "../src/lib/service-pricing";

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

// --- E. One name format -----------------------------------------------------
for (const [input, want] of [
  ["FATIMA", "Fatima"],
  ["fatima  yusuf ", "Fatima Yusuf"],
  ["Mrs. Aisha Bello", "Aisha Bello"],
  ["ALHAJI MUSA", "Musa"],
  ["Dr Amir", "Amir"],
  ["", ""],
] as const) check(`personName ${JSON.stringify(input)}`, personName(input) === want, personName(input));
// "Every name renders in one format": the three spellings from the forms screen.
const rendered = new Set(["Dr Amir", "Dr. Amir", "DR AMIR"].map((s) => withDoctorTitle(personName(s))));
check("Dr Amir / Dr. Amir / DR AMIR render as one", rendered.size === 1 && rendered.has("Dr. Amir"), [...rendered].join(" | "));

// --- A. Duplicates (pure) ---------------------------------------------------
const onFile = { firstNames: "FATIMA", surname: "YUSUF", phone: "08031110000", dob: null, accountId: "acc-1" };
const second = { firstNames: "Fatima", surname: "Yusuf", phone: "+2348031110000", dob: null, accountId: null };
const r = matchReasons(second, onFile);
check("second Fatima Yusuf with the same phone is a match", r !== null && r.name === "same" && r.phone);
check("...and a strong one", r !== null && isStrongMatch(r));
check("...described for reception", r !== null && describeReasons(r) === "Same name · same phone", r ? describeReasons(r) : "null");
check("swapped names still match", matchReasons({ firstNames: "Yusuf", surname: "Fatima" }, onFile)?.name === "same");
check("one slip forgiven with a corroborator", matchReasons({ firstNames: "Fatimah", surname: "Yusuf", phone: "08031110000" }, onFile)?.name === "similar");
check("a similar name alone is not a match", matchReasons({ firstNames: "Fatimah", surname: "Yusuf" }, onFile) === null);
check("a different person is not a match", matchReasons({ firstNames: "Aisha", surname: "Bello", phone: "08031110000" }, onFile) === null);

// --- C. Prices --------------------------------------------------------------
check("₦0 fixed-price service needs a price", needsPrice({ priceKobo: 0, allowCustomAmount: false }, "Consultation"));
check("₦0 typed-amount service ('Others') does not", !needsPrice({ priceKobo: 0, allowCustomAmount: true }, "Others"));
check("₦0 folder needs a price even when typing was allowed", needsPrice({ priceKobo: 0, allowCustomAmount: true }, "Registration (folders)"));
check("a folder never takes a typed amount", !takesTypedAmount({ priceKobo: 500000, allowCustomAmount: true }, "Registration (folders)"));
check("priced folder is fine", !needsPrice({ priceKobo: 500000, allowCustomAmount: false }, "Registration (folders)"));

// --- Wiring -----------------------------------------------------------------
const reg = read("src/lib/patient-registration.ts") + read("src/app/api/patients/route.ts"); // Step 54 moved registration into the lib
check("register: duplicate check answers 409 with matches", reg.includes("findDuplicateCandidates") && /status: 409/.test(reg));
check("register: confirmed duplicate is logged", reg.includes("patient.duplicate_confirmed"));
check("register: cover is required (no scheme fallback)", reg.includes("Choose how the patient pays") && !reg.includes("arrangementForScheme"));
check("register: folder type is required", reg.includes("Choose the folder type"));
check("register: date of birth or age is required", reg.includes("Enter the date of birth, or the age"));
check("register: unpriced folder refused", /needsPrice\(/.test(reg));
check("register: names cleaned", reg.includes("personName(") && reg.includes("stripDoctorTitle("));
check("patient list: drafts only under Drafts", reg.includes('statusFilter === "drafts"') && reg.includes("not(isDraft)"));
check("patient edit: names cleaned", read("src/app/api/patients/[id]/route.ts").includes("personName(rest.surname)"));
check("staff names cleaned on every save", read("src/lib/auth.ts").includes("databaseHooks") && read("src/lib/auth.ts").includes("personName(user.name)"));
check("scheme form has no default", read("src/components/patients/scheme-fields.tsx").includes('arrangement: "", schemeNumber'));
const modal = read("src/components/patients/register-patient-modal.tsx");
check("modal: no 'Not recorded' folder", !modal.includes("Not recorded"));
check("modal: asks 'Is this the same person?'", modal.includes("Is this the same person?") && modal.includes('register("different")') && modal.includes("joinMatchAccount"));
check("modal: date of birth field", modal.includes('id="reg-dob"'));
const cashier = read("src/lib/cashier-service.ts");
check("desk server: unpriced service refused", /needsPrice\(svc, svc\.category\)\) return bad/.test(cashier));
check("desk server: no typed amount for a ₦0 fixed service", !cashier.includes("svc.priceKobo <= 0 ||"));
check("desk: unpriced tile disabled", (read("src/components/cashier/cashier-desk.tsx").match(/disabled=\{t\.needsPrice && Boolean\(t\.service\)\}/g) ?? []).length === 2);
check("registration lists only priced folders", read("src/lib/actions/accounts.ts").includes("!needsPrice(f, f.category)"));
check("price list says 'Price not set'", read("src/components/admin/price-list-view.tsx").includes("Price not set"));
check("dashboard counts with the same rule", read("src/lib/role-dashboards.ts").includes("needsPrice(r, r.category)"));
check("drafts expire daily", read("vercel.json").includes("/api/cron/expire-drafts") && read("src/app/api/cron/expire-drafts/route.ts").includes("cronRoute("));
check("Settings has a Duplicates tab", read("src/app/(staff)/(super)/settings/page.tsx").includes('id: "duplicates"'));

// --- Database (Neon branch only) -------------------------------------------
async function onBranch() {
  const liveLine = read(".env").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
  const liveHost = liveLine ? new URL(liveLine.slice(13).trim().replace(/^["']|["']$/g, "")).hostname.replace("-pooler", "") : "";
  const host = new URL(process.env.DATABASE_URL!).hostname.replace("-pooler", "");
  if (!liveHost || host === liveHost) {
    console.log("  REFUSING the database checks: DATABASE_URL is live. Run through the branch wrapper.");
    fail++;
    return;
  }
  const { eq, inArray, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { patients, user } = await import("../src/db/schema");
  const { registerPatient } = await import("../src/lib/accounts");
  const { deletePatientsCascade } = await import("../src/lib/patient-deletion");
  const { expireDrafts } = await import("../src/lib/draft-patients");
  const { findDuplicateCandidates } = await import("../src/lib/duplicate-patients");

  const [admin] = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.role, "super_admin")).limit(1);
  const actor = { id: admin!.id, name: admin!.name, role: "super_admin" as const };
  const tag = crypto.randomUUID().slice(0, 6).toUpperCase();
  const made: string[] = [];
  const blank = { age: "", sex: "", phone: "", address: "" };
  async function make(hospitalNo: string, firstNames: string, surname: string, extra: Partial<typeof blank> = {}) {
    const res = await db.transaction((tx) => registerPatient(tx, actor, { ...blank, ...extra, firstNames, surname }, { mode: "new", account: { type: "individual", hospitalNo } }));
    if (!res.ok) throw new Error(res.error);
    made.push(res.value.patientId);
    return res.value.patientId;
  }
  try {
    const old = await make(`DRAFT-T49O${tag}`, "", "");
    const fresh = await make(`DRAFT-T49F${tag}`, "", "");
    const named = await make(`DRAFT-T49N${tag}`, "Test", "Named");
    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    await db.update(patients).set({ createdAt: twoDaysAgo }).where(inArray(patients.id, [old, named]));
    const { deleted } = await expireDrafts();
    const left = new Set((await db.select({ id: patients.id }).from(patients).where(inArray(patients.id, [old, fresh, named]))).map((p) => p.id));
    check("nameless draft older than 24 hours is gone", !left.has(old) && deleted.includes(`DRAFT-T49O${tag}`));
    check("nameless draft under 24 hours is kept", left.has(fresh));
    check("an old draft that has a name is kept", left.has(named));

    await make(`T49-${tag}`, "Fatima", "Yusuf", { phone: "08039990049" });
    const found = await findDuplicateCandidates({ firstNames: "FATIMA", surname: "yusuf", phone: "+2348039990049" });
    const hit = found.find((f) => f.hospitalNumber === `T49-${tag}`);
    check("second Fatima Yusuf with the same phone is found on file", Boolean(hit?.strong), JSON.stringify(found.map((f) => f.hospitalNumber)));
  } finally {
    const still = (await db.select({ id: patients.id }).from(patients).where(inArray(patients.id, made))).map((p) => p.id);
    if (still.length) await db.transaction((tx) => deletePatientsCascade(tx, still));
    await db.execute(sql`delete from accounts where hospital_no like ${`%T49%${tag}`}`);
  }
}

async function main() {
  if (process.env.STEP49_DB === "1") await onBranch();
  else console.log("  (database checks skipped: set STEP49_DB=1 and run through the Neon-branch wrapper)");
  console.log(`\nStep 49: ${passed} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
