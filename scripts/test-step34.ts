/**
 * Step 34: the money page against a known month, with nothing left behind.
 *
 *   npm run test:step34
 *
 * Seeds March 2031 (a month with no real data): 40 desk receipts across every
 * category (2 of them voided), 5 billing payment receipts, 12 billing charges
 * and 8 expenses (plus one voided), then asserts every figure the page shows
 * against totals worked out by hand from the seed, prints that table, and
 * checks the period, Excel and correctness rules. ONE transaction, always
 * rolled back; receipt numbers from a throwaway sequence.
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import { postEntries, registerPatient } from "../src/lib/accounts";
import { getFinanceComparison, getFinanceReport, recordExpense, type FinanceReport } from "../src/lib/finance";
import { resolvePeriod } from "../src/lib/finance-period";
import { financeWorkbook } from "../src/lib/finance-export";
import { buildXlsx, readXlsxMoney } from "../src/lib/xlsx";
import { formatAmount } from "../src/lib/money";

let failed = 0;
const table: { figure: string; expected: string; page: string; ok: string }[] = [];
function check(condition: boolean, message: string, detail?: unknown) {
  if (condition) console.log(`✓ PASS: ${message}`);
  else {
    failed++;
    console.error(`❌ FAIL: ${message}`, detail ?? "");
  }
}
/** A money figure on the page against the hand-computed one, for the printed table. */
function figure(name: string, expectedKobo: number, pageKobo: number) {
  const ok = expectedKobo === pageKobo;
  table.push({ figure: name, expected: formatAmount(expectedKobo), page: formatAmount(pageKobo), ok: ok ? "✓" : "✗ MISMATCH" });
  if (!ok) failed++;
}

class Rollback extends Error {}
const N = (naira: number) => naira * 100;
const tag = () => randomUUID().slice(0, 6).toUpperCase();

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  // Straight to the database, not through Neon's pooler, which has dropped long test
  // transactions mid-way (leaving their locks behind until terminated).
  const conn = postgres(process.env.DATABASE_URL.replace("-pooler.", "."), { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  const db = drizzle(conn, { schema });
  const MARCH = resolvePeriod("custom", "2031-03-01", "2031-03-31");

  try {
    await db.transaction(async (tx) => {
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      // If this client vanishes, the server gives the locks back instead of holding them.
      await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '30s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '60s'`);
      await step33Up(pgTx);
      await step34Up(pgTx);
      await tx.execute(sql`CREATE SEQUENCE test34_receipt_no_seq START 9900801`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test34_receipt_no_seq')`);
      // Receivables are as at the period's end over EVERY account; take the real ones as the baseline.
      const baseline = await getFinanceReport(tx, MARCH);

      const mk = async (role: "cashier" | "doctor" | "nurse" | "reception" | "pharmacist" | "super_admin", name: string) => {
        const id = `test34-${role}-${randomUUID()}`;
        await tx.insert(schema.user).values({ id, name, email: `${id}@test.invalid`, role });
        return { id, name, role };
      };
      const boss = await mk("super_admin", "Hajiya Management");
      const c1 = await mk("cashier", "Desk One");
      const c2 = await mk("cashier", "Desk Two");
      const [s1] = await tx.insert(schema.cashierShifts).values({ cashierId: c1.id, cashierName: "Amaka", openingFloatKobo: 0, openedAt: new Date("2031-03-01T07:00:00Z") }).returning();
      const [s2] = await tx.insert(schema.cashierShifts).values({ cashierId: c2.id, cashierName: "Bello", openingFloatKobo: 0, openedAt: new Date("2031-03-01T07:00:00Z") }).returning();

      // The real price list, by name, so lines carry their real categories.
      const priceList = new Map(((await tx.execute(sql`SELECT id, name FROM services`)) as unknown as { id: string; name: string }[]).map((x) => [x.name, x.id]));
      const svc = async (name: string) => {
        const id = priceList.get(name);
        if (!id) throw new Error(`no service ${name}`);
        return id;
      };
      const [drug] = await tx.insert(schema.inventoryItems).values({ name: `Ciprofloxacin T34-${tag()}`, strength: "500mg", unit: "Tablet", unitPrice: 200, dispenseUnit: "tablet", packSize: 10, isStocked: true }).returning();
      const [batch] = await tx.insert(schema.stockBatches).values({ drugId: drug!.id, batchNo: "CIP-1", expiryDate: "2032-01-01", quantityReceived: 100, unitCostKobo: N(120), receivedBy: boss.id }).returning();

      // ----- 40 desk receipts (amounts in naira) ---------------------------------------
      type Sale = { service?: string; drug?: boolean; qty?: number; value: number; paid?: number; mode: "cash" | "transfer" | "pos"; shift: 1 | 2; day: number; voided?: boolean };
      const sales: Sale[] = [
        ...[1, 2, 3].map((d) => ({ service: "Pink folder — Family", value: 10_000, mode: "cash" as const, shift: 1 as const, day: d })),
        ...[1, 2, 3].map((d) => ({ service: "White folder — Private", value: 5_000, mode: "cash" as const, shift: 2 as const, day: d })),
        ...[4, 5].map((d) => ({ service: "Blue folder — NHIS", value: 2_000, mode: "pos" as const, shift: 1 as const, day: d })),
        { service: "Yellow folder — KACHMA", value: 2_000, mode: "cash", shift: 1, day: 6 },
        ...[6, 7].map((d) => ({ service: "Gynaecology (GYU)", value: 17_000, mode: "transfer" as const, shift: 2 as const, day: d })),
        { service: "ANC registration", value: 65_000, mode: "transfer", shift: 1, day: 8 },
        ...[8, 9, 10, 11].map((d) => ({ service: "General Doctor", value: 3_000, mode: "cash" as const, shift: 1 as const, day: d })),
        ...[9, 10].map((d) => ({ service: "Dr. Mrs.", value: 10_000, mode: "pos" as const, shift: 2 as const, day: d })),
        ...[11, 12].map((d) => ({ service: "Dr. Amir", value: 8_000, mode: "cash" as const, shift: 2 as const, day: d })),
        { service: "Other doctor", value: 5_000, mode: "cash", shift: 1, day: 12 },
        ...[13, 14].map((d) => ({ service: "Egg scan", value: 25_000, mode: "transfer" as const, shift: 1 as const, day: d })),
        { service: "X-Ray", value: 12_000, mode: "cash", shift: 2, day: 14 },
        ...[15, 16, 17].map((d) => ({ service: "Lab Test / Investigation", value: 4_500, mode: "cash" as const, shift: 1 as const, day: d })),
        ...[15, 16].map((d) => ({ drug: true, qty: 10, value: 2_000, mode: "cash" as const, shift: 2 as const, day: d })),
        { service: "Admission", value: 50_000, mode: "transfer", shift: 1, day: 18 },
        // An NHIS scan: ₦25,000 of service, the scheme covers ₦20,000, the patient pays ₦5,000.
        { service: "Egg scan", value: 25_000, paid: 5_000, mode: "cash", shift: 1, day: 19 },
        ...[20, 21, 22, 23, 24, 25, 26].map((d) => ({ service: "Others", value: 1_500, mode: "cash" as const, shift: 2 as const, day: d })),
        // Two voided: never cash, never revenue, shown on their own line.
        { service: "General Doctor", value: 3_000, mode: "cash", shift: 1, day: 27, voided: true },
        { service: "Dr. Mrs.", value: 10_000, mode: "cash", shift: 2, day: 27, voided: true },
      ];
      check(sales.length === 40, `40 desk receipts seeded (${sales.length})`);

      const at = (day: number) => new Date(`2031-03-${String(day).padStart(2, "0")}T10:00:00+01:00`);
      const saleIds = (
        await tx
          .insert(schema.receipts)
          .values(
            sales.map((s) => ({
              payerName: "Seeded patient",
              totalKobo: N(s.paid ?? s.value),
              amountInWords: "SEEDED",
              paymentMode: s.mode,
              shiftId: (s.shift === 1 ? s1 : s2)!.id,
              issuedBy: (s.shift === 1 ? c1 : c2).id,
              issuedAt: at(s.day),
              ...(s.voided ? { status: "voided" as const, voidedBy: boss.id, voidedAt: new Date("2031-03-28T10:00:00Z"), voidReason: "Seeded void" } : {}),
            })),
          )
          .returning({ id: schema.receipts.id })
      ).map((r) => r.id);
      await tx.insert(schema.receiptLines).values(
        await Promise.all(
          sales.map(async (s, i) => {
            const paid = N(s.paid ?? s.value);
            const qty = s.qty ?? 1;
            return {
              receiptId: saleIds[i]!,
              serviceId: s.service ? await svc(s.service) : null,
              drugId: s.drug ? drug!.id : null,
              description: s.service ?? drug!.name,
              qty,
              unitPriceKobo: N(s.value) / qty,
              lineTotalKobo: N(s.value),
              coveredKobo: N(s.value) - paid,
              paidKobo: paid,
            };
          }),
        ),
      );
      await tx.insert(schema.stockMovements).values(
        sales.flatMap((s, i) =>
          s.drug ? [{ drugId: drug!.id, batchId: batch!.id, kind: "dispense" as const, quantity: -(s.qty ?? 1), receiptId: saleIds[i]!, movedBy: c2.id, movedAt: at(s.day) }] : [],
        ),
      );

      // ----- 2 billing accounts, 12 charges, 5 payments ---------------------------------
      const acct = async (arr: "billing" | "corporate") => {
        const r = await registerPatient(tx, boss, { surname: `Seed${tag()}`, firstNames: "Account" }, { mode: "new", account: { type: "family", hospitalNo: `T34-${tag()}`, arrangement: arr } });
        if (!r.ok) throw new Error(r.error);
        return r.value;
      };
      const billing = await acct("billing");
      const corporate = await acct("corporate");
      const charges = [
        { a: billing, cat: "consultation" as const, d: "General Doctor", v: 3_000, day: 2 },
        { a: billing, cat: "consultation" as const, d: "Dr. Amir", v: 8_000, day: 3 },
        { a: billing, cat: "lab" as const, d: "Full blood count", v: 6_000, day: 4 },
        { a: billing, cat: "drugs" as const, d: "Ciprofloxacin ×5", v: 1_000, day: 5, drug: true },
        { a: billing, cat: "admission" as const, d: "Ward fee, 3 nights", v: 45_000, day: 6 },
        { a: billing, cat: "scan" as const, d: "Egg scan", v: 25_000, day: 7 },
        { a: corporate, cat: "consultation" as const, d: "Dr. Mrs.", v: 10_000, day: 8 },
        { a: corporate, cat: "lab" as const, d: "Malaria parasite", v: 2_500, day: 9 },
        { a: corporate, cat: "other" as const, d: "Medical report", v: 7_500, day: 10 },
        { a: corporate, cat: "drugs" as const, d: "Assorted drugs", v: 4_000, day: 11 },
        { a: corporate, cat: "admission" as const, d: "Theatre", v: 120_000, day: 12 },
        { a: corporate, cat: "consultation" as const, d: "General Doctor", v: 3_000, day: 13 },
      ];
      for (const a of [billing, corporate]) {
        const res = await postEntries(
          tx,
          boss,
          a.accountId,
          charges
            .filter((c) => c.a === a)
            .map((c) => ({ patientId: a.patientId, entryDate: `2031-03-${String(c.day).padStart(2, "0")}`, kind: "charge" as const, category: c.cat, description: c.d, amountKobo: N(c.v), drugId: c.drug ? drug!.id : null })),
          "account_page",
        );
        if (!res.ok) throw new Error(res.error);
      }
      await tx.insert(schema.stockMovements).values({ drugId: drug!.id, batchId: batch!.id, kind: "dispense", quantity: -5, movedBy: boss.id, movedAt: new Date("2031-03-05T10:00:00+01:00") });

      const payments = [
        { a: billing, kind: "payment" as const, v: 40_000, mode: "transfer", day: 15 },
        { a: billing, kind: "payment" as const, v: 20_000, mode: "cash", day: 20 },
        { a: corporate, kind: "payment" as const, v: 100_000, mode: "transfer", day: 25 },
        { a: corporate, kind: "payment" as const, v: 30_000, mode: "pos", day: 28 },
        { a: billing, kind: "deposit" as const, v: 15_000, mode: "cash", day: 29 },
      ];
      const payIds = (
        await tx
          .insert(schema.receipts)
          .values(payments.map((p) => ({ payerName: "Seeded payer", totalKobo: N(p.v), amountInWords: "SEEDED", paymentMode: p.mode as "cash", shiftId: s1!.id, issuedBy: c1.id, issuedAt: at(p.day) })))
          .returning({ id: schema.receipts.id })
      ).map((r) => r.id);
      await tx.insert(schema.receiptLines).values(payments.map((p, i) => ({ receiptId: payIds[i]!, description: "Payment on account", qty: 1, unitPriceKobo: N(p.v), lineTotalKobo: N(p.v), coveredKobo: 0, paidKobo: N(p.v) })));
      for (const a of [billing, corporate]) {
        const res = await postEntries(
          tx,
          c1,
          a.accountId,
          payments.flatMap((p, i) => (p.a === a ? [{ entryDate: `2031-03-${p.day}`, kind: p.kind, category: "other" as const, description: "Seeded payment", amountKobo: -N(p.v), receiptId: payIds[i]! }] : [])),
          "deposit",
        );
        if (!res.ok) throw new Error(res.error);
      }

      // ----- 8 expenses (+1 voided) -------------------------------------------------------
      const manual = [
        { category: "diesel" as const, v: 180_000, day: 3 },
        { category: "salaries" as const, v: 900_000, day: 28 },
        { category: "utilities" as const, v: 45_000, day: 10 },
        { category: "consumables" as const, v: 22_500, day: 12 },
        { category: "maintenance" as const, v: 30_000, day: 14 },
        { category: "transport" as const, v: 8_000, day: 17 },
        { category: "rent" as const, v: 250_000, day: 1 },
      ];
      const viaAction = await recordExpense(tx, boss, { expenseDate: "2031-03-03", category: manual[0]!.category, description: "Seeded diesel", amountKobo: N(manual[0]!.v) });
      if (!viaAction.ok) throw new Error(viaAction.error);
      await tx.insert(schema.expenses).values(
        manual.slice(1).map((e) => ({ expenseDate: `2031-03-${String(e.day).padStart(2, "0")}`, category: e.category, description: `Seeded ${e.category}`, amountKobo: N(e.v), recordedBy: boss.id })),
      );
      await tx.insert(schema.expenses).values({ expenseDate: "2031-03-02", category: "drug_purchase", description: "Ciprofloxacin, 10 packs", amountKobo: N(12_000), stockBatchId: batch!.id, recordedBy: boss.id });
      await tx.insert(schema.expenses).values({ expenseDate: "2031-03-09", category: "other", description: "Mistake", amountKobo: N(99_999), recordedBy: boss.id, voidedAt: new Date(), voidedBy: boss.id, voidReason: "Entered twice" });

      // ===== Hand-computed totals ===========================================================
      const live = sales.filter((s) => !s.voided);
      const deskCash = live.reduce((t, s) => t + (s.paid ?? s.value), 0);
      const payCash = payments.reduce((t, p) => t + p.v, 0);
      const cash = deskCash + payCash;
      const deskRevenue = live.reduce((t, s) => t + s.value, 0);
      const chargeRevenue = charges.reduce((t, c) => t + c.v, 0);
      const revenue = deskRevenue + chargeRevenue;
      const expensesTotal = manual.reduce((t, e) => t + e.v, 0) + 12_000;
      const sumBy = <T,>(list: T[], f: (x: T) => boolean, v: (x: T) => number) => list.filter(f).reduce((t, x) => t + v(x), 0);
      const byMode = (m: string) => sumBy(live, (s) => s.mode === m, (s) => s.paid ?? s.value) + sumBy(payments, (p) => p.mode === m, (p) => p.v);
      const svcRev = (names: string[]) => sumBy(live, (s) => names.includes(s.service ?? ""), (s) => s.value);
      const chRev = (cat: string) => sumBy(charges, (c) => c.cat === cat, (c) => c.v);
      const folders = ["Pink folder — Family", "White folder — Private", "Blue folder — NHIS", "Yellow folder — KACHMA", "Gynaecology (GYU)", "ANC registration"];
      const expected: Record<string, number> = {
        registration: svcRev(folders),
        consultation: svcRev(["General Doctor", "Dr. Mrs.", "Dr. Amir", "Other doctor"]) + chRev("consultation"),
        scans: svcRev(["Egg scan", "X-Ray"]) + chRev("scan"),
        laboratory: svcRev(["Lab Test / Investigation"]) + chRev("lab"),
        drugs: sumBy(live, (s) => Boolean(s.drug), (s) => s.value) + chRev("drugs"),
        admissions: svcRev(["Admission"]) + chRev("admission"),
        other: svcRev(["Others"]) + chRev("other"),
      };
      const drugCost = (20 + 5) * 120; // units dispensed × ₦120 a tablet
      const drugRevenue = expected.drugs!;

      // ===== The page's figures =============================================================
      const cmp = await getFinanceComparison(tx, MARCH);
      const r: FinanceReport = cmp.current;
      const rev = (key: string) => r.revenueByCategory.find((x) => x.key === key)?.kobo ?? 0;
      figure("Cash received", N(cash), r.headline.cashKobo);
      figure("Revenue earned", N(revenue), r.headline.revenueKobo);
      figure("Expenses", N(expensesTotal), r.headline.expensesKobo);
      figure("Net (cash − expenses)", N(cash - expensesTotal), r.headline.netKobo);
      for (const m of ["cash", "transfer", "pos"]) figure(`Cash by method: ${m}`, N(byMode(m)), r.cashByMethod.find((x) => x.key === m)!.kobo);
      for (const [k, v] of Object.entries(expected)) figure(`Revenue: ${k}`, N(v), rev(k));
      figure("Cash: billing payments", N(sumBy(payments, (p) => p.kind === "payment", (p) => p.v)), r.cashByCategory.find((x) => x.key === "billing_payment")?.kobo ?? 0);
      figure("Cash: deposits", N(15_000), r.cashByCategory.find((x) => x.key === "deposit")?.kobo ?? 0);
      figure("Cash by category adds up to cash", N(cash), r.cashByCategory.reduce((t, x) => t + x.kobo, 0));
      figure("Folder: Pink", N(30_000), r.folders.find((x) => x.key === "Pink folder")?.kobo ?? 0);
      figure("Folder: GYU", N(34_000), r.folders.find((x) => x.key === "Gynaecology (GYU)")?.kobo ?? 0);
      figure("Folder: ANC", N(65_000), r.folders.find((x) => x.key === "ANC registration")?.kobo ?? 0);
      figure("Doctor: General Doctor", N(4 * 3_000 + 3_000 + 3_000), r.consultationByDoctor.find((x) => x.key === "General Doctor")?.kobo ?? 0);
      figure("Doctor: Dr. Amir", N(2 * 8_000 + 8_000), r.consultationByDoctor.find((x) => x.key === "Dr. Amir")?.kobo ?? 0);
      figure("Doctor: Dr. Mrs.", N(2 * 10_000 + 10_000), r.consultationByDoctor.find((x) => x.key === "Dr. Mrs.")?.kobo ?? 0);
      figure("Arrangement: billing", N(sumBy(payments, (p) => p.a === billing, (p) => p.v)), r.cashByArrangement.find((x) => x.key === "billing")!.kobo);
      figure("Arrangement: corporate", N(sumBy(payments, (p) => p.a === corporate, (p) => p.v)), r.cashByArrangement.find((x) => x.key === "corporate")!.kobo);
      figure("Arrangement: cash patients (walk-ins)", N(deskCash), r.cashByArrangement.find((x) => x.key === "cash")!.kobo);
      figure("Cashier: Amaka", N(sumBy(live, (s) => s.shift === 1, (s) => s.paid ?? s.value) + payCash), r.byCashier.find((x) => x.key === "Amaka")?.kobo ?? 0);
      figure("Cashier: Bello", N(sumBy(live, (s) => s.shift === 2, (s) => s.paid ?? s.value)), r.byCashier.find((x) => x.key === "Bello")?.kobo ?? 0);
      figure("Voided receipts (value)", N(13_000), r.voided.kobo);
      figure("Expenses: diesel", N(180_000), r.expensesByCategory.find((x) => x.key === "diesel")?.kobo ?? 0);
      figure("Expenses: drug purchases", N(12_000), r.expensesByCategory.find((x) => x.key === "drug_purchase")?.kobo ?? 0);
      figure("Drug revenue", N(drugRevenue), r.drugMargin.revenueKobo);
      figure("Drug cost (25 × ₦120)", N(drugCost), r.drugMargin.costKobo);
      figure("Drug gross margin", N(drugRevenue - drugCost), r.drugMargin.marginKobo);
      figure("Top drug margin (Ciprofloxacin)", N(2 * 2_000 + 1_000 - drugCost), r.drugMargin.top.find((d) => d.drugId === drug!.id)?.marginKobo ?? 0);
      const owed = chargeRevenue - payCash; // what the two accounts still owe at 31 March
      figure("Receivables (seed, over the real baseline)", N(owed), r.receivables.totalKobo - baseline.receivables.totalKobo);
      figure("Cash per day adds up to cash", N(cash), r.series.points.reduce((t, p) => t + p.cashKobo, 0));
      figure("Expenses per day add up to expenses", N(expensesTotal), r.series.points.reduce((t, p) => t + p.expensesKobo, 0));
      check(r.voided.count === 2 && r.byCashier.find((x) => x.key === "Amaka")!.count === sales.filter((s) => s.shift === 1 && !s.voided).length + 5, "receipt counts: 2 voided; Amaka's count includes the 5 payments");
      check(r.cashByMethod.reduce((t, x) => t + x.count, 0) === 43, "43 receipts counted as cash (40 − 2 voided + 5 payments)");
      check(r.series.granularity === "day" && r.series.points.length === 31, "a month is charted per day (31 points)");
      check(cmp.previous.period.from === "2031-02-01" && cmp.previous.period.to === "2031-02-28", "compared with February 2031");

      // ===== Correctness rules ==============================================================
      // Cash never includes a charge posted to an account; revenue never counts a paid charge twice.
      const more = await postEntries(tx, boss, billing.accountId, [{ entryDate: "2031-03-30", kind: "charge", category: "lab", description: "Late lab", amountKobo: N(7_000) }], "account_page");
      if (!more.ok) throw new Error(more.error);
      const after = await getFinanceReport(tx, MARCH);
      check(after.headline.cashKobo === r.headline.cashKobo && after.headline.revenueKobo === r.headline.revenueKobo + N(7_000), "a charge posted to an account adds to revenue, never to cash");
      check(r.headline.revenueKobo === N(deskRevenue + chargeRevenue) && r.headline.cashKobo - N(deskCash) === N(payCash), "payments on account are cash only: revenue is desk sales + charges, with no payment in it");

      // "This month" and a custom range over the same dates give identical figures.
      const asMonth = await getFinanceReport(tx, resolvePeriod("month", null, null, "2031-03-15"));
      const strip = (x: FinanceReport) => JSON.stringify({ ...x, period: null });
      check(strip(asMonth) === strip(after), "'this month' (in March 2031) equals the custom range 1–31 March, figure for figure");

      // The Excel export's totals equal the screen's, to the kobo.
      const book = readXlsxMoney(buildXlsx(financeWorkbook({ current: after, previous: cmp.previous })));
      const sum = book["Summary"]!;
      const cell = (label: string) => sum.find((x) => x.label.startsWith(label))?.kobo;
      check(
        cell("Cash received") === after.headline.cashKobo &&
          cell("Revenue earned") === after.headline.revenueKobo &&
          cell("Expenses") === after.headline.expensesKobo &&
          cell("Net") === after.headline.netKobo,
        "Excel summary: cash, revenue, expenses and net equal the screen to the kobo",
        sum.slice(0, 8),
      );
      const totalOf = (sheet: string) => book[sheet]!.find((x) => x.label === "TOTAL" || x.label.startsWith("TOTAL"))?.kobo;
      check(
        totalOf("Cash by method") === after.headline.cashKobo &&
          totalOf("Cash by category") === after.headline.cashKobo &&
          totalOf("Revenue by category") === after.headline.revenueKobo &&
          totalOf("Expenses by category") === after.headline.expensesKobo &&
          totalOf("Expenses") === after.headline.expensesKobo,
        "every Excel sheet's TOTAL equals the screen's figure to the kobo",
      );

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  console.log("\nMarch 2031, hand-computed vs the page (naira):");
  console.table(table);
  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  check(String(d).includes("receipt_no_seq") && !String(d).includes("test34"), "rolled back: real receipt numbering restored", d);
  await conn.end();
  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll Step 34 checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
