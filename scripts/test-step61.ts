/**
 * Step 61 checks: four fixes (docs/UI.md rule 20, docs/LAB.md).
 *
 *   npx tsx --conditions=react-server scripts/test-step61.ts        static checks
 *   ... scripts/test-step61.ts --db                                  + database checks
 *
 * --db WRITES test rows (marked T61): only against a Neon branch, with
 * STEP61_TEST_DB_HOST set to that branch's host (it refuses anything else).
 *
 *   A  the lab's status tabs are on the panel, not in the app bar; 48px bar
 *   B  the accounts table: Account shrinks, everything else fits; the row
 *      actions are one ⋮ menu (Change role, Restore, Delete, View activity);
 *      a Deleted filter; the role line truncates with a tooltip; rule 20
 *   C  one lab request form: a doctor's request and the lab's have the same
 *      tests and total; a doctor's is theirs (not "raised by laboratory"),
 *      cash → the cashier, an account → charged and straight to Waiting;
 *      a doctor can't register a walk-in; the lab's Drafts are its own
 *   D  the doctor's dashboard opens with Prescription (R), Lab request (L),
 *      Medical report (M); "Results to review" replaces "Drafts to finish"
 */
import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PERMISSIONS } from "../src/lib/permissions";
import { stripDoctorTitle } from "../src/lib/doctor-title";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}
const read = (p: string) => readFileSync(p, "utf8");

function staticChecks() {
  // A
  const lr = read("src/app/(staff)/lab-requests/page.tsx");
  check("A: the status tabs are not passed to the app bar", !/HEADER_TAB/.test(lr) && /aria-label="Status"/.test(lr));
  check("A: the strip scrolls sideways with no scrollbar, counts inside, 12px", /overflow-x-auto[^"]*scrollbar-none/.test(lr) && /text-\[12px\]/.test(lr) && /counts\[t\]/.test(lr));
  check("A: New request sits beside the title", /nav=\{[\s\S]*?New request[\s\S]*?\}\s*\/>/.test(lr));
  check("A: the app bar is 48px", read("src/components/layout/app-shell.tsx").includes("min-h-12 items-center justify-between"));

  // B
  const ur = read("src/components/admin/users-roles-view.tsx");
  const accounts = ur.slice(ur.indexOf(">Account</th>") - 200, ur.indexOf("<AccessCodeCard />"));
  check("B: no inline Restore or Change role button on a row", !/<Button[^>]*onClick=\{\(\) => (handleRestore|openRoleDialog)/.test(accounts));
  check("B: the ⋮ menu holds Change role, Restore, Delete and View activity", ["Change role", "Restore", "Delete…", "View activity"].every((l) => ur.slice(ur.indexOf("function RowMenu")).includes(l)));
  check("B: columns Account · Role · Status · Last seen · ⋮ (Joined and Forms gone)", !accounts.includes(">Joined<") && !accounts.includes(">Forms<") && accounts.includes(">Last seen<"));
  check("B: only Account shrinks; in a narrow panel Last seen drops first", (accounts.match(/col-name/g) ?? []).length === 2 && (accounts.match(/@max-\[519px\]:hidden/g) ?? []).length === 2);
  check("B: a deleted account stays in place at 55% with a red Deleted chip", ur.includes('"opacity-55"') && ur.includes("bg-[#B12121]/10") && ur.includes('roleFilter === "deleted"'));
  check("B: the role line truncates and has the whole line as a tooltip", /<span className="block truncate" title=\{line\}>\{line\}<\/span>/.test(ur));
  check("B: View activity opens the log for that account", ur.includes("/settings?tab=activity&actor=") && read("src/app/(staff)/settings/page.tsx").includes("getActivityEvents(actor ? { actorId: actor } : {}"));
  check("B: docs/UI.md has rule 20", /20\. No table scrolls horizontally, ever\./.test(read("docs/UI.md")));

  // C
  check("C: doctors, the lab and the super admin may order lab tests", JSON.stringify(PERMISSIONS["lab.order"]) === JSON.stringify(["super_admin", "doctor", "laboratory"]));
  const page = read("src/app/(staff)/lab-requests/new/page.tsx");
  check("C: the form page is the one for both callers", page.includes('requireCan("lab.order")') && page.includes("caller={caller}"));
  const lab = read("src/app/(staff)/lab/page.tsx");
  check("C: the doctor's old way in leads to the one form", lab.includes("redirect(`/lab-requests/new${p}`)") && lab.includes('href="/lab-requests/new"') && !lab.includes("createLabDraftRecord"));
  check("C: a new lab form started on a PC goes to the one form", read("src/components/offline/local-form.tsx").includes('router.replace("/lab-requests/new")'));
  const form = read("src/components/lab/lab-request-form.tsx");
  check("C: the submit says Send to cashier (cash) or Order tests (account)", form.includes('route === "account" ? "Order tests" : "Send to cashier"'));
  check("C: one total: the form adds the catalogue prices, the server freezes them", /selected\.reduce\(\(s, t\) => s \+ t\.priceKobo, 0\)/.test(form) && /tests\.reduce\(\(s, t\) => s \+ t\.priceKobo, 0\)/.test(read("src/lib/lab/requests.ts")));
  check("C: the old doctor form is not offered for new requests", !existsSync("src/app/(staff)/lab/new") && !read("src/lib/actions/lab-form.ts").includes("createLabDraftRecord"));

  // D
  const qa = read("src/components/dashboard/doctor-quick-actions.tsx");
  check("D: three cards: Prescription R, Lab request L, Medical report M", /key: "r", title: "Prescription"/.test(qa) && /key: "l", title: "Lab request"/.test(qa) && /key: "m", title: "Medical report"/.test(qa));
  check("D: 34px tinted icon, green hover, one column under 900px", qa.includes("h-[34px] w-[34px]") && qa.includes("hover:border-[#086639]") && qa.includes("grid-cols-1 gap-3 min-[900px]:grid-cols-3"));
  check("D: the shortcuts ignore typing and modifiers", qa.includes("typing(e.target)") && qa.includes("e.ctrlKey || e.metaKey || e.altKey"));
  const rd = read("src/components/dashboard/role-dashboard.tsx");
  check("D: the cards come before the figures; Results to review replaces Drafts to finish", rd.indexOf("<DoctorQuickActions />") < rd.indexOf('label: "Results to review"') && !rd.includes("Drafts to finish"));
  check("D: a blank form starts with the patient search focused", read("src/components/lab/patient-picker.tsx").includes("autoFocus={!disabled && !patient.surname") && form.includes('id="lab-patient" autoFocus'));
}

async function dbChecks() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!process.env.STEP61_TEST_DB_HOST || process.env.STEP61_TEST_DB_HOST !== new URL(url).host) throw new Error("Refusing: --db writes rows. Set STEP61_TEST_DB_HOST to the Neon branch's host.");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const requests = await import("../src/lib/lab/requests");
  const work = await import("../src/lib/lab/work");
  const accounts = await import("../src/lib/accounts");

  const mk = async <R extends "laboratory" | "doctor">(role: R) => {
    const id = `t61-${role}-${randomUUID().slice(0, 8)}`;
    await db.insert(S.user).values({ id, name: `T61 ${role}`, email: `${id}@test-step61.invalid`, role });
    return { id, name: `T61 ${role}`, role };
  };
  const doctor = await mk("doctor");
  const labUser = await mk("laboratory");
  const tests = await db.select({ id: S.labTests.id, name: S.labTests.name }).from(S.labTests);
  const id = (n: string) => tests.find((t) => t.name === n)!.id;
  const three = [id("Full blood count"), id("Malaria parasite"), id("Genotype")];

  const reg = (arrangement: "cash" | "billing", surname: string) =>
    db.transaction((tx) => accounts.registerPatient(tx, doctor, { surname, firstNames: "Test", age: "40", sex: "Female" }, { mode: "new", account: { type: "individual", hospitalNo: `T61-${randomUUID().slice(0, 8)}`, arrangement } }));
  const cashP = await reg("cash", "T61CASH");
  const billP = await reg("billing", "T61BILL");
  if (!cashP.ok || !billP.ok) throw new Error("registering the test patients failed");

  const byDoc = await requests.saveLabRequest(doctor, { patientId: cashP.value.patientId, indication: "T61 fever", collectionTime: "", testIds: three, send: true, by: "doctor" });
  const byLab = await requests.saveLabRequest(labUser, { patientId: cashP.value.patientId, indication: "T61 fever", collectionTime: "", testIds: three, send: true, by: "laboratory" });
  check("C: a doctor's request and the lab's, same tests: the same total (₦10,000.00)", byDoc.ok && byLab.ok && byDoc.value.totalKobo === byLab.value.totalKobo && byDoc.value.totalKobo === 1_000_000, JSON.stringify([byDoc.ok && byDoc.value.totalKobo, byLab.ok && byLab.value.totalKobo]));
  if (!byDoc.ok || !byLab.ok) return;
  const [wd] = await db.select().from(S.labWork).where(eq(S.labWork.formRecordId, byDoc.value.id));
  const [wl] = await db.select().from(S.labWork).where(eq(S.labWork.formRecordId, byLab.value.id));
  check("C: a doctor's request is marked as theirs; the lab's as the laboratory's", wd?.raisedByLab === false && wd.raisedBy === doctor.id && wl?.raisedByLab === true);
  check("C: a doctor's cash request goes to the cashier", byDoc.value.route === "cashier" && wd?.billingStatus === "awaiting_payment" && (await requests.awaitingLabPayment(db)).some((r) => r.id === byDoc.value.id));
  const [rec] = await db.select({ data: S.formRecords.data, createdBy: S.formRecords.createdBy }).from(S.formRecords).where(eq(S.formRecords.id, byDoc.value.id));
  check("C: the printout names the doctor as referring doctor", (rec?.data as { referringDoctor?: string }).referringDoctor === stripDoctorTitle(doctor.name) && rec?.createdBy === doctor.id);
  const row = (await work.labQueue("awaiting_payment")).find((r) => r.id === byDoc.value.id);
  check("C: the lab's queue says who requested it (the doctor, not Laboratory)", Boolean(row) && row!.requestedBy !== "Laboratory", row?.requestedBy ?? "not queued");
  const told = await db.select({ kind: S.notifications.kind }).from(S.notifications).where(eq(S.notifications.relatedId, byDoc.value.id));
  check("C: the lab was told of the doctor's request", told.some((t) => t.kind === "lab_request_waiting"));

  const ordered = await requests.saveLabRequest(doctor, { patientId: billP.value.patientId, indication: "", collectionTime: "", testIds: three, send: true, by: "doctor" });
  check("C: a doctor's account request: Order tests → charged, straight to Waiting", ordered.ok && ordered.value.route === "account" && (await work.labQueue("waiting")).some((r) => r.id === ordered.value.id));
  if (ordered.ok) {
    const charges = await db.select().from(S.accountEntries).where(eq(S.accountEntries.formRecordId, ordered.value.id));
    check("C: ... one lab charge per test, ₦10,000.00 in all", charges.length === 3 && charges.reduce((s, e) => s + e.amountKobo, 0) === 1_000_000);
  }

  const walk = await requests.saveLabRequest(doctor, { walkIn: { surname: "X", firstNames: "Y", age: "3", sex: "Male" }, indication: "", collectionTime: "", testIds: three, send: true, by: "doctor" });
  check("C: a doctor can't register a walk-in", !walk.ok);

  const docDraft = await requests.saveLabRequest(doctor, { patientId: cashP.value.patientId, indication: "T61 draft", collectionTime: "", testIds: [three[0]!], send: false, by: "doctor" });
  check("C: a doctor's draft is not in the lab's Drafts", docDraft.ok && !(await work.labQueue("drafts")).some((r) => r.id === docDraft.value.id));
  if (docDraft.ok) {
    const d = await requests.labDraft(docDraft.value.id);
    check("C: a doctor finishes their own draft; the lab and another doctor can't", Boolean(d) && requests.mayFinishDraft("doctor", doctor.id, d!) && !requests.mayFinishDraft("laboratory", labUser.id, d!) && !requests.mayFinishDraft("doctor", "someone-else", d!));
  }
}

async function main() {
  staticChecks();
  if (process.argv.includes("--db")) await dbChecks();
  else console.log("  (database checks skipped: run with --db against the Neon branch)");
  console.log(`\nStep 61: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
