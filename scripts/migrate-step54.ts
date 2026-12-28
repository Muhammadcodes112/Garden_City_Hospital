/**
 * Step 54 migration. Additive, and safe to run again: every statement checks first.
 *   Phase 1: device_outages, behind Settings → Offline.
 *   Phase 2: form_records.version, bumped by a trigger on every real change, so
 *            a draft edited on a PC from an older version is caught, not saved over;
 *            client_ops, the idempotency keys (a retried request is answered from here);
 *            sync_failures, work a PC gave up on, for the super admin.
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

      for (const table of ["device_outages", "client_ops", "sync_failures"]) {
        const cols = await tx<{ column_name: string; data_type: string }[]>`
          SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ${table} ORDER BY ordinal_position`;
        console.log(table);
        console.table(cols);
      }
      const [v] = await tx<{ n: number; max: number }[]>`SELECT count(*)::int AS n, coalesce(max(version), 0)::int AS max FROM form_records`;
      console.log(`form_records: ${v!.n} rows, version column present (max ${v!.max})`);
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
