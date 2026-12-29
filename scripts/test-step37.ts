/**
 * Step 37 Section G: the role checks, against a REAL running dev server with
 * REAL session cookies for six fresh test users, one per staff role.
 *
 *   1. role x route x status: every page and API below, signed in as each
 *      role, must answer 200 (allowed) or 403 (not), as PERMISSIONS says.
 *   2. the patient JSON for the cashier, reception and the pharmacy carries
 *      no clinical field; the doctor's carries no naira amount (and the
 *      doctor's account page shows no "₦").
 *   3. a nurse reads the allergies and the lab requests.
 *   4. no user is still 'admin', and 'admin' is gone from the enum.
 *   5. AWAITING PAYMENT: a patient reception registers shows it until the
 *      cashier takes the folder fee; the receipt is then linked to the account.
 *
 * It writes users, a patient, a shift and a receipt, so it runs ONLY against
 * a throwaway database (a Neon branch), never the live one:
 *
 *   STEP37_TEST_DB_HOST=<the branch's host> npx tsx scripts/test-step37.ts
 *
 * refuses unless that host is the host in DATABASE_URL. Start the dev server
 * against the same DATABASE_URL first (BASE_URL, default localhost:3000).
 */
import "dotenv/config";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import * as schema from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { PERMISSIONS, STAFF_ROLES, canViewForm, type Action, type DocumentKind, type StaffRole } from "../src/lib/permissions";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";
const RUN = Date.now();
let pass = 0;
let fail = 0;

function check(ok: boolean, message: string, detail = "") {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${message}${detail ? ` (${detail})` : ""}`);
}

function guardDatabase() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const host = new URL(url).host;
  if (!process.env.STEP37_TEST_DB_HOST || process.env.STEP37_TEST_DB_HOST !== host) {
    throw new Error(`Refusing to run: this writes test data. Set STEP37_TEST_DB_HOST=${host} only if that is a throwaway branch.`);
  }
  console.log(`Database: ${host}\nServer:   ${BASE_URL}\n`);
}

type Who = { role: StaffRole; userId: string; cookie: string };

async function signUp(role: StaffRole): Promise<Who> {
  const email = `step37-${role}-${RUN}@test-step37.invalid`;
  const password = "TestPassw0rd!37";
  const res = await auth.api.signUpEmail({ body: { name: `Test ${role}`, email, password }, asResponse: true });
  const userId: string = (await res.clone().json()).user.id;
  await db.update(schema.user).set({ role }).where(eq(schema.user.id, userId));
  const signIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  const cookie = (signIn.headers.get("set-cookie") ?? "")
    .split(/,(?=[^;]+?=)/)
    .map((c) => c.split(";")[0])
    .join("; ");
  return { role, userId, cookie };
}

async function call(who: Who, path: string, init: RequestInit = {}) {
  return fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), cookie: who.cookie, "Content-Type": "application/json" },
    redirect: "manual",
  });
}

// GET /api/patients/:id answers { patient, records?, vitals?, receipts?, payments? }.
const CLINICAL_KEYS = ["bloodGroup", "rhesus", "genotype", "allergies", "xRayNumber", "caseFileData"];
const CLINICAL_LISTS = ["records", "vitals"];
const MONEY_KEYS = ["balanceKobo", "paymentAmount", "paymentStatus", "paymentMethod", "paymentReference", "paymentNotes", "paymentConfirmedAt"];
const MONEY_LISTS = ["receipts", "payments"];
type Detail = { patient: Record<string, unknown>; records?: { type: string }[] } & Record<string, unknown>;
const leaks = (d: Detail, keys: string[], lists: string[]) => [...keys.filter((k) => k in d.patient), ...lists.filter((k) => k in d)];

async function main() {
  guardDatabase();

  // ---- 4. no 'admin' left -------------------------------------------------
  console.log("No 'admin' role");
  const labels = (await db.execute(sql`SELECT unnest(enum_range(NULL::user_role))::text AS r`)) as unknown as { r: string }[];
  check(!labels.some((l) => l.r === "admin"), "'admin' is not a value of user_role", labels.map((l) => l.r).join(", "));
  const [{ n: admins }] = (await db.execute(sql`SELECT count(*)::int AS n FROM "user" WHERE role::text = 'admin'`)) as unknown as { n: number }[];
  check(admins === 0, "no user has the role 'admin'", String(admins));

  console.log("\nSigning in one test user per role...");
  const users = Object.fromEntries(await Promise.all(STAFF_ROLES.map(async (r) => [r, await signUp(r)] as const))) as Record<StaffRole, Who>;

  // ---- 5 (setup). reception registers a patient on a new account ----------
  const [folder] = await db
    .select({ id: schema.services.id, name: schema.services.name, price: schema.services.priceKobo })
    .from(schema.services)
    .innerJoin(schema.serviceCategories, eq(schema.services.categoryId, schema.serviceCategories.id))
    .where(and(sql`${schema.serviceCategories.name} ILIKE 'registration%'`, sql`${schema.services.priceKobo} > 0`))
    .limit(1);
  if (!folder) throw new Error("No priced registration folder on the price list");

  // Step 54 phase 4: a new account's number comes from the PC's block, as the form takes it.
  const deviceId = crypto.randomUUID();
  const blocks = (await (await call(users.reception, "/api/patients/blocks", { method: "POST", body: JSON.stringify({ deviceId }) })).json()) as {
    blocks: { first: number; next: number }[];
  };
  const reg = await call(users.reception, "/api/patients", {
    method: "POST",
    body: JSON.stringify({
      blockNo: blocks.blocks[0]!.next,
      deviceId,
      surname: `Step37${RUN}`,
      firstNames: "Test",
      age: "40", // Step 49: a date of birth or an age is required
      duplicateChoice: "different", // earlier runs left look-alike test patients on the branch
      sex: "Female",
      arrangement: "cash",
      allergies: "should be dropped: reception doesn't write clinical fields",
      account: { mode: "new", type: "individual", folderServiceId: folder.id },
    }),
  });
  const regBody = await reg.json();
  check(reg.status === 200 || reg.status === 201, "reception registers a patient and opens their account", `${reg.status} ${regBody.error ?? ""}`);
  const patientId: string = regBody.id;
  const [acct] = await db
    .select({ id: schema.accounts.id, paid: schema.accounts.registrationPaid, allergies: schema.patients.allergies })
    .from(schema.patients)
    .innerJoin(schema.accounts, eq(schema.patients.accountId, schema.accounts.id))
    .where(eq(schema.patients.id, patientId));
  check(acct.allergies === "", "the clinical field reception sent was not saved", JSON.stringify(acct.allergies));
  check(acct.paid === false, "the new account is awaiting folder payment");

  // A doctor writes the clinical record: allergies, and a lab request.
  const put = await call(users.doctor, `/api/patients/${patientId}`, { method: "PUT", body: JSON.stringify({ allergies: "Penicillin", bloodGroup: "O+" }) });
  check(put.status === 200, "a doctor records allergies and blood group", String(put.status));
  await db.insert(schema.formRecords).values({ type: "lab", patientId, status: "completed", data: { tests: "FBC" }, createdBy: users.doctor.userId, completedAt: new Date() });

  // ---- 1. role x route x status -------------------------------------------
  const ROUTES: [string, Action][] = [
    ["/dashboard", "dashboard"],
    ["/messages", "messages"],
    ["/patients", "patients.search"],
    ["/records", "clinical.read"],
    ["/records/trash", "records.trash"],
    ["/lab", "clinical.read"],
    ["/prescription", "clinical.read"],
    // Step 54: a new form starts on the PC at /draft (/new redirects there).
    ["/prescription/draft", "clinical.write"],
    ["/medical-report", "clinical.read"],
    ["/medical-report/draft", "clinical.write"],
    ["/doctors-workstation", "workstation"],
    ["/appointments", "appointments.view"],
    ["/admissions", "admissions.view"],
    [`/accounts/${acct.id}`, "billing.cover"],
    ["/cashier", "cashier.desk"],
    ["/cashier/reports", "cashier.desk"],
    ["/pharmacy", "pharmacy.dispense"],
    ["/prescriptions", "prescriptions.dispensary"],
    ["/inventory", "stock.view"],
    ["/price-list", "priceList.view"],
    ["/finance", "finance"],
    ["/claims", "management"],
    ["/settings", "management"],
    ["/api/patients?query=Step37", "patients.search"],
    [`/api/patients/${patientId}`, "patients.search"],
    ["/api/patients/export", "patients.export"],
    [`/api/clinical/history?patientId=${patientId}`, "clinical.read"],
    ["/api/records/search?q=FBC", "clinical.read"],
    ["/api/staff/appointments", "appointments.view"],
    ["/api/inventory", "stock.view"],
    ["/api/messages/poll", "messages"],
    ["/api/finance/summary", "finance"],
    ["/api/admin/users", "management"],
  ];
  console.log("\nRole x route x status (200 = allowed, 403 = refused)");
  const table: string[][] = [["route", ...STAFF_ROLES]];
  for (const [path, action] of ROUTES) {
    const row = [path.replace(acct.id, ":id").replace(patientId, ":id")];
    for (const role of STAFF_ROLES) {
      const res = await call(users[role], path);
      await res.arrayBuffer();
      const expected = (PERMISSIONS[action] as readonly StaffRole[]).includes(role) ? 200 : 403;
      const ok = res.status === expected;
      if (ok) pass++;
      else {
        fail++;
        console.log(`  FAIL: ${role} ${path}: expected ${expected}, got ${res.status}`);
      }
      row.push(`${res.status}${ok ? "" : "!"}`);
    }
    table.push(row);
  }
  // Step 55: a document is allowed by WHAT IT IS (canViewForm), the same answer at
  // every way in. The page shows a refusal in the app ("refused"); the APIs answer 403.
  const doc = async (type: "lab" | "prescription" | "medical_report", status: "draft" | "completed") =>
    (
      await db
        .insert(schema.formRecords)
        .values({ type, patientId, status, data: {}, createdBy: users.doctor.userId, completedAt: status === "completed" ? new Date() : null })
        .returning({ id: schema.formRecords.id })
    )[0]!.id;
  const docs = {
    "prescription": { id: await doc("prescription", "completed"), kind: "prescription", status: "completed" },
    "prescription (draft)": { id: await doc("prescription", "draft"), kind: "prescription", status: "draft" },
    "lab request": { id: await doc("lab", "completed"), kind: "lab", status: "completed" },
    "medical report": { id: await doc("medical_report", "completed"), kind: "medical_report", status: "completed" },
  } as const;
  const REFUSED_TEXT = /Ask a super admin if you need this for your work|is still a draft/;
  const docRoutes: [string, string, { kind: DocumentKind; status?: string }, "page" | "api"][] = [];
  for (const [label, d] of Object.entries(docs)) {
    docRoutes.push([`${label}: page`, `/documents/${d.id}`, d, "page"]);
    docRoutes.push([`${label}: preview`, `/api/forms/${d.id}/pdf?html=1`, d, "api"]);
    docRoutes.push([`${label}: PDF`, `/api/forms/${d.id}/pdf`, d, "api"]);
  }
  // No bill with this id: allowed roles get past the check to a 404, refused ones are stopped first.
  docRoutes.push(["discharge bill (no such bill)", `/api/discharge-bills/${crypto.randomUUID()}`, { kind: "discharge_bill" }, "api"]);
  for (const [label, path, d, kind] of docRoutes) {
    const row = [label];
    for (const role of STAFF_ROLES) {
      const res = await call(users[role], path);
      const body = kind === "page" ? await res.text() : (await res.arrayBuffer(), "");
      const may = canViewForm({ role }, d).ok;
      const refused = kind === "page" ? res.status === 200 && REFUSED_TEXT.test(body) : res.status === 403;
      const allowed = kind === "page" ? res.status === 200 && !REFUSED_TEXT.test(body) : res.status === 200 || (d.kind === "discharge_bill" && res.status === 404);
      const ok = may ? allowed : refused;
      if (ok) pass++;
      else {
        fail++;
        console.log(`  FAIL: ${role} ${label}: expected ${may ? "allowed" : "refused"}, got ${res.status}`);
      }
      row.push(`${kind === "page" && refused ? "refused" : res.status}${ok ? "" : "!"}`);
    }
    table.push(row);
  }

  const widths = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
  for (const r of table) console.log("  " + r.map((c, i) => c.padEnd(widths[i])).join("  "));

  // ---- 2 & 3. what each role's JSON carries -------------------------------
  console.log("\nField stripping");
  const detail = async (role: StaffRole) => (await (await call(users[role], `/api/patients/${patientId}`)).json()) as Detail;
  for (const role of ["cashier", "reception"] as const) {
    const leaked = leaks(await detail(role), CLINICAL_KEYS, CLINICAL_LISTS);
    check(leaked.length === 0, `${role}: the patient JSON has no clinical field`, leaked.join(", ") || "none");
  }
  // Step 41: the pharmacy has no patient lookup at all; it sees a prescription, never the record.
  const rxPatient = await call(users.pharmacist, `/api/patients/${patientId}`);
  check(rxPatient.status === 403, "pharmacist: no patient record at all", String(rxPatient.status));
  const docJson = await detail("doctor");
  const docMoney = leaks(docJson, MONEY_KEYS, MONEY_LISTS);
  check(docMoney.length === 0, "doctor: the patient JSON has no amount", docMoney.join(", ") || "none");
  check(typeof docJson.patient.overdue === "boolean", "doctor: sees the overdue flag instead", String(docJson.patient.overdue));
  const docAccount = await (await call(users.doctor, `/accounts/${acct.id}`)).text();
  check(!docAccount.includes("₦"), "doctor: the account page shows no naira amount");
  const recJson = await detail("reception");
  check(typeof recJson.patient.balanceKobo === "number", "reception: sees the balance", String(recJson.patient.balanceKobo));

  const nurse = await detail("nurse");
  check(nurse.patient.allergies === "Penicillin", "nurse: reads the allergies", String(nurse.patient.allergies));
  const labs = (nurse.records ?? []).filter((r) => r.type === "lab");
  check(labs.length > 0, "nurse: reads the lab requests", `${labs.length} lab record(s)`);
  const hist = await call(users.nurse, `/api/clinical/history?patientId=${patientId}`);
  check(hist.status === 200, "nurse: opens the clinical history", String(hist.status));

  // ---- 5. AWAITING PAYMENT until the cashier takes the fee ----------------
  console.log("\nAwaiting folder payment");
  check(docJson.patient.registrationPaid === false, "a doctor sees AWAITING PAYMENT (registrationPaid false), and isn't blocked");
  await db.insert(schema.cashierShifts).values({ cashierId: users.cashier.userId, cashierName: "Step 37 test", openingFloatKobo: 0 });
  // Step 54 phase 3: a receipt's number comes from this PC's block, as the desk takes it.
  const deskId = crypto.randomUUID();
  const receiptBlocks = (await (await call(users.cashier, "/api/cashier/blocks", { method: "POST", body: JSON.stringify({ deviceId: deskId }) })).json()) as {
    blocks: { next: number }[];
  };
  const receipt = await call(users.cashier, "/api/cashier/receipts", {
    method: "POST",
    body: JSON.stringify({ receiptNo: receiptBlocks.blocks[0]!.next, deviceId: deskId, patientId, payerName: "Test Payer", paymentMode: "cash", scheme: "self_paying", lines: [{ serviceId: folder.id, qty: 1 }] }),
  });
  const receiptBody = await receipt.json();
  check(receipt.status === 200, `the cashier takes the folder fee (${folder.name})`, `${receipt.status} ${receiptBody.receiptNo ?? receiptBody.error ?? ""}`);
  const after = await detail("doctor");
  check(after.patient.registrationPaid === true, "AWAITING PAYMENT is cleared once the receipt exists");
  const [linked] = await db.select({ receiptId: schema.accounts.registrationReceiptId }).from(schema.accounts).where(eq(schema.accounts.id, acct.id));
  check(linked.receiptId === receiptBody.receiptId, "the receipt is linked to the account");

  console.log(`\n${pass} passed, ${fail} failed.`);
  console.log("(Test users use @test-step37.invalid emails; the branch is throwaway, so nothing is cleaned up.)");
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
