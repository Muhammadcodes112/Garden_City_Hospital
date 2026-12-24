/**
 * Step 31: Billing as a payment arrangement, the billing desk, the payment
 * receipt and the payment history, end to end against the real database,
 * with nothing left behind.
 *
 *   npm run test:step31
 *
 * Walks every check the step was specified with (section F), plus the rules
 * around them. Everything runs in ONE transaction that is always rolled back;
 * receipt numbers come from a throwaway sequence. Adds columns inside the
 * transaction and holds locks on patients/accounts/receipts until the
 * rollback, so run it when the desk is quiet.
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { step31Up } from "./step31-billing";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import {
  accountBalanceKobo,
  billingApprovalError,
  changeAccountArrangement,
  getAccountPayments,
  getLedger,
  postEntries,
  registerPatient,
  searchAccounts,
  unpaidCharges,
} from "../src/lib/accounts";
import { buildShiftReport, issueReceiptAs, postSaleToAccountAs, recordAccountPaymentAs, voidReceiptAs } from "../src/lib/cashier-service";
import { loadReceiptDocument } from "../src/lib/receipt-document";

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
const tag = () => randomUUID().slice(0, 6).toUpperCase();

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const conn = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  const db = drizzle(conn, { schema });

  try {
    await db.transaction(async (tx) => {
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      await step31Up(pgTx);
      await step33Up(pgTx); // a receipt void also reverses its stock (Step 33)
      await step34Up(pgTx);
      await tx.execute(sql`CREATE SEQUENCE test31_receipt_no_seq START 9800001`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test31_receipt_no_seq')`);
      await tx.execute(sql`UPDATE billing_settings SET billing_requires_approval = false, itemise_payment_receipt = false`);

      const mk = async <R extends "cashier" | "reception" | "super_admin">(role: R, name: string) => {
        const id = `test31-${role}-${randomUUID()}`;
        await tx.insert(schema.user).values({ id, name, email: `${id}@test.invalid`, role });
        return { id, name, role };
      };
      const cashier = await mk("cashier", "Amaka Cashier");
      const admin = await mk("reception", "Front Desk Attendant");
      const boss = await mk("super_admin", "Hajiya Management");
      await tx.insert(schema.cashierShifts).values({ cashierId: cashier.id, cashierName: "Amaka", openingFloatKobo: 0 });

      /** A family on Billing: the father holds it, his child is a member. */
      async function billingFamily(childFirstName: string) {
        const father = await registerPatient(
          tx,
          admin,
          { surname: `Bello${tag()}`, firstNames: "Musa" },
          { mode: "new", account: { type: "family", hospitalNo: `T31-${tag()}`, arrangement: "billing" } },
        );
        if (!father.ok) throw new Error(father.error);
        const child = await registerPatient(tx, admin, { surname: "Bello", firstNames: childFirstName }, { mode: "existing", accountId: father.value.accountId });
        if (!child.ok) throw new Error(child.error);
        return { accountId: father.value.accountId, hospitalNo: father.value.hospitalNo, fatherId: father.value.patientId, childId: child.value.patientId };
      }
      const charge = (patientId: string, amount: string, actor = cashier) =>
        postSaleToAccountAs(actor, { patientId, lines: [{ serviceId: null, qty: 1, amount, description: "Ward fee" }] }, tx);
      const pay = (accountId: string, amount: string, patientId: string | null = null, actor = cashier) =>
        recordAccountPaymentAs(actor, { accountId, patientId, kind: "payment", amount, payerName: "Musa Bello", paymentMode: "cash" }, tx);

      // =====================================================================
      // 1. Billing patient: ₦50,000 of charges, pays ₦20,000
      // =====================================================================
      const childName = `Zainab${tag()}`;
      const fam = await billingFamily(childName);
      const [acc] = await tx.select().from(schema.accounts).where(eq(schema.accounts.id, fam.accountId));
      check(acc!.paymentArrangement === "billing" && acc!.scheme === null, "registered as Billing: arrangement 'billing', no scheme", acc);
      const posted = await charge(fam.childId, "50000");
      check(posted.status === 200, "₦50,000 of charges posted to the Billing account", posted.body);
      const paid = await pay(fam.accountId, "20000", fam.childId);
      if (paid.status !== 200) throw new Error(`payment failed: ${JSON.stringify(paid.body)}`);
      check((await accountBalanceKobo(tx, fam.accountId)) === naira(30_000), "after paying ₦20,000 the balance is ₦30,000");
      const [entry] = await tx.select().from(schema.accountEntries).where(eq(schema.accountEntries.receiptId, paid.body.receiptId));
      check(entry?.kind === "payment" && entry.amountKobo === -naira(20_000), "a negative 'payment' entry linked to the receipt", entry);
      check(entry?.balanceBeforeKobo === naira(50_000), "the payment froze the ₦50,000 it found as the Previous Balance", entry?.balanceBeforeKobo);
      const doc = await loadReceiptDocument(tx, paid.body.receiptId, null);
      const html = doc?.html ?? "";
      check(html.includes("PAYMENT ON ACCOUNT"), "the slip is headed PAYMENT ON ACCOUNT");
      check(html.includes("50,000.00") && html.includes("20,000.00") && html.includes("30,000.00"), "the slip prints 50,000.00 / 20,000.00 / 30,000.00");
      check(html.includes("Previous Balance") && html.includes("Amount Paid") && html.includes("Balance Carried Forward"), "...labelled Previous Balance, Amount Paid, Balance Carried Forward");
      check(html.includes(fam.hospitalNo) && html.includes(acc!.displayName) && html.includes(`${childName} Bello`), "...with the account's name and number and the member it was for");
      check(html.includes("TWENTY THOUSAND NAIRA ONLY") && html.includes(paid.body.receiptNo) && html.includes("Cashier: Amaka"), "...the amount in words, the receipt number and the cashier");
      check(doc?.accountId === fam.accountId, "the account's receipt route serves it (it belongs to this account)");

      // A reprint keeps the number, says REPRINT with the time, and issues nothing new.
      const [p1] = await tx.insert(schema.receiptPrints).values({ receiptId: paid.body.receiptId, printedBy: cashier.id }).returning();
      const [p2] = await tx.insert(schema.receiptPrints).values({ receiptId: paid.body.receiptId, printedBy: admin.id, printedAt: new Date(Date.now() + 60_000) }).returning();
      const first = (await loadReceiptDocument(tx, paid.body.receiptId, p1!.id))!.html;
      const again = (await loadReceiptDocument(tx, paid.body.receiptId, p2!.id))!.html;
      check(!first.includes("REPRINT") && again.includes("REPRINT ·") && again.includes(paid.body.receiptNo), "the second print is marked REPRINT with its time, same number");
      const [{ n: receiptsNow }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM receipts WHERE receipt_no >= 9800001`)) as unknown as { n: number }[];
      check(receiptsNow === 1, "reprinting issued no new receipt number", receiptsNow);

      // Itemised slip (setting, default off) lists the charge the payment settled.
      await tx.execute(sql`UPDATE billing_settings SET itemise_payment_receipt = true`);
      const itemised = (await loadReceiptDocument(tx, paid.body.receiptId, null))!.html;
      check(itemised.includes("Charge settled") && itemised.includes("Ward fee"), "with 'Itemise charges on payment receipt' on, the slip lists the charges it settled");
      await tx.execute(sql`UPDATE billing_settings SET itemise_payment_receipt = false`);

      // =====================================================================
      // 2. Overpayment leaves credit, which absorbs the next charge
      // =====================================================================
      const fam2 = await billingFamily(`Hauwa${tag()}`);
      await charge(fam2.fatherId, "50000");
      const over = await pay(fam2.accountId, "60000");
      check(over.status === 200, "₦60,000 accepted against a ₦50,000 balance (not capped)", over.body);
      check((await accountBalanceKobo(tx, fam2.accountId)) === -naira(10_000), "...leaving ₦10,000 in credit");
      await charge(fam2.fatherId, "4000");
      check((await accountBalanceKobo(tx, fam2.accountId)) === -naira(6_000), "the next ₦4,000 charge reduces the credit to ₦6,000, no payment needed");
      check(unpaidCharges(await getLedger(tx, fam2.accountId)).length === 0, "...and nothing shows as unpaid");
      if (over.status === 200) {
        const overDoc = (await loadReceiptDocument(tx, over.body.receiptId, null))!.html;
        check(overDoc.includes("(10,000.00)"), "the overpayment's slip carries forward (10,000.00): credit in brackets");
      }
      check((await pay(fam2.accountId, "0.50")).status === 400, "a payment under ₦1 is refused");

      // =====================================================================
      // 3. A child's first name finds the father's account
      // =====================================================================
      const found = await searchAccounts(tx, childName);
      check(found.length === 1 && found[0]!.id === fam.accountId && found[0]!.displayName === acc!.displayName, "searching the child's first name finds the father's account", found);
      check(found[0]?.members.some((m) => m.isHolder && m.name.startsWith("Musa")) === true && found[0]?.balanceKobo === naira(30_000), "...listing its members (sponsor first) and its balance");

      // =====================================================================
      // 4. Shift report: ₦5,000 cash sale + ₦50,000 charge + ₦20,000 payment = ₦25,000 expected cash
      // =====================================================================
      const desk = await mk("cashier", "Shift Test Cashier");
      const [shift] = await tx.insert(schema.cashierShifts).values({ cashierId: desk.id, cashierName: "Shift Test", openingFloatKobo: 0 }).returning();
      const fam3 = await billingFamily(`Amina${tag()}`);
      const sale = await issueReceiptAs(
        desk,
        { patientId: null, payerName: "Walk-in", paymentMode: "cash", scheme: "self_paying", lines: [{ serviceId: null, qty: 1, amount: "5000", description: "Consultation" }] },
        tx,
      );
      const owed = await charge(fam3.childId, "50000", desk);
      const settle = await pay(fam3.accountId, "20000", null, desk);
      check(sale.status === 200 && owed.status === 200 && settle.status === 200, "shift: a ₦5,000 cash sale, a ₦50,000 charge and a ₦20,000 billing payment");
      const report = (await buildShiftReport(tx, shift!.id))!;
      check(report.cash.expectedCashKobo === naira(25_000), `expected cash is exactly ₦25,000 (got ${report.cash.expectedCashKobo / 100})`, report.cash);
      check(report.cash.cashTakenKobo === naira(25_000) && report.byMode.cash.totalKobo === naira(25_000), "...the charge is not cash; the payment is");
      check(report.postedToAccounts?.totalKobo === naira(50_000), "the ₦50,000 charge is reported apart, as posted to accounts", report.postedToAccounts);
      check(report.byCategory.some((c) => c.category === "Payments on account" && c.totalKobo === naira(20_000)), "the payment shows as 'Payments on account', not as a service sold", report.byCategory);

      // =====================================================================
      // 5. A dependant has no balance of their own
      // =====================================================================
      const childPayments = await getAccountPayments(tx, fam.accountId, { patientId: fam.childId });
      const fatherPayments = await getAccountPayments(tx, fam.accountId, { patientId: fam.fatherId });
      check(childPayments.length === 1 && childPayments[0]!.amountKobo === naira(20_000) && fatherPayments.length === 0, "a member's Payments tab shows only the payments attributed to them");
      const [childRow] = await tx.select({ accountId: schema.patients.accountId }).from(schema.patients).where(eq(schema.patients.id, fam.childId));
      check(childRow!.accountId === fam.accountId && acc!.holderPatientId === fam.fatherId, "the balance is the account's: the child is a member, the father the sponsor");

      // =====================================================================
      // 6. Voiding a payment restores the balance; the receipt stays, VOIDED, same number
      // =====================================================================
      const voided = await voidReceiptAs(cashier, paid.body.receiptId, "Wrong account", tx);
      check(voided.status === 200, "the cashier voids their payment receipt", voided.body);
      check((await accountBalanceKobo(tx, fam.accountId)) === naira(50_000), "voiding the ₦20,000 payment restores the ₦50,000 balance");
      const [r] = await tx.select().from(schema.receipts).where(eq(schema.receipts.id, paid.body.receiptId));
      const history = await getAccountPayments(tx, fam.accountId);
      check(
        r?.status === "voided" && history[0]?.voided === true && history[0]?.receiptNo === paid.body.receiptNo && history[0]?.runningKobo === null,
        "the receipt stays in the history as VOIDED with its original number",
        history[0],
      );
      check((await loadReceiptDocument(tx, paid.body.receiptId, null))!.html.includes("VOIDED"), "...and prints as VOIDED");

      // =====================================================================
      // Rules around it
      // =====================================================================
      const cashPatient = await registerPatient(tx, admin, { surname: "Cash", firstNames: "Only" }, { mode: "new", account: { type: "individual", hospitalNo: `T31C-${tag()}` } });
      if (!cashPatient.ok) throw new Error(cashPatient.error);
      const [cashAcc] = await tx.select().from(schema.accounts).where(eq(schema.accounts.id, cashPatient.value.accountId));
      check(cashAcc!.paymentArrangement === "cash", "a new account defaults to Cash");
      const refused = await charge(cashPatient.value.patientId, "1000");
      check(refused.status === 400, "a Cash patient's sale can't be posted to their account", refused.body);

      // An NHIS patient's uncovered portion stays on the account.
      const nhis = await registerPatient(
        tx,
        admin,
        { surname: "Nhis", firstNames: "Covered", scheme: "nhis", schemeNumber: "NH-31" },
        { mode: "new", account: { type: "individual", hospitalNo: `T31N-${tag()}`, arrangement: "nhis" } },
      );
      if (!nhis.ok) throw new Error(nhis.error);
      const portion = await issueReceiptAs(
        cashier,
        {
          patientId: nhis.value.patientId,
          payerName: "Covered Nhis",
          paymentMode: "cash",
          scheme: "nhis",
          patientPortionToAccount: true,
          lines: [{ serviceId: null, qty: 1, amount: "10000", paid: "2000", description: "Scan" }],
        },
        tx,
      );
      check(portion.status === 200 && "onAccountKobo" in portion.body && portion.body.onAccountKobo === naira(2_000), "NHIS: the ₦2,000 patient portion goes on the account", portion.body);
      if (portion.status === 200) {
        const [nr] = await tx.select().from(schema.receipts).where(eq(schema.receipts.id, portion.body.receiptId));
        const [line] = await tx.select().from(schema.receiptLines).where(eq(schema.receiptLines.receiptId, portion.body.receiptId));
        check(nr!.totalKobo === 0 && line!.coveredKobo === naira(8_000) && line!.paidKobo === 0, "...the receipt takes no cash and records the ₦8,000 the scheme covers", { nr, line });
      }
      check((await accountBalanceKobo(tx, nhis.value.accountId)) === naira(2_000), "...and the account owes ₦2,000");

      // Billing requires approval (off by default).
      check((await billingApprovalError(tx, admin, "billing")) === null, "by default any attendant can set Billing");
      await tx.execute(sql`UPDATE billing_settings SET billing_requires_approval = true`);
      check((await billingApprovalError(tx, admin, "billing")) !== null && (await billingApprovalError(tx, boss, "billing")) === null, "with 'Billing requires approval' on, only a super admin can");
      const byAdmin = await changeAccountArrangement(tx, admin, cashPatient.value.accountId, { arrangement: "billing", allowBillingBalance: true, reason: "Agreed with family" });
      check(!byAdmin.ok && byAdmin.status === 403, "...an admin can't switch an account to Billing", byAdmin);
      await tx.execute(sql`UPDATE billing_settings SET billing_requires_approval = false`);

      // Changing away from Billing with a balance warns, never blocks, and is logged with the reason.
      const noReason = await changeAccountArrangement(tx, admin, fam.accountId, { arrangement: "cash", allowBillingBalance: true, reason: "" });
      check(!noReason.ok, "changing an arrangement needs a reason");
      const switched = await changeAccountArrangement(tx, admin, fam.accountId, { arrangement: "cash", allowBillingBalance: true, reason: "Family now pays each visit" });
      check(switched.ok && switched.value.warning !== null, "leaving Billing with ₦50,000 outstanding warns but goes through", switched);
      check((await accountBalanceKobo(tx, fam.accountId)) === naira(50_000), "...and the balance stays on the ledger");
      const [log] = (await tx.execute(
        sql`SELECT metadata FROM activity_events WHERE action = 'account.arrangement_changed' AND target_id = ${fam.accountId} ORDER BY occurred_at DESC LIMIT 1`,
      )) as unknown as { metadata: { reason: string; from: string; to: string } }[];
      check(log?.metadata.reason === "Family now pays each visit" && log.metadata.from === "billing" && log.metadata.to === "cash", "...logged with the reason", log);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  check(String(d).includes("receipt_no_seq") && !String(d).includes("test31"), "rolled back: real receipt numbering restored", d);
  await conn.end();
  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll Step 31 checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
