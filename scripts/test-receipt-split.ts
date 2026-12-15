/**
 * Step 26: covered / paid split, end to end against the real database, with
 * nothing left behind.
 *
 *   npm run test:receipt-split
 *
 * Issues a fully covered NHIS sale, a part-paid NHIS sale and a self-paying
 * sale through the real issue code, closes the shift through the real close
 * code, and asserts the drawer expects only the cash patients paid.
 *
 * Receipts and shifts can never be deleted, so everything runs inside ONE
 * transaction that is always rolled back. Receipt numbers come from a
 * sequence, and nextval() is not undone by a rollback, so the test also
 * points receipt_no at a throwaway sequence inside that same transaction:
 * no real receipt number is used up. That ALTER locks the receipts table
 * until the rollback (a few seconds), so run it when the desk is quiet.
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { step31Up } from "./step31-billing";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import * as schema from "../src/db/schema";
import { closeShiftAs, issueReceiptAs } from "../src/lib/cashier-service";
import { registerPatient } from "../src/lib/accounts";
import { receiptPdfHtml } from "../src/lib/pdf-templates/receipt";

let failed = 0;
function check(condition: boolean, message: string, detail?: unknown) {
  if (condition) console.log(`✓ PASS: ${message}`);
  else {
    failed++;
    console.error(`❌ FAIL: ${message}`, detail ?? "");
  }
}

class Rollback extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const conn = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30 });
  const db = drizzle(conn, { schema });

  try {
    await db.transaction(async (tx) => {
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      await step31Up(pgTx);
      await step33Up(pgTx);
      await step34Up(pgTx);
      await tx.execute(sql`CREATE SEQUENCE test_split_receipt_no_seq START 9900001`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test_split_receipt_no_seq')`);

      const cashierId = `test-split-${randomUUID()}`;
      await tx.insert(schema.user).values({ id: cashierId, name: "Split Test Cashier", email: `${cashierId}@test.invalid`, role: "cashier" });
      const actor = { id: cashierId, name: "Split Test Cashier", role: "cashier" as const };

      // Every patient is registered on an account (Step 29).
      const registered = await registerPatient(
        tx,
        actor,
        { surname: "Test", firstNames: "Nhis", scheme: "nhis", schemeNumber: "12345678" },
        { mode: "new", account: { type: "individual", hospitalNo: `TEST-${randomUUID().slice(0, 8)}`, arrangement: "nhis" } },
      );
      if (!registered.ok) throw new Error(registered.error);
      const nhis = { id: registered.value.patientId };

      const FLOAT = 5_000_00;
      await tx.insert(schema.cashierShifts).values({ cashierId, cashierName: "Split Test", openingFloatKobo: FLOAT });

      const line = (amount: string, paid?: string) => ({ serviceId: null, qty: 1, amount, paid, description: "Amoxicillin 500mg" });
      const nhisSale = (lines: ReturnType<typeof line>[]) => ({
        patientId: nhis!.id,
        payerName: "Nhis Test",
        paymentMode: "cash",
        scheme: "nhis",
        lines,
      });

      // --- Refusals first: nothing is written for these -------------------------
      const over = await issueReceiptAs(actor, nhisSale([line("1800", "2000")]), tx);
      check(over.status === 400, "₦2,000 typed on a ₦1,800 line is refused", over.body);
      const zero = await issueReceiptAs(actor, nhisSale([line("0")]), tx);
      check(zero.status === 400, "a covered line with no value is refused", zero.body);

      // --- The three sales -------------------------------------------------------
      const covered = await issueReceiptAs(actor, nhisSale([line("1800")]), tx);
      const part = await issueReceiptAs(actor, nhisSale([line("1800", "500")]), tx);
      const self = await issueReceiptAs(
        actor,
        { patientId: null, payerName: "Walk In", paymentMode: "cash", scheme: "self_paying", lines: [line("2000")] },
        tx,
      );
      check(covered.status === 200 && part.status === 200 && self.status === 200, "all three sales issue", { covered, part, self });
      if (covered.status !== 200 || part.status !== 200 || self.status !== 200) throw new Rollback();

      const linesOf = async (receiptId: string) =>
        tx
          .select({ total: schema.receiptLines.lineTotalKobo, covered: schema.receiptLines.coveredKobo, paid: schema.receiptLines.paidKobo })
          .from(schema.receiptLines)
          .where(sql`${schema.receiptLines.receiptId} = ${receiptId}`);
      const receiptOf = async (receiptId: string) =>
        (await tx.select().from(schema.receipts).where(sql`${schema.receipts.id} = ${receiptId}`))[0]!;

      const [p] = await linesOf(part.body.receiptId);
      check(p?.total === 180000 && p?.covered === 130000 && p?.paid === 50000, "part-paid line stores 180000 / 130000 / 50000", p);
      const [c] = await linesOf(covered.body.receiptId);
      check(c?.total === 180000 && c?.covered === 180000 && c?.paid === 0, "fully covered line stores 180000 / 180000 / 0", c);
      const [s] = await linesOf(self.body.receiptId);
      check(s?.total === 200000 && s?.covered === 0 && s?.paid === 200000, "self-paying line stores 200000 / 0 / 200000", s);

      const partR = await receiptOf(part.body.receiptId);
      check(partR.totalKobo === 50000 && partR.amountInWords === "FIVE HUNDRED NAIRA ONLY", "part-paid receipt records ₦500 received", partR.amountInWords);
      check(partR.scheme === "nhis" && partR.schemeNumber === "12345678", "receipt snapshots the scheme and enrollee number");
      const coveredR = await receiptOf(covered.body.receiptId);
      check(coveredR.totalKobo === 0 && coveredR.amountInWords === "ZERO NAIRA ONLY", "fully covered receipt is a ₦0 receipt, ZERO NAIRA ONLY");

      // --- Printed receipts -------------------------------------------------------
      const print = (r: typeof partR, value: number, cov: number) =>
        receiptPdfHtml({
          ...r,
          issuedByName: "Split Test",
          lines: [{ description: "Amoxicillin 500mg", qty: 1 }],
          voidedByName: null,
          copy: 1,
          scheme: { label: "NHIS", schemeNumber: r.schemeNumber, numberLabel: "enrollee", valueKobo: value, coveredKobo: cov },
        });
      const partHtml = print(partR, 180000, 130000);
      check(
        partHtml.includes("FIVE HUNDRED NAIRA ONLY") &&
          partHtml.includes("Value of services:") &&
          partHtml.includes("₦1,800") &&
          partHtml.includes("Covered by NHIS (enrollee 12345678):") &&
          partHtml.includes("₦1,300"),
        "part-paid receipt prints ₦500 received, value ₦1,800 and ₦1,300 covered with the enrollee number",
      );
      const zeroHtml = print(coveredR, 180000, 180000);
      check(
        zeroHtml.includes("ZERO NAIRA ONLY") && zeroHtml.includes("None: covered dispensing, nothing to pay") && zeroHtml.includes("Value of services:"),
        "₦0 receipt prints ZERO NAIRA ONLY and says it is a covered dispensing",
      );

      // --- The CHECK constraint ---------------------------------------------------
      let constraint = "";
      try {
        await tx.transaction(async (sp) => {
          await sp.insert(schema.receiptLines).values({
            receiptId: part.body.receiptId,
            description: "hand-crafted",
            qty: 1,
            unitPriceKobo: 180000,
            lineTotalKobo: 180000,
            coveredKobo: 100000,
            paidKobo: 50000,
          });
        });
      } catch (e) {
        const err = e as { cause?: { constraint_name?: string }; constraint_name?: string };
        constraint = err.cause?.constraint_name ?? err.constraint_name ?? String(e);
      }
      check(constraint === "receipt_lines_split_check", "CHECK rejects a row where covered + paid ≠ line total", constraint);

      // --- Close the shift --------------------------------------------------------
      const CASH_PAID = 50000 + 200000; // the part-paid ₦500 + the self-paying ₦2,000
      const closed = await closeShiftAs(actor, { counted: String((FLOAT + CASH_PAID) / 100) }, tx);
      check(closed.status === 200, "shift closes with the drawer counted at float + cash paid", closed.body);
      if (closed.status === 200) {
        const r = closed.body.snapshot;
        check(r.cash.cashTakenKobo === CASH_PAID, "cash taken counts only the cash patients paid (₦2,500)", r.cash.cashTakenKobo);
        check(r.cash.expectedCashKobo === FLOAT + CASH_PAID, "expected cash = float + cash paid, no covered amounts", r.cash.expectedCashKobo);
        check(r.cash.varianceKobo === 0, "drawer balances");
        check(r.byMode.cash.count === 2, "the ₦0 receipt is not counted as a cash payment", r.byMode.cash);
        const nhisDue = r.receivable?.find((x) => x.label === "NHIS");
        check(nhisDue?.coveredKobo === 180000 + 130000 && nhisDue?.receiptCount === 2, "receivable from NHIS = ₦1,800 + ₦1,300", r.receivable);
        check(r.totals.issuedKobo === CASH_PAID, "taken from patients = ₦2,500", r.totals.issuedKobo);
      }

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  // Nothing survived the rollback.
  const [{ n }] = await conn`SELECT count(*)::int AS n FROM receipts WHERE receipt_no >= 9900001`;
  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  check(n === 0 && String(d).includes("receipt_no_seq") && !String(d).includes("test_split"), "rolled back: no test receipts, real numbering restored", { n, d });
  await conn.end();

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll receipt split checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
