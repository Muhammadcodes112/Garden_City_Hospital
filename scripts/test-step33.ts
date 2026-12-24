/**
 * Step 33: pharmacy stock, end to end against the real database, with
 * nothing left behind.
 *
 *   npm run test:step33
 *
 * Walks every check the step was specified with (section G). The desk sale
 * and its void run AS the restricted cashier_app role, so the cashier path is
 * proven to work without ever being able to read unit_cost_kobo. Everything
 * runs in ONE transaction that is always rolled back; receipt numbers come
 * from a throwaway sequence. Adds columns inside the transaction and holds
 * locks until the rollback, so run it when the desk and pharmacy are quiet.
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import { registerPatient } from "../src/lib/accounts";
import { issueReceiptAs, voidReceiptAs } from "../src/lib/cashier-service";
import {
  dispensePrescription,
  dispenseStock,
  getDispenseQueue,
  getStockOverview,
  onHandByDrug,
  receiveStock,
  recordStockTake,
  stockAlerts,
  writeOffExpired,
} from "../src/lib/stock";

let failed = 0;
function check(condition: boolean, message: string, detail?: unknown) {
  if (condition) console.log(`✓ PASS: ${message}`);
  else {
    failed++;
    console.error(`❌ FAIL: ${message}`, detail ?? "");
  }
}

class Rollback extends Error {}
const tag = () => randomUUID().slice(0, 6).toUpperCase();
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const conn = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  const db = drizzle(conn, { schema });

  try {
    await db.transaction(async (tx) => {
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      // Postgres can't use an enum value in the transaction that adds it, and the
      // activity log records the actor's role. Until the migration has committed
      // 'pharmacist', the pharmacy's own work is done here as a super admin; the
      // pharmacist-only refusals below write nothing, so they use the real role.
      const [{ committed }] = (await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM pg_enum WHERE enumlabel = 'pharmacist') AS committed`)) as unknown as { committed: boolean }[];
      await step33Up(pgTx);
      await step34Up(pgTx);
      await tx.execute(sql`CREATE SEQUENCE test33_receipt_no_seq START 9900501`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test33_receipt_no_seq')`);

      // The 'pharmacist' enum value can't be used in the transaction that adds it,
      // so the pharmacist's user row is an admin; the code checks the actor's role.
      const mk = async (dbRole: "cashier" | "pharmacist" | "super_admin", name: string) => {
        const id = `test33-${dbRole}-${randomUUID()}`;
        await tx.insert(schema.user).values({ id, name, email: `${id}@test.invalid`, role: dbRole });
        return id;
      };
      const cashier = { id: await mk("cashier", "Desk Cashier"), name: "Desk Cashier", role: "cashier" as const };
      const pharmacistId = await mk("pharmacist", "Pharm Bisi");
      const asPharmacist = { id: pharmacistId, name: "Pharm Bisi", role: "pharmacist" as const };
      const pharmacist = committed ? asPharmacist : { ...asPharmacist, role: "super_admin" as const };
      if (!committed) console.log("(the pharmacist role isn't migrated yet: the pharmacy's work runs as a super admin)");
      const boss = { id: await mk("super_admin", "Hajiya Management"), name: "Hajiya Management", role: "super_admin" as const };
      await tx.insert(schema.cashierShifts).values({ cashierId: cashier.id, cashierName: "Desk", openingFloatKobo: 0 });

      const drug = async (name: string, unit: "tablet" | "bottle", packSize: number) => {
        const [d] = await tx
          .insert(schema.inventoryItems)
          .values({ name: `${name} T33-${tag()}`, strength: "500mg", unit: "Tablet", unitPrice: 20, dispenseUnit: unit, packSize, reorderLevel: 50 })
          .returning({ id: schema.inventoryItems.id });
        return d!.id;
      };
      const onHand = async (drugId: string) => (await onHandByDrug(tx, [drugId])).get(drugId) ?? 0;
      const batchLeft = async (batchId: string) => {
        const [r] = (await tx.execute(sql`SELECT coalesce(sum(quantity) FILTER (WHERE voided_at IS NULL), 0)::int AS n FROM stock_movements WHERE batch_id = ${batchId}`)) as unknown as { n: number }[];
        return r!.n;
      };

      // =====================================================================
      // 1. Receiving 2 packs of 100 paracetamol gives 200 tablets
      // =====================================================================
      const para = await drug("Paracetamol", "tablet", 100);
      const got = await receiveStock(tx, pharmacist, { drugId: para, batchNo: "PCM-A", expiryDate: dayOffset(300), packs: 2, unitCostKobo: 500, supplier: "Emzor", invoiceNo: "INV-1" });
      check(got.ok && got.value.units === 200 && (await onHand(para)) === 200, "receiving 2 packs of 100 paracetamol gives 200 tablets, not 2", got);
      const [batch] = got.ok ? await tx.select().from(schema.stockBatches).where(eq(schema.stockBatches.id, got.value.batchId)) : [];
      check(batch?.quantityReceived === 200 && batch.unitCostKobo === 500, "the batch records 200 received at ₦5.00 per tablet (cost, not price)");
      const [purchase] = batch ? await tx.select().from(schema.expenses).where(eq(schema.expenses.stockBatchId, batch.id)) : [];
      check(purchase?.category === "drug_purchase" && purchase.amountKobo === 200 * 500 && purchase.payee === "Emzor" && purchase.reference === "INV-1", "receiving it posts a ₦1,000 drug-purchase expense linked to the batch (Step 34)", purchase);

      // =====================================================================
      // 2. Selling 18 at the desk leaves 182 (as the cashier role)
      // =====================================================================
      // A second, earlier-expiring batch on another drug shows FEFO and the split.
      const amox = await drug("Amoxicillin", "tablet", 10);
      const early = await receiveStock(tx, pharmacist, { drugId: amox, batchNo: "AMX-EARLY", expiryDate: dayOffset(40), packs: 1, unitCostKobo: 900 });
      const late = await receiveStock(tx, pharmacist, { drugId: amox, batchNo: "AMX-LATE", expiryDate: dayOffset(400), packs: 10, unitCostKobo: 800 });
      if (!early.ok || !late.ok) throw new Error("receiving amoxicillin failed");

      // Become the cashier's restricted database role for the sale and the void.
      await tx.execute(sql`GRANT cashier_app TO CURRENT_USER WITH SET TRUE`);
      await tx.execute(sql`GRANT USAGE ON SEQUENCE test33_receipt_no_seq TO cashier_app`);
      await tx.execute(sql`SET LOCAL ROLE cashier_app`);
      const sale = (lines: { drugId: string; qty: number }[]) =>
        issueReceiptAs(
          cashier,
          {
            patientId: null,
            payerName: "Walk-in",
            paymentMode: "cash",
            scheme: "self_paying",
            lines: lines.map((l) => ({ serviceId: null, qty: l.qty, amount: "20", description: "Drug", drugId: l.drugId })),
          },
          tx,
        );
      const s18 = await sale([{ drugId: para, qty: 18 }]);
      check(s18.status === 200, "the cashier sells 18 paracetamol (working as the restricted cashier role)", s18.body);
      check((await onHand(para)) === 182, "18 dispensed leaves 182");
      check(JSON.stringify(s18.body).match(/cost/i) === null, "the sale's response carries no cost figure", s18.body);

      // =====================================================================
      // 3. 30 needed, 10 in the nearest-expiry batch: 10 + 20, two movements
      // =====================================================================
      const s30 = await sale([{ drugId: amox, qty: 30 }]);
      if (s30.status !== 200) throw new Error(`sale of 30 failed: ${JSON.stringify(s30.body)}`);
      const moves = await tx
        .select({ batchId: schema.stockMovements.batchId, quantity: schema.stockMovements.quantity })
        .from(schema.stockMovements)
        .where(eq(schema.stockMovements.receiptId, s30.body.receiptId));
      const fromEarly = moves.find((m) => m.batchId === early.value.batchId);
      const fromLate = moves.find((m) => m.batchId === late.value.batchId);
      check(moves.length === 2 && fromEarly?.quantity === -10 && fromLate?.quantity === -20, "30 units: 10 from the batch expiring first, 20 from the next, as two movements", moves);

      // The cashier role can't read what was paid.
      const blocked = await tx
        .transaction(async (sp) => {
          await sp.execute(sql`SELECT unit_cost_kobo FROM stock_batches LIMIT 1`);
          return false;
        })
        .catch((err: unknown) => /permission denied/i.test(String((err as { cause?: unknown })?.cause ?? err)));
      check(blocked === true, "the cashier role is refused unit_cost_kobo by Postgres itself");

      // =====================================================================
      // 4. Voiding the receipt restores exactly 30 to the same two batches
      // =====================================================================
      const voided = await voidReceiptAs(cashier, s30.body.receiptId, "Wrong drug", tx);
      check(voided.status === 200, "the cashier voids the receipt", voided.body);
      await tx.execute(sql`RESET ROLE`);
      check((await batchLeft(early.value.batchId)) === 10 && (await batchLeft(late.value.batchId)) === 100 && (await onHand(amox)) === 110, "voiding restored 10 to the early batch and 20 to the late one (110 in all)");
      const stillThere = await tx.select({ voidedAt: schema.stockMovements.voidedAt }).from(schema.stockMovements).where(eq(schema.stockMovements.receiptId, s30.body.receiptId));
      check(stillThere.length === 2 && stillThere.every((m) => m.voidedAt !== null), "the dispense movements stay on record, voided");

      // =====================================================================
      // 5. Stock take: counted 175 against 182 posts -7 with a reason, on record
      // =====================================================================
      const noReason = await recordStockTake(tx, pharmacist, { counts: [{ drugId: para, expected: 182, counted: 175 }] });
      check(!noReason.ok, "a difference without a reason is refused");
      const stale = await recordStockTake(tx, pharmacist, { counts: [{ drugId: para, expected: 190, counted: 175, reason: "Recounted shelf" }] });
      check(!stale.ok && stale.status === 409, "a count against an out-of-date expected figure is refused (recount)");
      const take = await recordStockTake(tx, pharmacist, { note: "Monthly count", counts: [{ drugId: para, expected: 182, counted: 175, reason: "Broken strip found" }] });
      check(take.ok && take.value.adjusted === 1 && (await onHand(para)) === 175, "counting 175 against 182 posts an adjustment and leaves 175", take);
      if (take.ok) {
        const [line] = await tx.select().from(schema.stockTakeLines).where(eq(schema.stockTakeLines.stockTakeId, take.value.stockTakeId));
        const [rec] = await tx.select().from(schema.stockTakes).where(eq(schema.stockTakes.id, take.value.stockTakeId));
        const [adj] = await tx.select().from(schema.stockMovements).where(eq(schema.stockMovements.stockTakeId, take.value.stockTakeId));
        check(line?.expected === 182 && line.counted === 175 && line.variance === -7 && line.reason === "Broken strip found", "the stock take line keeps expected, counted, variance and reason");
        check(rec?.takenBy === pharmacist.id && rec.takenAt instanceof Date && adj?.kind === "adjustment" && adj.quantity === -7, "...who took it and when, and the -7 adjustment it posted");
      }

      // =====================================================================
      // Negative stock: allowed, warned, flagged; never blocked
      // =====================================================================
      const neg = await dispenseStock(tx, pharmacist, { lines: [{ drugId: para, quantity: 200 }] });
      check((await onHand(para)) === -25 && neg.warnings.length === 1 && neg.allocations.some((a) => a.batchId === null && a.quantity === 25), "dispensing 200 of 175 goes through, leaves -25 and warns", neg);
      const [flag] = (await tx.execute(sql`SELECT count(*)::int AS n FROM activity_events WHERE action = 'stock.negative' AND target_id = ${para}`)) as unknown as { n: number }[];
      check(flag!.n === 1, "...and is flagged in the activity log for the super admin");

      // =====================================================================
      // Prescriptions: dispensed once, with the patient
      // =====================================================================
      const pt = await registerPatient(tx, { id: boss.id, name: boss.name, role: "super_admin" }, { surname: "Rx", firstNames: "Test" }, { mode: "new", account: { type: "individual", hospitalNo: `T33-${tag()}` } });
      if (!pt.ok) throw new Error(pt.error);
      const [rx] = await tx
        .insert(schema.formRecords)
        .values({
          type: "prescription",
          patientId: pt.value.patientId,
          status: "completed",
          completedAt: new Date(),
          createdBy: boss.id,
          data: { items: [{ id: "i1", inventoryItemId: amox, drugName: "Amoxicillin", strength: "500mg", quantity: "15" }] },
        })
        .returning({ id: schema.formRecords.id });
      check((await getDispenseQueue(tx)).some((q) => q.prescriptionId === rx!.id && q.items[0]!.quantity === 15), "a completed prescription waits in the pharmacy's queue");
      const dispensed = await dispensePrescription(tx, pharmacist, rx!.id, [{ drugId: amox, quantity: 15 }]);
      check(dispensed.ok && dispensed.value.allocations[0]?.batchNo === "AMX-EARLY" && dispensed.value.allocations[1]?.batchNo === "AMX-LATE", "dispensing it shows the batches used (early first)", dispensed);
      const [rxMove] = await tx.select().from(schema.stockMovements).where(eq(schema.stockMovements.prescriptionId, rx!.id));
      check(rxMove?.patientId === pt.value.patientId, "...with the patient recorded");
      check(!(await dispensePrescription(tx, pharmacist, rx!.id, [{ drugId: amox, quantity: 15 }])).ok, "...and it can't be dispensed twice");
      check(!(await dispensePrescription(tx, { ...cashier }, rx!.id, [{ drugId: amox, quantity: 1 }])).ok, "the cashier can't dispense a prescription");

      // =====================================================================
      // Expiry write-off (super admin), the ledger is append-only
      // =====================================================================
      const [old] = await tx
        .insert(schema.stockBatches)
        .values({ drugId: amox, batchNo: "AMX-OLD", expiryDate: dayOffset(-5), quantityReceived: 12, unitCostKobo: 1000, receivedBy: pharmacist.id })
        .returning({ id: schema.stockBatches.id });
      await tx.insert(schema.stockMovements).values({ drugId: amox, batchId: old!.id, kind: "receipt", quantity: 12, movedBy: pharmacist.id });
      const alerts = stockAlerts(await getStockOverview(tx, { withCost: true }));
      check(alerts.expired.some((b) => b.batchId === old!.id && b.valueKobo === 12_000), "an expired batch shows on the alerts with its value at cost (₦120)");
      check(!(await writeOffExpired(tx, asPharmacist, [old!.id])).ok, "a pharmacist can't write stock off");
      const wo = await writeOffExpired(tx, boss, [old!.id]);
      check(wo.ok && wo.value.units === 12 && wo.value.lossKobo === 12_000 && (await batchLeft(old!.id)) === 0, "the super admin writes it off: 12 units, ₦120 loss", wo);
      const edit = await tx
        .transaction(async (sp) => {
          await sp.execute(sql`UPDATE stock_movements SET quantity = 999 WHERE batch_id = ${old!.id}`);
          return true;
        })
        .catch(() => false);
      const del = await tx
        .transaction(async (sp) => {
          await sp.execute(sql`DELETE FROM stock_movements WHERE batch_id = ${old!.id}`);
          return true;
        })
        .catch(() => false);
      check(!edit && !del, "the database refuses to edit or delete a stock movement");

      // =====================================================================
      // 6. Recomputing from movements matches the displayed figure, every drug
      // =====================================================================
      const rows = await getStockOverview(tx, { withCost: true });
      const raw = new Map(
        ((await tx.execute(sql`SELECT drug_id, sum(quantity) FILTER (WHERE voided_at IS NULL)::int AS n FROM stock_movements GROUP BY drug_id`)) as unknown as { drug_id: string; n: number }[]).map(
          (r) => [r.drug_id, r.n],
        ),
      );
      const mismatched = rows.filter((r) => r.onHand !== (raw.get(r.id) ?? 0));
      check(mismatched.length === 0, `every drug's displayed stock equals the sum of its movements (${rows.length} drugs)`, mismatched.slice(0, 3));
      const [p] = rows.filter((r) => r.id === para);
      check(p?.onHand === -25 && p.batches.length === 0, "paracetamol shows -25 with no batch holding stock (needs reconciliation)");

      // =====================================================================
      // 7. The cashier can't see cost anywhere
      // =====================================================================
      const [priv] = (await tx.execute(
        sql`SELECT has_column_privilege('cashier_app', 'stock_batches', 'unit_cost_kobo', 'SELECT') AS cost, has_column_privilege('cashier_app', 'stock_batches', 'expiry_date', 'SELECT') AS expiry`,
      )) as unknown as { cost: boolean; expiry: boolean }[];
      check(priv!.cost === false && priv!.expiry === true, "cashier_app may read a batch's expiry but not its unit_cost_kobo");

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  check(String(d).includes("receipt_no_seq") && !String(d).includes("test33"), "rolled back: real receipt numbering restored", d);
  await conn.end();
  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll Step 33 checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
