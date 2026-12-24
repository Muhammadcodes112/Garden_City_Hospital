/**
 * Step 30: the Medical Bill and the Statement of Account, end to end against
 * the real database, with nothing left behind.
 *
 *   npm run test:step30            (writes the rendered documents to OUT_DIR if set)
 *
 * Reproduces the paper statement (ALH SANI DAUDA FAMILY, file 15626) and
 * asserts every figure, then walks a stay through prepare → late charge →
 * revised bill → approval → settlement. Everything runs in ONE transaction
 * that is always rolled back; receipt and bill numbers come from throwaway
 * sequences. Holds locks on patients/receipts until the rollback, so run it
 * when the desk is quiet. Needs a local Chrome (CHROME_EXECUTABLE_PATH) and
 * pdftotext for the pagination checks.
 */
import "dotenv/config";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { step30Up } from "./step30-admissions";
import { step31Up } from "./step31-billing";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import { accountBalanceKobo, postEntries, registerPatient } from "../src/lib/accounts";
import { issueReceiptAs, recordAccountPaymentAs } from "../src/lib/cashier-service";
import { admitPatient, approveBill, dischargeAdmission, getMedicalBillDoc, getStatementDoc, prepareBill, settleBillAs } from "../src/lib/admissions";
import { medicalBillHtml } from "../src/lib/pdf-templates/medical-bill";
import { statementHtml } from "../src/lib/pdf-templates/statement";
import { formatAmount } from "../src/lib/money";
import { renderPdf } from "../src/lib/pdf";

let failed = 0;
function check(condition: boolean, message: string, detail?: unknown) {
  if (condition) console.log(`✓ PASS: ${message}`);
  else {
    failed++;
    console.error(`❌ FAIL: ${message}`, detail ?? "");
  }
}

class Rollback extends Error {}
const naira = (n: number) => n * 100;
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "step30-"));

/** Renders to PDF and returns each page's text (pdftotext separates pages with form feeds). */
async function pdfPages(name: string, html: string): Promise<string[]> {
  fs.writeFileSync(path.join(OUT, `${name}.html`), html);
  const pdfPath = path.join(OUT, `${name}.pdf`);
  fs.writeFileSync(pdfPath, await renderPdf(html));
  const text = execFileSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" });
  return text.split("\f").filter((p) => p.trim().length > 0);
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const conn = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  const db = drizzle(conn, { schema });

  try {
    await db.transaction(async (tx) => {
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      await step30Up(pgTx);
      await step31Up(pgTx);
      await step33Up(pgTx);
      await step34Up(pgTx);
      await tx.execute(sql`CREATE SEQUENCE test30_receipt_no_seq START 9700001`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test30_receipt_no_seq')`);
      await tx.execute(sql`CREATE SEQUENCE test30_bill_no_seq START 9700001`);
      await tx.execute(sql`ALTER TABLE discharge_bills ALTER COLUMN bill_no SET DEFAULT nextval('test30_bill_no_seq')`);
      await tx.execute(sql`UPDATE billing_settings SET bill_approval_required = true`);

      const mk = async (role: "cashier" | "doctor" | "nurse" | "reception" | "pharmacist" | "super_admin", name: string) => {
        const id = `test30-${role}-${randomUUID()}`;
        await tx.insert(schema.user).values({ id, name, email: `${id}@test.invalid`, role });
        return { id, name, role };
      };
      const cashier = (await mk("cashier", "Amaka Cashier")) as { id: string; name: string; role: "cashier" };
      const admin = await mk("doctor", "Dr Bello");
      const boss = await mk("super_admin", "Hajiya Management");
      await tx.insert(schema.cashierShifts).values({ cashierId: cashier.id, cashierName: "Amaka", openingFloatKobo: 0 });

      // =====================================================================
      // D. The paper statement, reproduced
      // =====================================================================
      const [taken] = (await tx.execute(sql`SELECT 1 FROM accounts WHERE hospital_no = '15626'`)) as unknown as unknown[];
      const fileNo = taken ? `15626-T${randomUUID().slice(0, 4)}` : "15626";
      const father = await registerPatient(
        tx,
        admin,
        { surname: "Dauda", firstNames: "Alh Sani", label: "ALH ASD", phone: "08031234567" },
        { mode: "new", account: { type: "family", hospitalNo: fileNo, displayName: "ALH SANI DAUDA FAMILY" } },
      );
      if (!father.ok) throw new Error(father.error);
      const accountId = father.value.accountId;
      const fatherId = father.value.patientId;

      const bf = await postEntries(tx, boss, accountId, [{ entryDate: "2026-10-01", kind: "balance_bf", category: "other", description: "Balance brought forward", amountKobo: naira(351_400) }], "account_page");
      const depReceipt = await issueReceiptAs(
        cashier,
        { patientId: null, payerName: "Alh Sani Dauda", paymentMode: "cash", scheme: "self_paying", lines: [{ serviceId: null, qty: 1, amount: "150000", description: "Deposit" }] },
        tx,
      );
      if (depReceipt.status !== 200) throw new Error("deposit receipt failed");
      const dep = await postEntries(
        tx,
        cashier,
        accountId,
        [{ patientId: fatherId, entryDate: "2026-10-15", kind: "deposit", category: "other", description: "Deposit", amountKobo: -naira(150_000), receiptId: depReceipt.body.receiptId }],
        "deposit",
      );
      const charges = await postEntries(
        tx,
        admin,
        accountId,
        [
          { patientId: fatherId, entryDate: "2026-10-31", kind: "charge", category: "consultation", description: "Consultation", amountKobo: naira(12_000) },
          { patientId: fatherId, entryDate: "2026-10-31", kind: "charge", category: "lab", description: "Investigations", amountKobo: naira(46_500) },
          { patientId: fatherId, entryDate: "2026-10-31", kind: "charge", category: "drugs", description: "Drugs", amountKobo: naira(31_000) },
        ],
        "account_page",
      );
      check(bf.ok && dep.ok && charges.ok, "the paper account's entries post", { bf, dep, charges });

      const doc = await getStatementDoc(tx, accountId, "2026-10-01", "2026-10-31");
      if (!doc) throw new Error("no statement");
      const s = doc.statement;
      check(s.columns.map((c) => c.label).join("|") === "CONS|LAB|DRUGS", "columns come from the settings: CONS | LAB | DRUGS", s.columns);
      check(s.opening?.date === "2026-10-01" && s.opening.totalKobo === naira(351_400), "BALS BF 1/10/2026: 351,400.00", s.opening);
      check(s.rows.length === 2, "two dated rows, as on the paper", s.rows);
      const [r1, r2] = s.rows;
      check(r1?.date === "2026-10-15" && r1.name === "ALH ASD" && r1.depositKobo === naira(150_000) && r1.totalKobo === null, "15/10/26 ALH ASD: deposit 150,000.00, total blank", r1);
      check(
        r2?.date === "2026-10-31" && r2.name === "ALH ASD" && r2.amounts.consultation === naira(12_000) && r2.amounts.lab === naira(46_500) && r2.amounts.drugs === naira(31_000) && r2.totalKobo === naira(89_500),
        "31/10/26 ALH ASD: 12,000.00 | 46,500.00 | 31,000.00, total 89,500.00",
        r2,
      );
      check(
        s.subTotal.amounts.consultation === naira(12_000) && s.subTotal.amounts.lab === naira(46_500) && s.subTotal.amounts.drugs === naira(31_000),
        "SUB TOTAL columns: 12,000.00 | 46,500.00 | 31,000.00",
        s.subTotal,
      );
      check(s.subTotal.totalKobo === naira(440_900), "SUB TOTAL: 440,900.00", s.subTotal.totalKobo);
      check(s.lessDepositKobo === naira(150_000), "LESS DEPOSIT: (150,000.00)", s.lessDepositKobo);
      check(s.amountToPayKobo === naira(290_900), "AMOUNT TO PAY: 290,900.00", s.amountToPayKobo);
      check((await accountBalanceKobo(tx, accountId)) === s.amountToPayKobo, "AMOUNT TO PAY equals the account's ledger balance");

      check(formatAmount(naira(351_400)) === "351,400.00" && formatAmount(-naira(150_000)) === "(150,000.00)" && formatAmount(5) === "0.05", "number format: separators, two decimals, brackets for negatives");
      const paperHtml = statementHtml(doc);
      for (const text of ["ALH SANI DAUDA FAMILY", `FILE:${fileNo}`, "BALS BF", "351,400.00", "150,000.00", "12,000.00", "46,500.00", "31,000.00", "89,500.00", "440,900.00", "(150,000.00)", "290,900.00", "AMOUNT TO PAY", "MANAGEMENT.", "...Hospitality in Hospital"]) {
        check(paperHtml.includes(text), `the printed statement shows "${text}"`);
      }
      check(!/₦|-\d/.test(paperHtml.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\d{4}-\d{2}-\d{2}/g, "")), "no ₦ signs or minus signs on the statement");
      const paperPages = await pdfPages("statement-paper", paperHtml);
      check(paperPages.length === 1, "the paper statement fits one A4 page", paperPages.length);

      // =====================================================================
      // E. A family statement: each member on their own rows, the sponsor's included
      // =====================================================================
      const wife = await registerPatient(tx, admin, { surname: "Dauda", firstNames: "Hauwa", label: "MRS ASD", phone: "08039876543" }, { mode: "existing", accountId });
      const son = await registerPatient(tx, admin, { surname: "Dauda", firstNames: "Musa", label: "MASTER ASD" }, { mode: "existing", accountId });
      if (!wife.ok || !son.ok) throw new Error("family members");
      await postEntries(
        tx,
        admin,
        accountId,
        [
          { patientId: fatherId, entryDate: "2026-11-03", kind: "charge", category: "consultation", description: "Review", amountKobo: naira(5_000) },
          { patientId: wife.value.patientId, entryDate: "2026-11-03", kind: "charge", category: "lab", description: "FBC", amountKobo: naira(8_000) },
          { patientId: son.value.patientId, entryDate: "2026-11-03", kind: "charge", category: "drugs", description: "Syrup", amountKobo: naira(2_500) },
        ],
        "account_page",
      );
      const fam = await getStatementDoc(tx, accountId, "2026-11-01", "2026-11-30");
      const famNames = fam?.statement.rows.map((r) => r.name) ?? [];
      check(famNames.join("|") === "ALH ASD|MASTER ASD|MRS ASD", "the family statement has a row per member under their own label, the sponsor's first", famNames);
      check(fam?.statement.opening?.totalKobo === naira(290_900), "November opens with October's amount to pay as BALS BF", fam?.statement.opening);

      // =====================================================================
      // E. The Medical Bill: frozen, revised, gated, settled
      // =====================================================================
      const admitted = await admitPatient(tx, admin, { patientId: wife.value.patientId, ward: "Maternity", bed: "3", admittedAt: "2026-11-10" });
      if (!admitted.ok) throw new Error(admitted.error);
      const admissionId = admitted.value.admissionId;
      await postEntries(
        tx,
        admin,
        accountId,
        [
          { patientId: wife.value.patientId, entryDate: "2026-11-10", kind: "charge", category: "admission", description: "Ward, 4 nights", amountKobo: naira(80_000) },
          { patientId: wife.value.patientId, entryDate: "2026-11-11", kind: "charge", category: "drugs", description: "IV fluids", amountKobo: naira(25_000) },
        ],
        "account_page",
      );
      const stayDeposit = await recordAccountPaymentAs(
        cashier,
        { accountId, patientId: wife.value.patientId, kind: "deposit", amount: "50000", payerName: "Alh Sani Dauda", paymentMode: "cash" },
        tx,
      );
      check(stayDeposit.status === 200, "a deposit during the stay is taken at the desk");
      const [tagged] = (await tx.execute(sql`SELECT count(*)::int AS n FROM account_entries WHERE admission_id = ${admissionId}`)) as unknown as { n: number }[];
      check(tagged?.n === 3, "entries posted during the stay carry its admission_id (2 charges + the deposit)", tagged);

      const bill = await prepareBill(tx, cashier, admissionId, "2026-11-14");
      if (!bill.ok) throw new Error(bill.error);
      const before = await getMedicalBillDoc(tx, bill.value.billId);
      check(before?.totalKobo === naira(105_000) && before.depositKobo === naira(50_000) && before.balanceKobo === naira(55_000), "bill: total 105,000.00, deposit 50,000.00, balance 55,000.00", before);
      const billHtml = medicalBillHtml(before!);
      for (const text of ["MEDICAL BILL", "Date of Admin", "Patient Name", `File No`, fileNo, "08039876543", "10/11/2026", "14/11/2026", "Maternity", "105,000.00", "50,000.00", "55,000.00", "Prepared By", "MGT", "Amaka Cashier", "GARDEN CITY SPECIALIST HOSPITAL", "No. 2 Sultan Road Ungwar Rimi GRA, Kaduna.", "Tel: 08072372888, 08075004800, 08023095497"]) {
        check(billHtml.includes(text), `the bill prints "${text}"`);
      }
      check(!billHtml.includes("Hajiya Management"), "no MGT name before management approves");
      const billPages = await pdfPages("medical-bill", billHtml);
      check(billPages.length === 1, "the Medical Bill is one A4 page", billPages.length);

      const blocked = await dischargeAdmission(tx, admin, admissionId);
      check(!blocked.ok && blocked.status === 409 && /not approved/.test(blocked.error), "discharge is refused while the bill is unapproved", blocked);
      const notMgt = await approveBill(tx, admin, bill.value.billId);
      check(!notMgt.ok && notMgt.status === 403, "only management approves a bill");

      // A late charge after the bill: the printed bill does not change.
      const late = await postEntries(tx, admin, accountId, [{ patientId: wife.value.patientId, entryDate: "2026-11-14", kind: "charge", category: "lab", description: "Late scan", amountKobo: naira(7_500) }], "account_page");
      const reprint = await getMedicalBillDoc(tx, bill.value.billId);
      check(JSON.stringify(reprint) === JSON.stringify(before), "a charge posted after preparing leaves the reprinted bill's figures unchanged", { before, reprint });
      const [snap] = await tx.select({ s: schema.dischargeBills.snapshot }).from(schema.dischargeBills).where(sql`${schema.dischargeBills.id} = ${bill.value.billId}`);
      const lateId = late.ok ? late.value.entryIds[0] : "";
      check(!(snap!.s as { entries: { id: string }[] }).entries.some((e) => e.id === lateId), "the late charge is not on the bill");
      const frozen = await (async () => {
        try {
          await tx.transaction(async (sp) => sp.execute(sql`UPDATE discharge_bills SET total_bill_kobo = 1, balance_kobo = 1 - deposit_kobo WHERE id = ${bill.value.billId}`));
          return "";
        } catch (e) {
          return String((e as { cause?: { message?: string } }).cause?.message ?? e);
        }
      })();
      check(frozen.includes("frozen"), "the database refuses to edit a prepared bill's figures", frozen);

      await approveBill(tx, boss, bill.value.billId);
      const stale = await dischargeAdmission(tx, admin, admissionId);
      check(!stale.ok && /revised bill/.test(stale.error), "an approved bill with a late charge still can't discharge: it needs a revised bill", stale);

      const revised = await prepareBill(tx, admin, admissionId, "2026-11-14");
      if (!revised.ok) throw new Error(revised.error);
      const revisedDoc = await getMedicalBillDoc(tx, revised.value.billId);
      check(revisedDoc?.totalKobo === naira(112_500) && revisedDoc.balanceKobo === naira(62_500), "the revised bill includes the late charge: total 112,500.00, balance 62,500.00", revisedDoc);
      const revisedHtml = medicalBillHtml(revisedDoc!);
      check(revisedHtml.includes(`REVISED — supersedes bill ${bill.value.billNo}`), `the revised bill prints "REVISED — supersedes bill ${bill.value.billNo}"`);
      const oldHtml = medicalBillHtml((await getMedicalBillDoc(tx, bill.value.billId))!);
      check(oldHtml.includes(`SUPERSEDED by bill ${revised.value.billNo}`), "reprinting the old bill marks it superseded");
      await pdfPages("medical-bill-revised", revisedHtml);

      const approved = await approveBill(tx, boss, revised.value.billId);
      check(approved.ok, "management approves the revised bill");
      const approvedHtml = medicalBillHtml((await getMedicalBillDoc(tx, revised.value.billId))!);
      check(approvedHtml.includes("Hajiya Management") && approvedHtml.includes("Dr Bello"), "the approved bill prints the preparer's and approver's names under their lines");
      fs.writeFileSync(path.join(OUT, "medical-bill-approved.html"), approvedHtml);

      // Settle at the desk: receipt + negative payment entry; balance drops by exactly what was paid.
      const balanceBefore = await accountBalanceKobo(tx, accountId);
      const settled = await settleBillAs(cashier, { billId: revised.value.billId, payerName: "Alh Sani Dauda", paymentMode: "cash" }, tx);
      check(settled.ok && settled.value.paidKobo === naira(62_500) && Boolean(settled.value.receiptId), "settling takes 62,500.00 at the desk with a receipt", settled);
      if (settled.ok && settled.value.receiptId) {
        const [pay] = await tx.select().from(schema.accountEntries).where(sql`${schema.accountEntries.receiptId} = ${settled.value.receiptId}`);
        check(pay?.kind === "payment" && pay.amountKobo === -naira(62_500) && pay.admissionId === admissionId, "a negative payment entry is linked to the receipt and the stay", pay);
        const [rcpt] = await tx.select().from(schema.receipts).where(sql`${schema.receipts.id} = ${settled.value.receiptId}`);
        check(rcpt?.totalKobo === naira(62_500), "the receipt is for 62,500.00");
      }
      check((await accountBalanceKobo(tx, accountId)) === balanceBefore - naira(62_500), "the account balance drops by exactly the amount paid");
      const [stay] = await tx.select().from(schema.admissions).where(sql`${schema.admissions.id} = ${admissionId}`);
      const [billRow] = await tx.select().from(schema.dischargeBills).where(sql`${schema.dischargeBills.id} = ${revised.value.billId}`);
      const [w] = await tx.select({ status: schema.patients.status }).from(schema.patients).where(sql`${schema.patients.id} = ${wife.value.patientId}`);
      check(billRow?.status === "settled" && stay?.status === "discharged" && stay.dischargedAt === "2026-11-14" && w?.status === "Discharged", "the bill is settled and the stay closes as discharged", { bill: billRow?.status, stay });

      // With the approval gate off, a bill is approved as it is prepared.
      await tx.execute(sql`UPDATE billing_settings SET bill_approval_required = false`);
      const sonStay = await admitPatient(tx, admin, { patientId: son.value.patientId, ward: "Paediatrics", admittedAt: "2026-11-20" });
      if (!sonStay.ok) throw new Error(sonStay.error);
      const sonBill = await prepareBill(tx, admin, sonStay.value.admissionId, "2026-11-21");
      const [sb] = sonBill.ok ? await tx.select({ status: schema.dischargeBills.status }).from(schema.dischargeBills).where(sql`${schema.dischargeBills.id} = ${sonBill.value.billId}`) : [];
      check(sb?.status === "approved", "with the approval setting off, a prepared bill is approved at once");
      const sonOut = await dischargeAdmission(tx, admin, sonStay.value.admissionId);
      check(sonOut.ok, "...and the patient can be discharged", sonOut);

      // =====================================================================
      // E. A long statement paginates: header on every page, totals on the last only
      // =====================================================================
      const busy = await registerPatient(tx, admin, { surname: "Long", firstNames: "Stay", label: "LONG" }, { mode: "new", account: { type: "individual", hospitalNo: `T30L-${randomUUID().slice(0, 6)}` } });
      if (!busy.ok) throw new Error(busy.error);
      const many = Array.from({ length: 90 }, (_, i) => {
        const day = new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10);
        return { patientId: busy.value.patientId, entryDate: day, kind: "charge" as const, category: (["consultation", "lab", "drugs"] as const)[i % 3], description: "x", amountKobo: naira(1_000 + i) };
      });
      await postEntries(tx, admin, busy.value.accountId, many, "account_page");
      const longDoc = await getStatementDoc(tx, busy.value.accountId, "2026-07-01", "2026-09-30");
      const pages = await pdfPages("statement-long", statementHtml(longDoc!));
      check(pages.length >= 2, `a 90-row statement paginates (${pages.length} pages)`, pages.length);
      check(pages.every((p) => p.includes(`FILE:${longDoc!.hospitalNo}`) && /DATE\s+NAME\s+CONS\s+LAB\s+DRUGS\s+DEPOSIT\s+TOTAL/.test(p)), "every page repeats the header, file number and column headings");
      check(pages.slice(0, -1).every((p) => !p.includes("AMOUNT TO PAY") && !p.includes("SUB TOTAL")), "no totals before the last page");
      check(pages[pages.length - 1]!.includes("AMOUNT TO PAY") && pages[pages.length - 1]!.includes("MANAGEMENT."), "totals and the signature on the last page");

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  check(String(d).includes("receipt_no_seq") && !String(d).includes("test30"), "rolled back: real receipt numbering restored", d);
  await conn.end();
  console.log(`\nRendered documents: ${OUT}`);
  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll Step 30 checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
