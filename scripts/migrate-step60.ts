/**
 * Step 60 migration: the laboratory's priced test catalogue and its own
 * billable requests. Additive, and safe to run again.
 *   lab_tests               the catalogue, seeded with the hospital's price
 *                           sheet (71 tests). Deactivated, never deleted.
 *                           price_check: why a price must be confirmed (16).
 *   lab_test_price_history  every price a test has had, APPEND-ONLY (trigger).
 *                           The seed writes the first row of each test.
 *   lab_request_tests       the tests on a lab-raised request with the price
 *                           frozen when it was sent: never updated (trigger).
 *   lab_work                gains billing_status (draft / awaiting_payment /
 *                           awaiting_sample), total_kobo, patient_id, sent_at,
 *                           paid_receipt_id, paid_at.
 *   accounts                gains registered_by_lab (a walk-in the lab opened).
 *   cashier_app             reads the lab's payment queue and marks a request
 *                           paid when its receipt is issued (or voided).
 *
 *   npx tsx scripts/migrate-step60.ts            dry run: create, show, roll back
 *   npx tsx scripts/migrate-step60.ts --apply    create and commit
 *
 * Set DATABASE_URL to point it elsewhere (e.g. a Neon branch).
 */
import "dotenv/config";
import postgres from "postgres";
import { LAB_CATEGORIES, labSeedRows } from "../src/lib/lab/catalogue";

class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  console.log(`Step 60 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        CREATE TABLE IF NOT EXISTS lab_tests (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name text NOT NULL UNIQUE,
          category text NOT NULL CHECK (category IN (${LAB_CATEGORIES.map((c) => `'${c}'`).join(", ")})),
          price_kobo bigint NOT NULL CHECK (price_kobo >= 0),
          is_active boolean NOT NULL DEFAULT true,
          sub_tests text,
          sort_order integer NOT NULL DEFAULT 0,
          price_check text,
          created_by text REFERENCES "user"(id),
          updated_by text REFERENCES "user"(id),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);

      await tx`
        CREATE TABLE IF NOT EXISTS lab_test_price_history (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          test_id uuid NOT NULL REFERENCES lab_tests(id),
          old_price_kobo bigint,
          new_price_kobo bigint NOT NULL CHECK (new_price_kobo >= 0),
          changed_by text REFERENCES "user"(id),
          changed_at timestamptz NOT NULL DEFAULT now(),
          reason text NOT NULL DEFAULT ''
        )`;
      await tx`CREATE INDEX IF NOT EXISTS lab_test_price_history_test_idx ON lab_test_price_history (test_id, changed_at)`;

      await tx`
        CREATE TABLE IF NOT EXISTS lab_request_tests (
          form_record_id uuid NOT NULL REFERENCES form_records(id) ON DELETE CASCADE,
          test_id uuid NOT NULL REFERENCES lab_tests(id),
          name text NOT NULL,
          category text NOT NULL,
          sub_tests text,
          price_kobo bigint NOT NULL CHECK (price_kobo >= 0),
          position integer NOT NULL DEFAULT 0,
          PRIMARY KEY (form_record_id, test_id)
        )`;

      await tx.unsafe(`
        CREATE OR REPLACE FUNCTION lab_test_price_history_append_only() RETURNS trigger AS $BODY$
        BEGIN
          RAISE EXCEPTION 'lab_test_price_history is append-only: a price change is a new row';
        END;
        $BODY$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS lab_test_price_history_append_only_trigger ON lab_test_price_history;
        CREATE TRIGGER lab_test_price_history_append_only_trigger
          BEFORE UPDATE OR DELETE ON lab_test_price_history
          FOR EACH ROW EXECUTE FUNCTION lab_test_price_history_append_only();

        -- A sent request's prices never change. (A draft's tests are replaced by
        -- deleting and inserting them; a sent request's are never touched.)
        CREATE OR REPLACE FUNCTION lab_request_tests_frozen() RETURNS trigger AS $BODY$
        BEGIN
          RAISE EXCEPTION 'lab_request_tests is frozen: a request''s tests and prices are never changed';
        END;
        $BODY$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS lab_request_tests_frozen_trigger ON lab_request_tests;
        CREATE TRIGGER lab_request_tests_frozen_trigger
          BEFORE UPDATE ON lab_request_tests
          FOR EACH ROW EXECUTE FUNCTION lab_request_tests_frozen();
      `);

      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS billing_status text`;
      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS total_kobo bigint`;
      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS patient_id uuid REFERENCES patients(id) ON DELETE CASCADE`;
      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS sent_at timestamptz`;
      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS paid_receipt_id uuid REFERENCES receipts(id)`;
      await tx`ALTER TABLE lab_work ADD COLUMN IF NOT EXISTS paid_at timestamptz`;
      await tx.unsafe(`
        ALTER TABLE lab_work DROP CONSTRAINT IF EXISTS lab_work_billing_status_check;
        ALTER TABLE lab_work ADD CONSTRAINT lab_work_billing_status_check
          CHECK (billing_status IS NULL OR billing_status IN ('draft', 'awaiting_payment', 'awaiting_sample'));
      `);
      await tx`CREATE INDEX IF NOT EXISTS lab_work_awaiting_payment_idx ON lab_work (sent_at) WHERE billing_status = 'awaiting_payment'`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS registered_by_lab boolean NOT NULL DEFAULT false`;

      // The seed: only tests priced on the hospital's sheet. A test already there keeps its price.
      let seeded = 0;
      for (const t of labSeedRows()) {
        const [row] = await tx<{ id: string }[]>`
          INSERT INTO lab_tests (name, category, price_kobo, sub_tests, price_check, sort_order)
          VALUES (${t.name}, ${t.category}, ${t.priceKobo}, ${t.subTests}, ${t.priceCheck}, ${t.sortOrder})
          ON CONFLICT (name) DO NOTHING
          RETURNING id`;
        if (row) {
          seeded++;
          await tx`
            INSERT INTO lab_test_price_history (test_id, old_price_kobo, new_price_kobo, reason)
            VALUES (${row.id}, NULL, ${t.priceKobo}, 'From the hospital''s price sheet (Step 60)')`;
        }
      }

      const [cashierRole] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'cashier_app'`;
      if (cashierRole!.n > 0) {
        await tx`GRANT SELECT ON lab_work, lab_request_tests TO cashier_app`;
        await tx`GRANT UPDATE (billing_status, paid_receipt_id, paid_at) ON lab_work TO cashier_app`;
        console.log("cashier_app: granted the lab payment queue");
      } else console.log("cashier_app: no such role here (grants skipped)");

      const [counts] = await tx<{ total: number; flagged: number; haem30k: number }[]>`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE price_check IS NOT NULL)::int AS flagged,
               count(*) FILTER (WHERE category = 'haematology' AND price_kobo = 3000000 AND price_check IS NOT NULL)::int AS haem30k
        FROM lab_tests`;
      console.log(`lab_tests: ${counts!.total} (${seeded} seeded now), ${counts!.flagged} prices to check, ${counts!.haem30k} of them the ₦30,000 haematology tests`);
      for (const table of ["lab_tests", "lab_test_price_history", "lab_request_tests"]) {
        const cols = await tx<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = ${table} ORDER BY ordinal_position`;
        console.log(`${table}: ${cols.map((c) => c.column_name).join(", ")}`);
      }
      const work = await tx<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'lab_work' ORDER BY ordinal_position`;
      console.log(`lab_work: ${work.map((c) => c.column_name).join(", ")}`);
      if (!apply) throw new DryRun();
    });
    console.log(apply ? "\nCommitted." : "\nRolled back (dry run).");
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
    console.log("\nRolled back (dry run).");
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
