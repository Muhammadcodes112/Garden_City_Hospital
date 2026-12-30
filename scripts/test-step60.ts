/**
 * Step 60 checks: the lab's priced catalogue and its own requests (docs/LAB.md).
 *
 *   npx tsx --conditions=react-server scripts/test-step60.ts         static checks
 *   ... scripts/test-step60.ts --db                                   + database checks
 *
 * --db WRITES test rows (marked T60): run it only against a Neon branch, with
 * STEP60_TEST_DB_HOST set to that branch's host (it refuses anything else).
 *
 *   - the seed: exactly the 71 tests, in their groups, at the sheet's prices
 *     (kobo); the four panels carry their contents; 16 prices flagged, the
 *     seven ₦30,000 haematology tests among them
 *   - the lab's tabs, and who may change a price (super admin only)
 *   - Full blood count + Malaria parasite + Genotype = ₦10,000.00
 *   - a walk-in with no record is saved, and a patient is made for it
 *   - Cash: in the cashier's queue; the receipt moves it to Waiting; a void
 *     puts it back. Billing: posted to the ledger, never in the queue
 *   - a price changed after sending leaves the sent request's total alone
 *   - the frozen tests and the price history refuse an UPDATE
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { LAB_SEED, labSeedRows } from "../src/lib/lab/catalogue";
import { PERMISSIONS } from "../src/lib/permissions";
import { ROLE_TABS } from "../src/components/layout/nav-items";
import { formatKoboFixed as formatKobo } from "../src/lib/money";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

function staticChecks() {
  const rows = labSeedRows();
  check("the seed has exactly 71 tests", rows.length === 71, String(rows.length));
  check("no test is listed twice", new Set(rows.map((r) => r.name.toLowerCase())).size === rows.length);
  const per = Object.fromEntries(Object.entries(LAB_SEED).map(([k, v]) => [k, v.length]));
  const want = { haematology: 14, microbiology: 18, chemistry: 6, diabetes: 3, hormones: 10, serology: 9, molecular: 4, urine_pregnancy: 4, other: 3 };
  check("each group has the sheet's tests", JSON.stringify(per) === JSON.stringify(want), JSON.stringify(per));
  const price = (n: string) => rows.find((r) => r.name === n)?.priceKobo;
  check("prices are stored in kobo", price("Full blood count") === 450000 && price("AMH") === 3500000 && price("HIV viral load") === 4500000);
  const panels = rows.filter((r) => r.subTests).map((r) => r.name).sort();
  check("the braced groups are four priced panels with their contents", JSON.stringify(panels) === JSON.stringify(["Cardiac enzymes", "Electrolytes, urea & creatinine", "Lipid profile", "Liver function test"]), panels.join(", "));
  const flagged = rows.filter((r) => r.priceCheck);
  const haem30 = ["Bleeding time", "Clotting time", "Platelet count", "Reticulocyte count", "Prothrombin time", "Coagulation time", "Sickling time"];
  check("all seven ₦30,000 haematology tests carry the flag", haem30.every((n) => rows.find((r) => r.name === n)?.priceCheck && price(n) === 3000000));
  check("T3/T4/TSH and the six fertility hormones are flagged too (16 in all)", flagged.length === 16 && ["T3", "T4", "TSH", "LH", "FSH", "Prolactin", "Progesterone", "Oestrogen", "Testosterone"].every((n) => rows.find((r) => r.name === n)?.priceCheck), String(flagged.length));
  check("AMH is not flagged", !rows.find((r) => r.name === "AMH")?.priceCheck);
  const total = ["Full blood count", "Malaria parasite", "Genotype"].reduce((s, n) => s + (price(n) ?? 0), 0);
  check("Full blood count + Malaria parasite + Genotype = ₦10,000.00", formatKobo(total) === "₦10,000.00", formatKobo(total));
  check(
    "the lab's tabs: Dashboard · Lab requests · Tests & prices · Patients · Messages · Settings",
    JSON.stringify(ROLE_TABS.laboratory) === JSON.stringify(["/dashboard", "/lab-requests", "/lab-tests", "/patients", "/messages", "/settings"]),
  );
  check("only a super admin changes a lab price", JSON.stringify(PERMISSIONS["lab.catalogue.edit"]) === JSON.stringify(["super_admin"]));
  check("the lab reads the catalogue", (PERMISSIONS["lab.catalogue"] as readonly string[]).includes("laboratory"));
}

async function dbChecks() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const host = new URL(url).host;
  if (!process.env.STEP60_TEST_DB_HOST || process.env.STEP60_TEST_DB_HOST !== host) throw new Error("Refusing: --db writes rows. Set STEP60_TEST_DB_HOST to the Neon branch's host.");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const requests = await import("../src/lib/lab/requests");
  const work = await import("../src/lib/lab/work");
  const catalogue = await import("../src/lib/lab/catalogue-server");
  const cashier = await import("../src/lib/cashier-service");
  const accounts = await import("../src/lib/accounts");

  const tests = await db.select().from(S.labTests);
  check("db: 71 tests seeded", tests.filter((t) => !t.createdBy).length === 71, String(tests.length));
  const id = (n: string) => tests.find((t) => t.name === n)!.id;
  const haem30 = tests.filter((t) => t.category === "haematology" && t.priceKobo === 3000000);
  check("db: the seven ₦30,000 haematology tests carry 'check this price'", haem30.length === 7 && haem30.every((t) => t.priceCheck), String(haem30.filter((t) => t.priceCheck).length));
  check("db: the super admin dashboard has a count to show", (await catalogue.labPricesToCheck()) >= 7);

  // People: a lab user, a super admin, a cashier (rows only: no sign-in needed here).
  const mk = async <R extends "laboratory" | "super_admin" | "cashier">(role: R) => {
    const uid = `t60-${role}-${randomUUID().slice(0, 8)}`;
    await db.insert(S.user).values({ id: uid, name: `T60 ${role}`, email: `${uid}@test-step60.invalid`, role });
    return { id: uid, name: `T60 ${role}`, role };
  };
  const labUser = await mk("laboratory");
  const admin = await mk("super_admin");
  const cashierUser = await mk("cashier");
  const three = [id("Full blood count"), id("Malaria parasite"), id("Genotype")];

  // A walk-in with no patient record: saved, and a patient is made.
  const walk = await requests.saveLabRequest(labUser, {
    walkIn: { surname: "T60walkin", firstNames: "Ada", age: "34", sex: "Female" },
    indication: "T60 fever",
    collectionTime: "08:15",
    testIds: three,
    send: true,
  });
  check("a walk-in with no record can be sent", walk.ok, walk.ok ? "" : walk.error);
  if (!walk.ok) return;
  check("FBC + MP + Genotype: the request's total is ₦10,000.00", formatKobo(walk.value.totalKobo) === "₦10,000.00", formatKobo(walk.value.totalKobo));
  const [made] = await db
    .select({ hn: S.patients.hospitalNumber, age: S.patients.age, sex: S.patients.sex, byLab: S.accounts.registeredByLab, arrangement: S.accounts.paymentArrangement, folderPaid: S.accounts.registrationPaid })
    .from(S.patients)
    .innerJoin(S.accounts, eq(S.patients.accountId, S.accounts.id))
    .where(eq(S.patients.id, walk.value.patientId));
  check("the walk-in got a real number on a cash account, marked registered by the lab", Boolean(made && /^GCSH\/\d{4}\/\d+$/.test(made.hn) && made.byLab && made.arrangement === "cash" && made.age === "34" && made.sex === "Female"), JSON.stringify(made));
  check("no folder fee is asked of a lab walk-in", made?.folderPaid === true);

  // Cash: the cashier's queue.
  check("cash: sent to the cashier", walk.value.route === "cashier");
  const queue = await requests.awaitingLabPayment(db);
  const q = queue.find((r) => r.id === walk.value.id);
  check("cash: in the cashier's queue as 'Laboratory — 3 tests, ₦10,000.00'", Boolean(q) && `Laboratory — ${q!.tests.length} tests, ${formatKobo(q!.totalKobo)}` === "Laboratory — 3 tests, ₦10,000.00");
  check("cash: Awaiting payment in the lab, not Waiting", (await work.labQueue("awaiting_payment")).some((r) => r.id === walk.value.id) && !(await work.labQueue("waiting")).some((r) => r.id === walk.value.id));

  // A later price change leaves the sent request alone.
  const fbc = tests.find((t) => t.name === "Full blood count")!;
  const changed = await catalogue.updateLabTest(admin, { id: fbc.id, priceKobo: fbc.priceKobo + 50000, reason: "T60 price test" });
  check("a super admin changes a price", changed.ok, changed.ok ? "" : changed.error);
  const lab = await catalogue.updateLabTest(labUser, { id: fbc.id, priceKobo: 1 });
  check("the lab can't change a price", !lab.ok);
  const [w] = await db.select({ total: S.labWork.totalKobo }).from(S.labWork).where(eq(S.labWork.formRecordId, walk.value.id));
  const frozen = await db.select({ price: S.labRequestTests.priceKobo }).from(S.labRequestTests).where(and(eq(S.labRequestTests.formRecordId, walk.value.id), eq(S.labRequestTests.testId, fbc.id)));
  check("the sent request's total is unchanged after the price change", w?.total === 1000000 && frozen[0]?.price === 450000, `${w?.total} / ${frozen[0]?.price}`);
  const hist = await catalogue.priceHistoryOf(fbc.id);
  check("the change is in the price history, with who", hist[0]?.newPriceKobo === fbc.priceKobo + 50000 && hist[0]?.oldPriceKobo === fbc.priceKobo && hist[0]?.changedBy === admin.name);
  await catalogue.updateLabTest(admin, { id: fbc.id, priceKobo: fbc.priceKobo, reason: "T60 put back" });

  let frozenRefused = false;
  await db.update(S.labRequestTests).set({ priceKobo: 1 }).where(eq(S.labRequestTests.formRecordId, walk.value.id)).catch(() => (frozenRefused = true));
  check("the database refuses to change a sent request's prices", frozenRefused);
  let historyRefused = false;
  await db.update(S.labTestPriceHistory).set({ reason: "x" }).where(eq(S.labTestPriceHistory.testId, fbc.id)).catch(() => (historyRefused = true));
  check("the price history is append-only", historyRefused);

  // The cashier takes the money: the request moves to Waiting.
  await db.insert(S.cashierShifts).values({ cashierId: cashierUser.id, cashierName: cashierUser.name, openingFloatKobo: 0 });
  const receipt = await cashier.issueReceiptAs(
    cashierUser,
    {
      patientId: walk.value.patientId,
      payerName: "Ada T60walkin",
      paymentMode: "cash",
      scheme: "self_paying",
      labRequestId: walk.value.id,
      lines: q!.tests.map((t) => ({ serviceId: null, qty: 1, amount: String(t.priceKobo / 100), description: t.name })),
    },
    db,
  );
  check("the cashier issues the receipt", receipt.status === 200, JSON.stringify(receipt.body));
  check("the receipt pays the lab request", (receipt.body as { labRequestPaid?: boolean }).labRequestPaid === true);
  const waiting = await work.labQueue("waiting");
  const row = waiting.find((r) => r.id === walk.value.id);
  check("paid: in the lab's Waiting queue, chip Paid", row?.payment.status === "paid", row ? row.payment.label : "not waiting");
  check("paid: gone from the cashier's queue", !(await requests.awaitingLabPayment(db)).some((r) => r.id === walk.value.id));
  const receiptId = (receipt.body as { receiptId: string }).receiptId;
  const voided = await cashier.voidReceiptAs(cashierUser, receiptId, "T60 void test", db);
  check("a void puts it back in the cashier's queue", voided.status === 200 && (await requests.awaitingLabPayment(db)).some((r) => r.id === walk.value.id), JSON.stringify(voided.body));

  // Billing: posted to the ledger, skips the queue.
  const billing = await db.transaction(async (tx) =>
    accounts.registerPatient(tx, admin, { surname: "T60BILLING", firstNames: "Bola", age: "50", sex: "Male" }, { mode: "new", account: { type: "individual", hospitalNo: `T60-${randomUUID().slice(0, 8)}`, arrangement: "billing" } }),
  );
  if (!billing.ok) throw new Error(billing.error);
  const sent = await requests.saveLabRequest(labUser, { patientId: billing.value.patientId, indication: "T60 on account", collectionTime: "", testIds: three, send: true });
  check("billing: sent", sent.ok && sent.value.route === "account", sent.ok ? sent.value.route : sent.error);
  if (sent.ok) {
    const entries = await db.select().from(S.accountEntries).where(eq(S.accountEntries.formRecordId, sent.value.id));
    check("billing: one 'lab' charge per test on the ledger, ₦10,000.00 in all", entries.length === 3 && entries.every((e) => e.kind === "charge" && e.category === "lab") && entries.reduce((s, e) => s + e.amountKobo, 0) === 1000000);
    check("billing: not in the cashier's queue", !(await requests.awaitingLabPayment(db)).some((r) => r.id === sent.value.id));
    const wr = (await work.labQueue("waiting")).find((r) => r.id === sent.value.id);
    check("billing: straight to Waiting, chip On account", wr?.payment.status === "on_account", wr?.payment.label ?? "not waiting");
  }

  // A draft: saved, nothing charged, opens again.
  const draft = await requests.saveLabRequest(labUser, { patientId: billing.value.patientId, indication: "T60 draft", collectionTime: "", testIds: [three[0]!], send: false });
  check("save as draft: nothing charged", draft.ok && draft.value.route === "draft" && (await db.select().from(S.accountEntries).where(eq(S.accountEntries.formRecordId, draft.value.id))).length === 0);
  if (draft.ok) check("the draft opens again on the form", (await requests.labDraft(draft.value.id))?.testIds.length === 1);

  const counts = await work.labCounts();
  check("the lab dashboard counts what awaits payment", counts.awaitingPayment >= 1);
  const flaggedNow = await db.select({ n: sql<number>`count(*)::int` }).from(S.labTests).where(sql`${S.labTests.priceCheck} IS NOT NULL`);
  check("the flags are untouched by these checks", (flaggedNow[0]?.n ?? 0) >= 16, String(flaggedNow[0]?.n));
}

async function main() {
  staticChecks();
  if (process.argv.includes("--db")) await dbChecks();
  else console.log("  (database checks skipped: run with --db against the Neon branch)");
  console.log(`\nStep 60: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
