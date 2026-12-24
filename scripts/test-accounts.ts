/**
 * Step 29: sponsor accounts and the ledger, end to end against the real
 * database, with nothing left behind.
 *
 *   npm run test:accounts
 *
 * Runs the Step 29 migration on the real data INSIDE one transaction (or uses
 * it if it is already applied), then posts charges, deposits and voids
 * through the real code, closes a shift through the real close code, and
 * rolls the whole transaction back. Receipt numbers are taken from a
 * throwaway sequence (see test-receipt-split.ts), so no real number is used up.
 * The transaction holds locks on patients and receipts until the rollback
 * (under a minute), so run it when the desk is quiet.
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import { step29Counts, step29Up } from "./step29-accounts";
import { step30Up } from "./step30-admissions";
import { step31Up } from "./step31-billing";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import {
  accountBalanceKobo,
  accountBalancesKobo,
  getLedger,
  holderDeletionCheck,
  moveMember,
  postEntries,
  registerPatient,
  transferHolder,
  voidEntry,
} from "../src/lib/accounts";
import { closeShiftAs, issueReceiptAs, postSaleToAccountAs, recordAccountPaymentAs, voidReceiptAs } from "../src/lib/cashier-service";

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

async function errorOf(tx: { transaction: (fn: (sp: never) => Promise<unknown>) => Promise<unknown> }, fn: (sp: never) => Promise<unknown>): Promise<string> {
  try {
    await tx.transaction(fn);
    return "";
  } catch (e) {
    const err = e as { cause?: { message?: string; code?: string }; message?: string };
    return `${err.cause?.code ?? ""} ${err.cause?.message ?? err.message ?? String(e)}`;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const conn = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  const db = drizzle(conn, { schema });

  try {
    await db.transaction(async (tx) => {
      // --- Migration, on the real patients ----------------------------------------
      const raw = (await tx.execute(sql`SELECT id, hospital_number FROM patients`)) as unknown as { id: string; hospital_number: string }[];
      const before = new Map(raw.map((r) => [r.id, r.hospital_number]));
      const pgTx = (tx as unknown as { session: { client: postgres.TransactionSql } }).session.client;
      const countsBefore = await step29Counts(pgTx);
      await step29Up(pgTx);
      await step30Up(pgTx); // postEntries tags entries with an open admission (Step 30)
      await step31Up(pgTx); // payment arrangements (Step 31)
      await step33Up(pgTx); // a receipt void also reverses its stock (Step 33)
      await step34Up(pgTx);
      const countsAfter = await step29Counts(pgTx);
      console.log("Migration counts before/after:", countsBefore, countsAfter);
      check(countsAfter.patientsWithoutAccount === 0, "every migrated patient has an account", countsAfter);
      const after = (await tx.execute(
        sql`SELECT p.id, p.hospital_number, a.hospital_no, (SELECT count(*)::int FROM accounts x WHERE x.id = p.account_id) AS n FROM patients p JOIN accounts a ON a.id = p.account_id`,
      )) as unknown as { id: string; hospital_number: string; hospital_no: string; n: number }[];
      check(after.length === before.size && after.every((r) => r.n === 1), "each migrated patient has exactly one account", after.length);
      check(
        after.every((r) => before.get(r.id) === r.hospital_number && r.hospital_number === r.hospital_no),
        "no hospital number changed, and each equals its account's hospital_no",
      );

      const named = (await tx.execute(
        sql`SELECT p.first_names AS f, p.surname AS s, a.display_name AS d FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.type = 'individual' AND a.holder_patient_id = p.id AND trim(p.first_names || p.surname) <> ''`,
      )) as unknown as { f: string; s: string; d: string }[];
      const misnamed = named.filter((r) => r.d !== `${r.f} ${r.s}`.trim().replace(/\s+/g, " ").toUpperCase());
      check(misnamed.length === 0, "each one-person individual account is named after its patient", misnamed);

      // --- A patient with no account cannot exist -----------------------------------
      const noAccount = await errorOf(tx as never, (async (sp: typeof tx) => {
        await sp.execute(sql`INSERT INTO patients (surname, first_names, hospital_number) VALUES ('No', 'Account', ${`NOACC-${randomUUID().slice(0, 6)}`})`);
      }) as never);
      check(noAccount.includes("23502") || noAccount.includes("account_id"), "a patient with no account_id is refused by the database", noAccount);

      // --- Test users, numbering, a shift -------------------------------------------
      await tx.execute(sql`CREATE SEQUENCE test_accounts_receipt_no_seq START 9800001`);
      await tx.execute(sql`ALTER TABLE receipts ALTER COLUMN receipt_no SET DEFAULT nextval('test_accounts_receipt_no_seq')`);
      const mk = async (role: "cashier" | "doctor" | "nurse" | "reception" | "pharmacist" | "super_admin", name: string) => {
        const id = `test-acc-${role}-${randomUUID()}`;
        await tx.insert(schema.user).values({ id, name, email: `${id}@test.invalid`, role });
        return { id, name, role };
      };
      const cashier = (await mk("cashier", "Ledger Test Cashier")) as { id: string; name: string; role: "cashier" };
      const admin = await mk("doctor", "Ledger Test Doctor");
      const boss = await mk("super_admin", "Ledger Test Boss");
      const FLOAT = naira(5_000);
      await tx.insert(schema.cashierShifts).values({ cashierId: cashier.id, cashierName: "Ledger Test", openingFloatKobo: FLOAT });

      // --- A family account: the father holds it and is a member ----------------------
      const no = `T29-${randomUUID().slice(0, 6)}`;
      const father = await registerPatient(tx, admin, { surname: "Dauda", firstNames: "Sani", label: "ALH ASD" }, { mode: "new", account: { type: "family", hospitalNo: no, arrangement: "billing" } });
      if (!father.ok) throw new Error(father.error);
      const accountId = father.value.accountId;
      const child = await registerPatient(tx, admin, { surname: "Dauda", firstNames: "Amina" }, { mode: "existing", accountId });
      if (!child.ok) throw new Error(child.error);
      const [acc] = await tx.select().from(schema.accounts).where(sql`${schema.accounts.id} = ${accountId}`);
      check(acc?.displayName === "SANI DAUDA FAMILY" && acc.holderPatientId === father.value.patientId, "family account prints 'SANI DAUDA FAMILY', the father as holder", acc);
      const [kid] = await tx.select().from(schema.patients).where(sql`${schema.patients.id} = ${child.value.patientId}`);
      check(kid?.hospitalNumber === no && kid.label === "AD", "the child carries the account's number and the initials label", kid);

      // Deferred checks (holder FK, holder-is-member) run at COMMIT, which this test never reaches: force them now.
      check((await errorOf(tx as never, (async (sp: typeof tx) => sp.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)) as never)) === "", "the new family account passes the deferred holder checks");
      await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
      const holderOut = await errorOf(tx as never, (async (sp: typeof tx) => {
        const [elsewhere] = await sp.select({ id: schema.accounts.id }).from(schema.accounts).where(sql`${schema.accounts.id} <> ${accountId}`).limit(1);
        await sp.execute(sql`UPDATE patients SET account_id = ${elsewhere!.id} WHERE id = ${father.value.patientId}`);
        await sp.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      }) as never);
      check(holderOut.includes("must be one of its members"), "the database refuses moving a holder off their own account", holderOut);

      // The shared number wins over one typed on a member; a one-person account is renamed by it.
      await tx.execute(sql`UPDATE patients SET hospital_number = 'TYPED-ON-CHILD' WHERE id = ${child.value.patientId}`);
      const [still] = await tx.select({ n: schema.patients.hospitalNumber }).from(schema.patients).where(sql`${schema.patients.id} = ${child.value.patientId}`);
      check(still?.n === no, "a number typed on a family member is replaced by the account's", still);
      const draftNo = `DRAFT-${randomUUID().slice(0, 8).toUpperCase()}`;
      const draft = await registerPatient(tx, admin, { surname: "", firstNames: "" }, { mode: "new", account: { type: "individual", hospitalNo: draftNo } });
      if (!draft.ok) throw new Error(draft.error);
      const realNo = `T29D-${randomUUID().slice(0, 6)}`;
      await tx.execute(sql`UPDATE patients SET hospital_number = ${realNo}, first_names = 'Musa', surname = 'Bello' WHERE id = ${draft.value.patientId}`);
      const [renamed] = await tx.select().from(schema.accounts).where(sql`${schema.accounts.id} = ${draft.value.accountId}`);
      check(renamed?.hospitalNo === realNo && renamed.displayName === "MUSA BELLO", "a draft's typed number and name rename its one-person account", renamed);

      // --- ₦440,900 of charges, ₦150,000 deposit: ₦290,900 owing ----------------------
      const charges = await postEntries(
        tx,
        admin,
        accountId,
        [
          { patientId: father.value.patientId, kind: "charge", category: "admission", description: "Ward, 5 days", amountKobo: naira(250_000) },
          { patientId: child.value.patientId, kind: "charge", category: "drugs", description: "IV antibiotics", amountKobo: naira(150_900) },
          { patientId: child.value.patientId, kind: "charge", category: "lab", description: "FBC", amountKobo: naira(40_000) },
        ],
        "account_page",
      );
      check(charges.ok, "charges post", charges);
      const deposit = await recordAccountPaymentAs(
        cashier,
        { accountId, kind: "deposit", amount: "150000", payerName: "Alh Sani Dauda", paymentMode: "cash" },
        tx,
      );
      check(deposit.status === 200, "a ₦150,000 deposit issues a receipt and credits the account", deposit.body);
      check((await accountBalanceKobo(tx, accountId)) === naira(290_900), "₦440,900 charged − ₦150,000 deposited = ₦290,900 owing", await accountBalanceKobo(tx, accountId));
      if (deposit.status === 200) {
        const [dep] = await tx.select().from(schema.accountEntries).where(sql`${schema.accountEntries.receiptId} = ${deposit.body.receiptId}`);
        check(dep?.amountKobo === -naira(150_000) && dep.kind === "deposit", "the deposit entry is negative and linked to its receipt", dep);
      }

      // --- Void a charge ------------------------------------------------------------
      if (charges.ok) {
        const fbc = charges.value.entryIds[2]!;
        const refused = await voidEntry(tx, cashier, fbc, "wrong patient");
        check(!refused.ok && refused.status === 403, "a cashier can't void a doctor's entry", refused);
        const voided = await voidEntry(tx, admin, fbc, "Posted to the wrong account");
        check(voided.ok, "the poster voids their own charge with a reason", voided);
        check((await accountBalanceKobo(tx, accountId)) === naira(250_900), "voiding the ₦40,000 charge drops the balance to ₦250,900");
        const row = (await getLedger(tx, accountId)).find((r) => r.id === fbc);
        check(Boolean(row?.voidedAt) && row?.voidReason === "Posted to the wrong account", "the voided row is still in the ledger, with its reason", row);
        const again = await voidEntry(tx, boss, fbc, "again");
        check(!again.ok && again.status === 409, "a voided entry can't be voided again");
      }

      // --- Append-only, enforced by Postgres -----------------------------------------
      const anyEntry = charges.ok ? charges.value.entryIds[0]! : "";
      const edit = await errorOf(tx as never, (async (sp: typeof tx) => {
        await sp.execute(sql`UPDATE account_entries SET amount_kobo = 1 WHERE id = ${anyEntry}`);
      }) as never);
      check(edit.includes("can only be voided"), "editing an entry is refused by the trigger", edit);
      const del = await errorOf(tx as never, (async (sp: typeof tx) => {
        await sp.execute(sql`DELETE FROM account_entries WHERE id = ${anyEntry}`);
      }) as never);
      check(del.includes("never deleted"), "deleting an entry is refused by the trigger", del);
      const sign = await errorOf(tx as never, (async (sp: typeof tx) => {
        await sp.insert(schema.accountEntries).values({ accountId, entryDate: "2026-12-01", kind: "charge", category: "other", description: "x", amountKobo: -100, postedBy: admin.id });
      }) as never);
      check(sign.includes("account_entries_amount_check"), "a negative charge is refused by the CHECK", sign);

      // --- Opening balance ---------------------------------------------------------
      const other = await registerPatient(tx, admin, { surname: "Paper", firstNames: "Ledger" }, { mode: "new", account: { type: "individual", hospitalNo: `T29B-${randomUUID().slice(0, 6)}` } });
      if (!other.ok) throw new Error(other.error);
      const bfByAdmin = await postEntries(tx, admin, other.value.accountId, [{ entryDate: "2026-11-30", kind: "balance_bf", category: "other", description: "b/f", amountKobo: naira(12_500) }], "account_page");
      check(!bfByAdmin.ok && bfByAdmin.status === 403, "only a super admin posts an opening balance");
      const bf = await postEntries(tx, boss, other.value.accountId, [{ entryDate: "2026-11-30", kind: "balance_bf", category: "other", description: "b/f", amountKobo: naira(12_500) }], "account_page");
      const bf2 = await postEntries(tx, boss, other.value.accountId, [{ entryDate: "2026-11-30", kind: "balance_bf", category: "other", description: "b/f", amountKobo: naira(1) }], "account_page");
      check(bf.ok && !bf2.ok, "one opening balance per account", { bf, bf2 });
      const [logged] = (await tx.execute(
        sql`SELECT count(*)::int AS n FROM activity_events WHERE action = 'account.balance_bf' AND target_id = ${bf.ok ? bf.value.entryIds[0]! : ""}`,
      )) as unknown as { n: number }[];
      check(logged?.n === 1, "the opening balance is in the activity log");

      // --- Cash and credit apart: one cash sale, one posted to an account --------------
      const cashSale = await issueReceiptAs(
        cashier,
        { patientId: null, payerName: "Walk In", paymentMode: "cash", scheme: "self_paying", lines: [{ serviceId: null, qty: 1, amount: "2000", description: "Consultation" }] },
        tx,
      );
      const posted = await postSaleToAccountAs(cashier, { patientId: child.value.patientId, lines: [{ serviceId: null, qty: 1, amount: "5000", description: "Scan" }] }, tx);
      check(cashSale.status === 200 && posted.status === 200, "a cash sale and an account sale both go through", { cashSale: cashSale.body, posted: posted.body });
      check((await accountBalanceKobo(tx, accountId)) === naira(255_900), "the account sale adds ₦5,000 to the account balance");
      const nhisKid = await registerPatient(tx, admin, { surname: "Dauda", firstNames: "Nhis", scheme: "nhis", schemeNumber: "N-1", paymentArrangement: "nhis" }, { mode: "existing", accountId });
      if (!nhisKid.ok) throw new Error(nhisKid.error);
      const schemePost = await postSaleToAccountAs(cashier, { patientId: nhisKid.value.patientId, lines: [{ serviceId: null, qty: 1, amount: "100" }] }, tx);
      check(schemePost.status === 400, "a scheme patient's sale can't be posted to an account (it needs a receipt for the claim)", schemePost.body);

      const CASH = naira(2_000) + naira(150_000); // the cash sale + the cash deposit
      const closed = await closeShiftAs(cashier, { counted: String((FLOAT + CASH) / 100) }, tx);
      check(closed.status === 200, "the shift closes with the drawer at float + cash taken", closed.body);
      if (closed.status === 200) {
        const r = closed.body.snapshot;
        check(r.cash.expectedCashKobo === FLOAT + CASH, "expected cash counts the cash sale and the deposit, NOT the ₦5,000 posted to the account", r.cash);
        check(r.postedToAccounts?.totalKobo === naira(5_000) && r.postedToAccounts.count === 1, "the report shows ₦5,000 'Posted to accounts (no cash)' on its own line", r.postedToAccounts);
        check(r.cash.varianceKobo === 0, "the drawer balances");
      }

      // --- Voiding a deposit's receipt takes the credit with it --------------------------
      if (deposit.status === 200) {
        const v = await voidReceiptAs(boss as never, deposit.body.receiptId, "Cheque bounced", tx);
        check(v.status === 200, "a super admin voids the deposit receipt");
        check((await accountBalanceKobo(tx, accountId)) === naira(405_900), "the ₦150,000 credit is voided with its receipt", await accountBalanceKobo(tx, accountId));
      }

      // --- Members: move, holder flag, deletion ------------------------------------------
      const target = other.value;
      const holderMove = await moveMember(boss, father.value.patientId, (await tx.select().from(schema.accounts).where(sql`${schema.accounts.id} = ${target.accountId}`))[0]!.hospitalNo, "test", tx);
      check(!holderMove.ok && holderMove.status === 409, "moving the holder is refused: transfer the flag first", holderMove);
      const childMove = await moveMember(boss, child.value.patientId, target.hospitalNo, "Wrong family", tx);
      check(childMove.ok, "a super admin moves the child to another account with a reason", childMove);
      const [moved] = await tx.select().from(schema.patients).where(sql`${schema.patients.id} = ${child.value.patientId}`);
      check(moved?.hospitalNumber === target.hospitalNo, "the moved child now carries the new account's number");
      const childOnOld = (await getLedger(tx, accountId)).filter((r) => r.patientId === child.value.patientId);
      check(childOnOld.length === 3 && (await getLedger(tx, target.accountId)).every((r) => r.patientId !== child.value.patientId), "past charges stay on the old account");
      const blocked = await holderDeletionCheck(tx, [father.value.patientId]);
      check("blocked" in blocked, "deleting the father (holder, with members) is blocked with a message", blocked);
      const flag = await transferHolder(boss, accountId, nhisKid.value.patientId, "Father moved abroad", tx);
      check(flag.ok, "the holder flag moves to another member", flag);
      check((await errorOf(tx as never, (async (sp: typeof tx) => sp.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)) as never)) === "", "moves and the holder transfer pass the deferred checks");
      await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);

      // --- 100 random accounts: balance = sum of non-voided entries ------------------------
      const ids = (
        await tx
          .insert(schema.accounts)
          .values(
            Array.from({ length: 100 }, (_, i) => ({
              hospitalNo: `T29R-${i}-${randomUUID().slice(0, 6)}`,
              displayName: `RANDOM ${i}`,
              type: "corporate" as const,
              holderName: `Company ${i}`,
            })),
          )
          .returning({ id: schema.accounts.id })
      ).map((a) => a.id);
      const expected = new Map(ids.map((id) => [id, 0]));
      const rows: (typeof schema.accountEntries.$inferInsert)[] = [];
      for (const id of ids) {
        const n = Math.floor(Math.random() * 8);
        for (let k = 0; k < n; k++) {
          const charge = Math.random() < 0.7;
          const amountKobo = (Math.floor(Math.random() * 5_000_000) + 1) * (charge ? 1 : -1);
          rows.push({ accountId: id, entryDate: "2026-12-01", kind: charge ? "charge" : "adjustment", category: "other", description: "random", amountKobo, postedBy: admin.id });
        }
      }
      const inserted = rows.length ? await tx.insert(schema.accountEntries).values(rows).returning({ id: schema.accountEntries.id, accountId: schema.accountEntries.accountId, amountKobo: schema.accountEntries.amountKobo }) : [];
      const toVoid = inserted.filter(() => Math.random() < 0.2);
      for (const e of inserted) if (!toVoid.includes(e)) expected.set(e.accountId, expected.get(e.accountId)! + e.amountKobo);
      if (toVoid.length) {
        await tx.execute(
          sql`UPDATE account_entries SET voided_at = now(), voided_by = ${admin.id}, void_reason = 'random void' WHERE id IN (${sql.join(toVoid.map((e) => sql`${e.id}`), sql`, `)})`,
        );
      }
      const batch = await accountBalancesKobo(tx, ids);
      let mismatches = 0;
      for (const id of ids) {
        const one = await accountBalanceKobo(tx, id);
        const ledger = await getLedger(tx, id);
        const running = ledger.length ? ledger[ledger.length - 1]!.runningKobo : 0;
        if (one !== expected.get(id) || batch.get(id) !== expected.get(id) || running !== expected.get(id)) mismatches++;
      }
      check(mismatches === 0, `balance recomputed from entries matches across 100 random accounts (${inserted.length} entries, ${toVoid.length} voided)`, mismatches);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const [{ d }] = await conn`SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'receipts' AND column_name = 'receipt_no'`;
  const [{ n }] = await conn`SELECT count(*)::int AS n FROM receipts WHERE receipt_no >= 9800001 AND receipt_no < 9900001`;
  check(n === 0 && String(d).includes("receipt_no_seq") && !String(d).includes("test_accounts"), "rolled back: no test receipts, real numbering restored", { n, d });
  await conn.end();

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll account ledger checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
