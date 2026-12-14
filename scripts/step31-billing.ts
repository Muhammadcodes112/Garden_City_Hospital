/**
 * Step 31: the payment arrangement (Cash / Billing / NHIS / KACHMA /
 * Corporate) on accounts, a per-patient override, the two billing settings,
 * and the balance a payment found on the account (frozen for the receipt).
 * Additive only: code from before Step 31 keeps working against it.
 * Idempotent; runs inside the caller's transaction (scripts/migrate-step31.ts,
 * `npm run db:migrate`, or the rolled-back test).
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

export type Step31Counts = { cash: number; billing: number; nhis: number; kachma: number; corporate: number };

export async function step31Up(tx: Tx): Promise<Step31Counts> {
  const [{ fresh }] = await tx<{ fresh: boolean }[]>`
    SELECT NOT EXISTS (
      SELECT 1 FROM information_schema.columns WHERE table_name = 'accounts' AND column_name = 'payment_arrangement'
    ) AS fresh`;

  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_arrangement') THEN
        CREATE TYPE "public"."payment_arrangement" AS ENUM('cash', 'billing', 'nhis', 'kachma', 'corporate');
      END IF;
    END $$;

    -- New accounts are Cash: Billing is a deliberate choice, never the fallback.
    ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "payment_arrangement" "payment_arrangement" DEFAULT 'cash' NOT NULL;
    -- NHIS/KACHMA: the uncovered portion stays on the account instead of being refused at the desk.
    ALTER TABLE "accounts" ADD COLUMN IF NOT EXISTS "allow_billing_balance" boolean DEFAULT true NOT NULL;
    -- The exceptional patient who pays differently from the rest of the account. Null = the account's.
    ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_arrangement" "payment_arrangement";

    -- What the account owed just before a deposit/payment: the receipt's Previous Balance.
    -- Frozen by account_entries_guard() (it compares whole rows).
    ALTER TABLE "account_entries" ADD COLUMN IF NOT EXISTS "balance_before_kobo" bigint;

    ALTER TABLE "billing_settings" ADD COLUMN IF NOT EXISTS "billing_requires_approval" boolean DEFAULT false NOT NULL;
    ALTER TABLE "billing_settings" ADD COLUMN IF NOT EXISTS "itemise_payment_receipt" boolean DEFAULT false NOT NULL;

    CREATE INDEX IF NOT EXISTS "accounts_payment_arrangement_idx" ON "accounts" ("payment_arrangement");
    CREATE INDEX IF NOT EXISTS "account_entries_receipt_lookup_idx" ON "account_entries" ("account_id", "receipt_id") WHERE "receipt_id" IS NOT NULL;

    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
        GRANT SELECT ("payment_arrangement") ON "patients" TO "cashier_app";
      END IF;
    END $$;
  `);

  // Existing accounts: a scheme keeps its arrangement; an account already carrying
  // ledger entries is being billed; everyone else pays cash, as they did before.
  if (fresh) {
    await tx`
      UPDATE accounts a SET payment_arrangement = (CASE
        WHEN a.scheme = 'nhis' THEN 'nhis'
        WHEN a.scheme = 'kachma' THEN 'kachma'
        WHEN a.scheme = 'company' THEN 'corporate'
        WHEN EXISTS (SELECT 1 FROM account_entries e WHERE e.account_id = a.id) THEN 'billing'
        ELSE 'cash'
      END)::payment_arrangement`;
    // A member whose own scheme differed from their account's keeps paying the way they did.
    await tx`
      UPDATE patients p SET payment_arrangement = m.arr
      FROM (
        SELECT p2.id, a.payment_arrangement AS acc,
          (CASE p2.scheme WHEN 'nhis' THEN 'nhis' WHEN 'kachma' THEN 'kachma' WHEN 'company' THEN 'corporate' ELSE 'cash' END)::payment_arrangement AS arr
        FROM patients p2 JOIN accounts a ON a.id = p2.account_id
      ) m
      WHERE p.id = m.id AND m.arr <> m.acc AND NOT (m.arr = 'cash' AND m.acc = 'billing')`;
  }

  const rows = await tx<{ a: keyof Step31Counts; n: number }[]>`
    SELECT payment_arrangement::text AS a, count(*)::int AS n FROM accounts GROUP BY 1`;
  const counts: Step31Counts = { cash: 0, billing: 0, nhis: 0, kachma: 0, corporate: 0 };
  for (const r of rows) counts[r.a] = r.n;
  return counts;
}
