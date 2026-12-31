/**
 * Step 59: the laboratory role.
 *
 *   npx tsx --conditions=react-server scripts/test-step59.ts
 *       permissions, the serialiser, the sidebar, the wiring. No database.
 *
 *   STEP59_TEST_DB_HOST=<branch host> BASE_URL=http://localhost:3059 \
 *     node <branch-env wrapper> npx tsx --conditions=react-server scripts/test-step59.ts --http
 *       also, against a dev server on the SAME Neon branch, with real session
 *       cookies for one fresh test user per staff role:
 *         - role x route x status for every staff page (expected answer read
 *           from each page's and layout's own guard) and the main APIs;
 *         - the lab's patient JSON has no prescription, report, vitals,
 *           medication or money field, and does have age, sex and lab history;
 *         - claim, results, a correction (append-only), the doctor told;
 *         - a request the lab raised is marked so, on the record and
 *           the printout;
 *         - who may open a lab request: super admin, doctor, nurse, lab only.
 *       It writes test users and records, so it refuses unless
 *       STEP59_TEST_DB_HOST is the host in DATABASE_URL (a throwaway branch).
 */
import "dotenv/config"; // the auth secret: the dev server reads .env too (DATABASE_URL already set by the branch wrapper is kept)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { randomBytes } from "node:crypto";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

async function staticChecks() {
  const { PERMISSIONS, STAFF_ROLES, ROLE_LABELS, DOCUMENT_VIEWERS, canViewForm, allows } = await import("../src/lib/permissions");
  const { ROLE_TABS, navHrefsFor } = await import("../src/components/layout/nav-items");
  const same = (a: readonly string[], b: readonly string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

  check("seven staff roles, laboratory among them", same(STAFF_ROLES, ["super_admin", "doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"]));
  check("the lab is labelled 'Laboratory'", ROLE_LABELS.laboratory === "Laboratory");
  // Step 60 adds Tests & prices.
  check("lab tabs: Dashboard, Lab requests, Tests & prices, Patients, Messages, Settings, nothing else", same(navHrefsFor("laboratory"), ["/dashboard", "/lab-requests", "/lab-tests", "/patients", "/messages", "/settings"]) && same(ROLE_TABS.laboratory, navHrefsFor("laboratory")), navHrefsFor("laboratory").join(", "));
  const labActions = (Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]).filter((a) => allows("laboratory", a));
  check("the lab's permissions are exactly its own", same(labActions, ["dashboard", "messages", "documents.open", "patients.search", "lab.requests", "lab.work", "lab.paymentStatus", "lab.catalogue", "lab.order", "settings.own"]), labActions.join(", ")); // Step 61 adds lab.order (the one request form)
  check("lab requests open for super admin, doctor, nurse and the lab, nobody else", same(PERMISSIONS["lab.requests"], ["super_admin", "doctor", "nurse", "laboratory"]) && same(DOCUMENT_VIEWERS.lab, ["super_admin", "doctor", "nurse", "laboratory"]));
  check("the lab opens no prescription or medical report", !canViewForm({ role: "laboratory" }, { kind: "prescription", status: "completed" }).ok && !canViewForm({ role: "laboratory" }, { kind: "medical_report", status: "completed" }).ok);
  check("the lab opens a completed lab request, not a doctor's draft", canViewForm({ role: "laboratory" }, { kind: "lab", status: "completed" }).ok && !canViewForm({ role: "laboratory" }, { kind: "lab", status: "draft" }).ok);
  check("no money, billing or cashier permission for the lab", !["billing.history", "billing.balance", "billing.cover", "billing.ledger", "cashier.desk", "billing.accounts", "finance", "priceList.view"].some((a) => allows("laboratory", a as keyof typeof PERMISSIONS)));
  check("no clinical read or write for the lab (it sees lab requests only)", !allows("laboratory", "clinical.read") && !allows("laboratory", "clinical.write"));

  // The serialiser: an allow-list. Age and sex in; clinical and money out.
  const ps = read("src/lib/patient-summary.ts");
  check("the serialiser gives lab history only to those who may open lab requests", ps.includes('...(allows(role, "lab.requests") ? { labHistory: detail.labHistory ?? [] } : {})'));

  const { ageOf, ageSex } = await import("../src/lib/lab/labels");
  check("age from the record, else from the date of birth", ageOf("34", "") === "34" && ageOf("", "2000-06-15", new Date("2026-06-14")) === "25" && ageOf("", "2000-06-15", new Date("2026-06-15")) === "26");
  check("age/sex as the lab reads it", ageSex({ age: "34", sex: "Female" }) === "34y · F" && ageSex({ age: "", sex: "" }) === "— · —");

  // Wiring.
  const page = read("src/app/(staff)/lab-requests/page.tsx");
  // Step 60 adds Drafts and Awaiting payment before them.
  check("Lab requests: Drafts, Awaiting payment, Waiting, In progress, Completed", page.includes('await requireCan("lab.work")') && read("src/lib/lab/labels.ts").includes('["drafts", "awaiting_payment", "waiting", "in_progress", "completed"]'));
  check("the queue never refuses an unpaid test (no payment check before claim or results)", !/payment/i.test(read("src/lib/lab/work.ts").split("export async function claimLabRequest")[1]!.split("export async function labResultsFor")[0]!));
  check("results are append-only in the database", read("scripts/migrate-step59.ts").includes("BEFORE UPDATE OR DELETE ON lab_results"));
  check("the lab request page guards by lab.requests and refuses drafts to the lab", read("src/app/(staff)/lab/page.tsx").includes('requireCan("lab.requests")') && read("src/app/(staff)/lab/page.tsx").includes('canViewForm(session, { kind: "lab", status: record.status })'));
  check("the printout says the lab raised it", read("src/lib/pdf-templates/lab-request.ts").includes("RAISED_BY_LAB.toUpperCase()"));
  check("the requesting doctor is told when results are in", read("src/lib/lab/work.ts").includes('kind: "lab_result"'));
  check("the lab is told of a new request", read("src/lib/forms/form-sync.ts").includes('kind: "lab_request_waiting"'));
  check("the dashboard (Step 60): Awaiting payment, Waiting to run (amber over 2 h), In progress, Completed today", ["\"Awaiting payment\"", "\"Waiting to run\"", "\"In progress\"", "\"Completed today\""].every((l) => read("src/components/dashboard/role-dashboard.tsx").includes(`label: ${l}`)));
  check("no naira on anything the lab's pages draw", !/formatMoney|₦|Kobo/.test(read("src/app/(staff)/lab-requests/page.tsx") + read("src/components/lab/lab-results-panel.tsx") + read("src/components/lab/lab-bits.tsx") + read("src/components/lab/patient-lab-history.tsx")));
  check("nobody is given the role by the migration", !/UPDATE\s+"?user"?\s+SET\s+role/i.test(read("scripts/migrate-step59.ts")));
}

// ---------------------------------------------------------------------------
// --http: against a dev server on the branch
// ---------------------------------------------------------------------------

type Who = { role: string; userId: string; cookie: string };

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Who a guard lets in: requireCan("x") -> PERMISSIONS.x; requireRole(...) -> the roles named. */
function rolesOfGuard(src: string, PERMISSIONS: Record<string, readonly string[]>, STAFF: readonly string[], ALL: readonly string[]): string[] | null {
  const m = /await\s+(requireCan|requireRole)\(([^)]*)\)/.exec(src);
  if (!m) return null;
  if (m[1] === "requireCan") return [...(PERMISSIONS[m[2]!.replace(/["'\s]/g, "")] ?? [])];
  const roles = new Set<string>();
  for (const tok of m[2]!.split(",").map((t) => t.trim())) {
    if (tok === "...STAFF_ROLES") STAFF.forEach((r) => roles.add(r));
    else if (tok === "...ROLES") ALL.forEach((r) => roles.add(r));
    else if (/^["'][a-z_]+["']$/.test(tok)) roles.add(tok.slice(1, -1));
    else return null;
  }
  return [...roles];
}

async function httpChecks() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const host = new URL(url).host;
  if (!process.env.STEP59_TEST_DB_HOST || process.env.STEP59_TEST_DB_HOST !== host) {
    throw new Error("Refusing --http: it writes test users and records. Set STEP59_TEST_DB_HOST to the DATABASE_URL host only if that is a throwaway branch.");
  }
  const BASE = process.env.BASE_URL ?? "http://localhost:3000";
  const { and, eq, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { auth } = await import("../src/lib/auth");
  const { PERMISSIONS, STAFF_ROLES, ROLES } = await import("../src/lib/permissions");
  const { ALL_LAB_TESTS } = await import("../src/lib/lab-tests/catalog");
  const lab = await import("../src/lib/lab/work");
  const RUN = Date.now();
  const password = randomBytes(18).toString("base64url") + "A1!";

  let made = 0;
  async function signUp(role: string): Promise<Who> {
    const email = `step59-${role}-${RUN}-${++made}@test-step59.invalid`;
    let res = await auth.api.signUpEmail({ body: { name: `T59 ${role}`, email, password }, asResponse: true });
    // The app allows 5 sign-ups a minute: past that, wait the minute out once.
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 61_000));
      res = await auth.api.signUpEmail({ body: { name: `T59 ${role}`, email, password }, asResponse: true });
    }
    const userId: string | undefined = (await res.clone().json()).user?.id;
    if (!userId) throw new Error(`Couldn't create the test ${role} (HTTP ${res.status})`);
    await db.update(S.user).set({ role: role as "doctor" }).where(eq(S.user.id, userId));
    const signIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(/,(?=[^;]+?=)/).map((c) => c.split(";")[0]).join("; ");
    return { role, userId, cookie };
  }
  // A 500 is asked again once: the dev server's link to the Neon branch drops now and then
  // (CONNECT_TIMEOUT); a real bug answers 500 twice.
  const call = async (who: Who, path: string) => {
    const go = () => fetch(`${BASE}${path}`, { headers: { cookie: who.cookie }, redirect: "follow" });
    const first = await go();
    return first.status === 500 ? go() : first;
  };

  console.log(`Database: ${host}\nServer:   ${BASE}\n`);
  // Test accounts (Steps 59–61) use the reserved .invalid domain.
  const [{ n: assigned }] = (await db.execute(sql`SELECT count(*)::int AS n FROM "user" WHERE role::text = 'laboratory' AND email NOT LIKE '%.invalid'`)) as unknown as { n: number }[];
  check("no real account was given the laboratory role", assigned === 0, String(assigned));

  const users: Record<string, Who> = {};
  for (const r of STAFF_ROLES) users[r] = await signUp(r);
  // Someone for everyone to open a conversation with (no one messages themselves).
  const contact = await signUp("doctor");

  // A registered cash patient from the branch's copy, and the records around them.
  const [p] = await db
    .select({ id: S.patients.id, accountId: S.patients.accountId, age: S.patients.age, dob: S.patients.dob, sex: S.patients.sex })
    .from(S.patients)
    .innerJoin(S.accounts, eq(S.patients.accountId, S.accounts.id))
    .where(and(sql`${S.patients.hospitalNumber} NOT LIKE 'DRAFT-%'`, eq(S.accounts.paymentArrangement, "cash"), sql`coalesce(${S.patients.sex}, '') <> ''`))
    .limit(1);
  if (!p) throw new Error("No registered cash patient with a sex recorded on the branch");
  const tests = ALL_LAB_TESTS.slice(0, 2).map((t) => t.id);
  const ins = (type: "lab" | "prescription" | "medical_report", status: "draft" | "completed", data: Record<string, unknown>) =>
    db
      .insert(S.formRecords)
      .values({ type, patientId: p.id, status, data, createdBy: users.doctor!.userId, completedAt: status === "completed" ? new Date() : null })
      .returning({ id: S.formRecords.id })
      .then((r) => r[0]!.id);
  const labId = await ins("lab", "completed", { testsSelected: tests, provisionalDiagnosis: "T59 fever for 3 days", referringDoctor: "T59 Doctor", formDate: "2026-12-30" });
  const labDraftId = await ins("lab", "draft", { testsSelected: tests });
  const rxId = await ins("prescription", "completed", { items: [{ drugName: "T59 Paracetamol", quantity: "10" }] });
  const reportId = await ins("medical_report", "completed", {});
  await db.insert(S.patientVitals).values({ patientId: p.id, recordedBy: users.nurse!.userId, recordedByName: "T59 nurse", temperature: "37.5", notes: "T59 vitals" });

  // ---- 1. role x route x status ------------------------------------------------
  const appDir = join(ROOT, "src", "app");
  const pages = walk(appDir).filter((f) => f.endsWith(`${sep}page.tsx`));
  const ids: Record<string, string> = { id: p.accountId, recordId: labId, userId: contact.userId };
  const rows: { path: string; roles: string[] }[] = [];
  for (const file of pages) {
    const rel = relative(appDir, file).split(sep);
    if (["(public)", "(patient)"].includes(rel[0]!) || rel.length === 1 || rel[0] === "offline") continue;
    // Expected: every guard on the way in (layouts, then the page) must let the role through.
    let allowed: string[] | null = [...STAFF_ROLES];
    for (let i = 1; i <= rel.length; i++) {
      const f = i === rel.length ? file : join(appDir, ...rel.slice(0, i), "layout.tsx");
      let src: string;
      try {
        src = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      const roles = rolesOfGuard(src, PERMISSIONS as unknown as Record<string, readonly string[]>, STAFF_ROLES, ROLES);
      if (!roles) {
        if (f === file) allowed = null;
        continue;
      }
      allowed = allowed ? allowed.filter((r) => roles.includes(r)) : null;
    }
    let path = "/" + rel.slice(0, -1).filter((s) => !/^\(.*\)$/.test(s)).join("/");
    let unfilled = false;
    path = path.replace(/\[(\w+)\]/g, (_, k: string) => {
      const v = k === "id" && path.startsWith("/prescription") ? rxId : k === "id" && path.startsWith("/medical-report") ? reportId : ids[k];
      if (!v) unfilled = true;
      return v ?? "";
    });
    if (!allowed) {
      // A page that only redirects elsewhere (publicRoute("moved: ...")) is checked where it lands.
      const own = readFileSync(file, "utf8");
      if (/publicRoute\("moved/.test(own)) continue;
      check(`${path}: its guard could be read`, false);
      continue;
    }
    if (unfilled) {
      // /cashier/reports/[shiftId] opens a cashier's OWN shift only (404 otherwise); the test cashier has none.
      console.log(`  (not in the table: ${path}, which needs an id the test users don't own)`);
      continue;
    }
    rows.push({ path, roles: allowed });
  }
  // The main APIs, and the lab request and its printout by id.
  const api: [string, readonly string[]][] = [
    [`/api/patients?q=a`, PERMISSIONS["patients.search"]],
    [`/api/patients/${p.id}`, PERMISSIONS["patients.search"]],
    [`/api/records/search?q=a`, PERMISSIONS["clinical.read"]],
    [`/api/staff/appointments`, PERMISSIONS["appointments.view"]],
    [`/api/inventory`, PERMISSIONS["stock.view"]],
    [`/api/finance/summary`, PERMISSIONS.finance],
    [`/api/admin/users`, PERMISSIONS.management],
    [`/api/messages/poll`, PERMISSIONS.messages],
    [`/api/notifications`, STAFF_ROLES],
    [`/lab?recordId=${labId}`, PERMISSIONS["lab.requests"]],
    [`/api/forms/${labId}/pdf?html=1`, PERMISSIONS["lab.requests"]],
    [`/api/forms/${rxId}/pdf?html=1`, ["super_admin", "doctor", "nurse", "pharmacist"]],
    [`/api/forms/${reportId}/pdf?html=1`, ["super_admin", "doctor", "nurse"]],
  ];
  for (const [path, roles] of api) rows.push({ path, roles: [...roles] });

  console.log("Role x route x status (200 allowed, 403 refused; ! = not what the guard says)");
  const short = (r: string) => ({ super_admin: "super", pharmacist: "pharm", laboratory: "lab", reception: "recep" })[r] ?? r;
  console.log(["route".padEnd(44), ...STAFF_ROLES.map((r) => short(r).padStart(7))].join(""));
  for (const row of rows) {
    const cells: string[] = [];
    for (const role of STAFF_ROLES) {
      const res = await call(users[role]!, row.path);
      await res.arrayBuffer();
      const expected = row.roles.includes(role) ? 200 : 403;
      const ok = res.status === expected;
      check(`${role} ${row.path}: expected ${expected}`, ok, String(res.status));
      cells.push(`${res.status}${ok ? "" : "!"}`.padStart(7));
    }
    const shown = row.path.replace(p.id, ":patient").replace(p.accountId, ":account").replace(labId, ":lab").replace(rxId, ":rx").replace(reportId, ":report").replace(contact.userId, ":user");
    console.log([shown.slice(0, 43).padEnd(44), ...cells].join(""));
  }
  check("a doctor's DRAFT lab request does not open for the lab", (await call(users.laboratory!, `/lab?recordId=${labDraftId}`)).status === 403);

  // ---- 2. the lab's patient JSON ---------------------------------------------------
  const res = await call(users.laboratory!, `/api/patients/${p.id}`);
  const body = (await res.json()) as { patient: Record<string, unknown>; labHistory?: { id: string; tests: string[]; indication: string }[] } & Record<string, unknown>;
  const text = JSON.stringify(body);
  check("lab: the patient JSON has no records, vitals, receipts or payments list", ["records", "vitals", "receipts", "payments"].every((k) => !(k in body)), Object.keys(body).join(", "));
  check("lab: no clinical field (allergies, blood group, genotype, case file)", ["bloodGroup", "rhesus", "genotype", "allergies", "xRayNumber", "caseFileData"].every((k) => !(k in body.patient)));
  check("lab: no money field or amount", ["balanceKobo", "paymentAmount", "paymentStatus", "paymentMethod", "overdue", "scheme", "accountArrangement"].every((k) => !(k in body.patient)) && !/kobo|amount|₦|naira/i.test(text));
  check("lab: no prescription, report, vitals or medication anywhere in it", !/prescription|medical_report|T59 Paracetamol|vital|temperature|medication/i.test(text));
  check("lab: sees age and sex", "age" in body.patient && "sex" in body.patient && String(body.patient.sex ?? "") === String(p.sex ?? ""), `${body.patient.age}/${body.patient.sex}`);
  check("lab: sees the patient's lab requests, with the indication", Boolean(body.labHistory?.some((h) => h.id === labId && h.indication === "T59 fever for 3 days")));
  const docBody = (await (await call(users.doctor!, `/api/patients/${p.id}`)).json()) as { records?: { type: string }[] };
  check("a doctor still gets the whole record (prescriptions included)", Boolean(docBody.records?.some((r) => r.type === "prescription")));

  // ---- 3. claim, results, correction -----------------------------------------------
  const labActor = { id: users.laboratory!.userId, name: "T59 laboratory", role: "laboratory" as const };
  const waiting = await lab.labQueue("waiting");
  const row = waiting.find((w) => w.id === labId);
  check("the request is Waiting, with age/sex, tests, requested by and a payment chip", Boolean(row && row.patient.sex && row.tests.length === 2 && row.requestedBy.includes("T59 Doctor") && row.payment.label));
  check("a cash patient with no receipt for the tests shows Not paid", row?.payment.status === "not_paid", row?.payment.label);
  const chips = await lab.labPaymentChips(db, [
    { id: "a", patientId: p.id, accountId: p.accountId, arrangement: "nhis", createdAt: new Date(), tests },
    { id: "b", patientId: p.id, accountId: p.accountId, arrangement: "kachma", createdAt: new Date(), tests },
    { id: "c", patientId: p.id, accountId: p.accountId, arrangement: "billing", createdAt: new Date(), tests },
  ]);
  check("NHIS and KACHMA show Scheme; a billing account On account", chips.get("a")?.label === "Scheme · NHIS" && chips.get("b")?.label === "Scheme · KACHMA" && chips.get("c")?.label === "On account");
  check("the lab claims it", (await lab.claimLabRequest(labActor, labId)).ok);
  const second = await lab.claimLabRequest({ ...labActor, id: users.super_admin!.userId, name: "T59 super" }, labId);
  check("a second claim is refused, naming who has it", !second.ok && /already claimed/.test(second.ok ? "" : second.error));
  check("it moved to In progress", (await lab.labQueue("in_progress")).some((w) => w.id === labId));
  const values = Object.fromEntries(tests.map((t, i) => [t, `T59 value ${i}`]));
  const first = await lab.enterLabResults(labActor, { recordId: labId, values, comment: "T59 sample ok" });
  check("results entered (unpaid: not refused)", first.ok, first.ok ? "" : first.error);
  check("it moved to Completed", (await lab.labQueue("completed")).some((w) => w.id === labId));
  const again = await lab.enterLabResults(labActor, { recordId: labId, values, comment: "" });
  check("entering results twice is refused: a correction is required", !again.ok);
  const noReason = await lab.enterLabResults(labActor, { recordId: labId, values, comment: "", correctsId: first.ok ? first.value.id : null });
  check("a correction needs a reason", !noReason.ok);
  const corr = await lab.enterLabResults(labActor, { recordId: labId, values: { ...values, [tests[0]!]: "T59 corrected" }, comment: "", correctsId: first.ok ? first.value.id : null, reason: "T59 transcription error" });
  check("a correction is a new entry", corr.ok);
  const entries = (await lab.labResultsFor(db, [labId])).get(labId) ?? [];
  check("both entries kept; the correction is current, the first is not", entries.length === 2 && !entries[0]!.current && entries[1]!.current && entries[1]!.correctsId === entries[0]!.id);
  check("the first entry still says what it said", entries[0]?.results[0]?.value === "T59 value 0");
  let blockedUpdate = false;
  await db.update(S.labResults).set({ comment: "edited" }).where(eq(S.labResults.formRecordId, labId)).catch(() => (blockedUpdate = true));
  let blockedDelete = false;
  await db.delete(S.labResults).where(eq(S.labResults.formRecordId, labId)).catch(() => (blockedDelete = true));
  check("the database refuses to change or delete a result", blockedUpdate && blockedDelete);
  const told = await db.select({ kind: S.notifications.kind }).from(S.notifications).where(and(eq(S.notifications.userId, users.doctor!.userId), eq(S.notifications.relatedId, labId)));
  check("the requesting doctor was told (results, then the correction)", told.filter((t) => t.kind === "lab_result").length === 2, String(told.length));
  const histAfter = (await (await call(users.laboratory!, `/api/patients/${p.id}`)).json()) as { labHistory?: { id: string; results: { current: boolean; results: { value: string }[] }[] }[] };
  check("the lab sees the patient's previous results", Boolean(histAfter.labHistory?.find((h) => h.id === labId)?.results.find((r) => r.current)?.results.some((r) => r.value === "T59 corrected")));
  const docPage = await (await call(users.doctor!, `/lab?recordId=${labId}`)).text();
  check("the doctor sees the results on the request", docPage.includes("T59 corrected") && docPage.includes("T59 transcription error"));

  // ---- 4. a request the lab raised (Step 60: from its priced catalogue) -----------
  const requests = await import("../src/lib/lab/requests");
  const [fbc] = await db.select({ id: S.labTests.id }).from(S.labTests).where(eq(S.labTests.name, "Full blood count"));
  const raised = await requests.saveLabRequest(labActor, { patientId: p.id, testIds: [fbc!.id], indication: "T59 asked for a test", collectionTime: "09:30", send: true });
  check("the lab raises its own request", raised.ok, raised.ok ? "" : raised.error);
  const walkId = raised.ok ? raised.value.id : "";
  const [work] = await db.select().from(S.labWork).where(eq(S.labWork.formRecordId, walkId));
  check("on the record: raised by the laboratory", work?.raisedByLab === true && work.raisedBy === users.laboratory!.userId);
  const queued = [...(await lab.labQueue("awaiting_payment")), ...(await lab.labQueue("waiting"))].find((w) => w.id === walkId);
  check("in the queue: requested by 'Laboratory'", queued?.requestedBy === "Laboratory", queued?.requestedBy ?? "not queued");
  const walkPrint = await (await call(users.laboratory!, `/api/forms/${walkId}/pdf?html=1`)).text();
  check("on the printout: RAISED BY THE LABORATORY", walkPrint.includes("RAISED BY THE LABORATORY") && walkPrint.includes("None: raised by the laboratory") && walkPrint.includes("Full blood count"));
  const docPrint = await (await call(users.doctor!, `/api/forms/${labId}/pdf?html=1`)).text();
  check("a doctor's request is not marked so, and its printout carries the results", !docPrint.includes("RAISED BY THE LABORATORY") && docPrint.includes("LABORATORY RESULTS") && docPrint.includes("T59 corrected"));
  const unregistered = await requests.saveLabRequest(labActor, { patientId: "00000000-0000-4000-8000-000000000000", testIds: [fbc!.id], indication: "x", collectionTime: "", send: true });
  check("a request needs a registered patient (or Walk-in)", !unregistered.ok);
}

async function main() {
  await staticChecks();
  if (process.argv.includes("--http")) await httpChecks();
  else console.log("  (HTTP and database checks skipped: run with --http against a dev server on the Neon branch)");
  console.log(`\nStep 59: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
