/**
 * Step 54 migration. Additive, and safe to run again: every statement checks first.
 *   Phase 1: device_outages, behind Settings → Offline.
 *   Phase 2: form_records.version, bumped by a trigger on every real change, so
 *            a draft edited on a PC from an older version is caught, not saved over;
 *            client_ops, the idempotency keys (a retried request is answered from here);
 *            sync_failures, work a PC gave up on, for the super admin.
 *   Phase 3: receipt number blocks. reserve_receipt_block() carves 200 numbers
 *            off receipt_no_seq, so numbering carries on where it is and a block
 *            can never meet a number issued any other way; receipt_blocks (who,
 *            which PC); receipt_number_returns (every unused number, with why);
 *            receipts.block_id and the "issued offline" columns. Grants for
 *            cashier_app, if that role exists here.
 *   Phase 4: hospital number blocks. hospital_no_seq counts from 10001
 *            (GCSH/<year>/10001; the year changes, the count never resets);
 *            reserve_hospital_block() carves 50 off it; hospital_number_blocks
 *            and hospital_number_returns as for receipts; accounts.hospital_no_n
 *            (the count, unique: the retry key) and the "registered offline"
 *            columns. Registration runs on the owner login: no grants.
 *   Phase 5: offline_dispenses, one row per prescription handed over with no
 *            internet: what left the shelf, the differences found when it
 *            arrived, and whether stock has been reconciled since.
 *
 *   npx tsx scripts/migrate-step54.ts            dry run: create, show, roll back
 *   npx tsx scripts/migrate-step54.ts --apply    create and commit
 *
 * Set DATABASE_URL to point it elsewhere (e.g. a Neon branch).
 */
import "dotenv/config";
import postgres from "postgres";

class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  console.log(`Step 54 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      await tx`
        CREATE TABLE IF NOT EXISTS device_outages (
          id uuid PRIMARY KEY,
          device_id text NOT NULL,
          user_id text REFERENCES "user"(id),
          started_at timestamptz NOT NULL,
          ended_at timestamptz NOT NULL,
          received_at timestamptz NOT NULL DEFAULT now(),
          CHECK (ended_at >= started_at)
        )`;
      await tx`CREATE INDEX IF NOT EXISTS device_outages_started_at_idx ON device_outages (started_at DESC)`;

      // Phase 2.
      await tx`ALTER TABLE form_records ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1`;
      await tx`
        CREATE OR REPLACE FUNCTION form_records_bump_version() RETURNS trigger AS $$
        BEGIN
          IF NEW.data IS DISTINCT FROM OLD.data OR NEW.status IS DISTINCT FROM OLD.status
             OR NEW.patient_id IS DISTINCT FROM OLD.patient_id OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
            NEW.version := OLD.version + 1;
          ELSE
            NEW.version := OLD.version;
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`;
      await tx`DROP TRIGGER IF EXISTS form_records_version ON form_records`;
      await tx`CREATE TRIGGER form_records_version BEFORE UPDATE ON form_records FOR EACH ROW EXECUTE FUNCTION form_records_bump_version()`;
      await tx`
        CREATE TABLE IF NOT EXISTS client_ops (
          key text PRIMARY KEY,
          user_id text NOT NULL REFERENCES "user"(id),
          kind text NOT NULL,
          status integer NOT NULL,
          response jsonb NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )`;
      await tx`CREATE INDEX IF NOT EXISTS client_ops_created_at_idx ON client_ops (created_at)`;
      await tx`
        CREATE TABLE IF NOT EXISTS sync_failures (
          key text PRIMARY KEY,
          user_id text NOT NULL REFERENCES "user"(id),
          device_id text NOT NULL,
          kind text NOT NULL,
          record_id text,
          reason text NOT NULL,
          attempts integer NOT NULL,
          created_at timestamptz NOT NULL,
          reported_at timestamptz NOT NULL DEFAULT now(),
          resolved_at timestamptz
        )`;
      await tx`CREATE INDEX IF NOT EXISTS sync_failures_open_idx ON sync_failures (reported_at DESC) WHERE resolved_at IS NULL`;

      // Phase 3.
      await tx`
        CREATE OR REPLACE FUNCTION reserve_receipt_block(size integer) RETURNS bigint
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
        DECLARE first_no bigint;
        BEGIN
          IF size < 1 OR size > 1000 THEN RAISE EXCEPTION 'block size % out of range', size; END IF;
          -- One reservation at a time, so nextval..setval is never interleaved with another block.
          PERFORM pg_advisory_xact_lock(hashtext('receipt_no_seq'));
          first_no := nextval('receipt_no_seq');
          PERFORM setval('receipt_no_seq', first_no + size - 1);
          RETURN first_no;
        END $$`;
      await tx`REVOKE ALL ON FUNCTION reserve_receipt_block(integer) FROM PUBLIC`;
      await tx`
        CREATE TABLE IF NOT EXISTS receipt_blocks (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          cashier_id text NOT NULL REFERENCES "user"(id),
          device_id text NOT NULL,
          first_no bigint NOT NULL UNIQUE,
          last_no bigint NOT NULL,
          reserved_at timestamptz NOT NULL DEFAULT now(),
          closed_at timestamptz,
          closed_by text REFERENCES "user"(id),
          close_reason text,
          CHECK (last_no >= first_no)
        )`;
      await tx`CREATE INDEX IF NOT EXISTS receipt_blocks_holder_idx ON receipt_blocks (cashier_id, device_id) WHERE closed_at IS NULL`;
      await tx`
        CREATE TABLE IF NOT EXISTS receipt_number_returns (
          receipt_no bigint PRIMARY KEY,
          block_id uuid NOT NULL REFERENCES receipt_blocks(id),
          reason text NOT NULL,
          returned_by text NOT NULL REFERENCES "user"(id),
          returned_at timestamptz NOT NULL DEFAULT now()
        )`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS block_id uuid REFERENCES receipt_blocks(id)`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS issued_offline boolean NOT NULL DEFAULT false`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS client_issued_at timestamptz`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS offline_flags jsonb`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS flags_reviewed_at timestamptz`;
      await tx`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS flags_reviewed_by text REFERENCES "user"(id)`;
      await tx`CREATE INDEX IF NOT EXISTS receipts_block_idx ON receipts (block_id)`;
      await tx`CREATE INDEX IF NOT EXISTS receipts_offline_flags_idx ON receipts (issued_at DESC) WHERE offline_flags IS NOT NULL AND flags_reviewed_at IS NULL`;
      const [cashierRole] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'cashier_app'`;
      if (cashierRole!.n > 0) {
        await tx`GRANT EXECUTE ON FUNCTION reserve_receipt_block(integer) TO cashier_app`;
        await tx`GRANT SELECT, INSERT ON receipt_blocks, receipt_number_returns TO cashier_app`;
        console.log("cashier_app: granted the block function and tables");
      } else console.log("cashier_app: no such role here (grants skipped)");

      // Phase 4.
      await tx`CREATE SEQUENCE IF NOT EXISTS hospital_no_seq START 10001 MINVALUE 10001`;
      await tx`
        CREATE OR REPLACE FUNCTION reserve_hospital_block(size integer) RETURNS bigint
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
        DECLARE first_no bigint;
        BEGIN
          IF size < 1 OR size > 1000 THEN RAISE EXCEPTION 'block size % out of range', size; END IF;
          PERFORM pg_advisory_xact_lock(hashtext('hospital_no_seq'));
          first_no := nextval('hospital_no_seq');
          PERFORM setval('hospital_no_seq', first_no + size - 1);
          RETURN first_no;
        END $$`;
      await tx`REVOKE ALL ON FUNCTION reserve_hospital_block(integer) FROM PUBLIC`;
      await tx`
        CREATE TABLE IF NOT EXISTS hospital_number_blocks (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          holder_id text NOT NULL REFERENCES "user"(id),
          device_id text NOT NULL,
          first_no bigint NOT NULL UNIQUE,
          last_no bigint NOT NULL,
          reserved_at timestamptz NOT NULL DEFAULT now(),
          closed_at timestamptz,
          closed_by text REFERENCES "user"(id),
          close_reason text,
          CHECK (last_no >= first_no)
        )`;
      await tx`CREATE INDEX IF NOT EXISTS hospital_number_blocks_holder_idx ON hospital_number_blocks (holder_id, device_id) WHERE closed_at IS NULL`;
      await tx`
        CREATE TABLE IF NOT EXISTS hospital_number_returns (
          n bigint PRIMARY KEY,
          block_id uuid NOT NULL REFERENCES hospital_number_blocks(id),
          reason text NOT NULL,
          returned_by text NOT NULL REFERENCES "user"(id),
          returned_at timestamptz NOT NULL DEFAULT now()
        )`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS hospital_no_n bigint UNIQUE`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS number_block_id uuid REFERENCES hospital_number_blocks(id)`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS registered_offline boolean NOT NULL DEFAULT false`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS client_registered_at timestamptz`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS offline_flags jsonb`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS flags_reviewed_at timestamptz`;
      await tx`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS flags_reviewed_by text REFERENCES "user"(id)`;
      await tx`CREATE INDEX IF NOT EXISTS accounts_number_block_idx ON accounts (number_block_id)`;
      await tx`CREATE INDEX IF NOT EXISTS accounts_offline_flags_idx ON accounts (opened_at DESC) WHERE offline_flags IS NOT NULL AND flags_reviewed_at IS NULL`;

      // Phase 5.
      await tx`
        CREATE TABLE IF NOT EXISTS offline_dispenses (
          id uuid PRIMARY KEY,
          prescription_id uuid REFERENCES form_records(id) ON DELETE SET NULL,
          patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
          patient_name text NOT NULL,
          dispensed_by text NOT NULL REFERENCES "user"(id),
          device_id text NOT NULL,
          client_dispensed_at timestamptz NOT NULL,
          received_at timestamptz NOT NULL DEFAULT now(),
          lines jsonb NOT NULL,
          flags jsonb NOT NULL DEFAULT '[]'::jsonb,
          reconciled_at timestamptz,
          reconciled_by text REFERENCES "user"(id)
        )`;
      await tx`CREATE INDEX IF NOT EXISTS offline_dispenses_open_idx ON offline_dispenses (client_dispensed_at DESC) WHERE reconciled_at IS NULL`;
      // A number typed by hand in the new shape would collide with the count: say so before it does.
      const clash = await tx<{ hospital_no: string }[]>`SELECT hospital_no FROM accounts WHERE hospital_no ~ '^GCSH/[0-9]{4}/[0-9]{5,}$' LIMIT 5`;
      console.log(clash.length ? `WARNING: hand-typed numbers already in the new shape: ${clash.map((c) => c.hospital_no).join(", ")}` : "No existing hospital number in the new shape (GCSH/yyyy/10001+)");

      for (const table of ["device_outages", "client_ops", "sync_failures", "receipt_blocks", "receipt_number_returns", "hospital_number_blocks", "hospital_number_returns", "offline_dispenses"]) {
        const cols = await tx<{ column_name: string; data_type: string }[]>`
          SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ${table} ORDER BY ordinal_position`;
        console.log(table);
        console.table(cols);
      }
      const [v] = await tx<{ n: number; max: number }[]>`SELECT count(*)::int AS n, coalesce(max(version), 0)::int AS max FROM form_records`;
      console.log(`form_records: ${v!.n} rows, version column present (max ${v!.max})`);
      const [seq] = await tx<{ last: string }[]>`SELECT last_value::text AS last FROM receipt_no_seq`;
      console.log(`receipt_no_seq at ${seq!.last}: the first block starts after it`);
      const [hseq] = await tx<{ last: string; called: boolean }[]>`SELECT last_value::text AS last, is_called AS called FROM hospital_no_seq`;
      console.log(`hospital_no_seq ${hseq!.called ? `at ${hseq!.last}` : `starts at ${hseq!.last}`}`);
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
