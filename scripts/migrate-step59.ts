/**
 * Step 59 migration: the laboratory role. Additive, and safe to run again.
 *   user_role            gains 'laboratory'. Nobody is given it: a super
 *                        admin sets it per account in Settings.
 *   activity_events      the actor-role CHECK accepts 'laboratory' (still NOT
 *                        VALID: old rows keep the role they were logged with).
 *   lab_work             one row per lab request the lab has touched: who
 *                        raised it if the lab did (no doctor ordered it), who
 *                        claimed it and when.
 *   lab_results          the results, APPEND-ONLY. A correction is a new row
 *                        pointing at the one it corrects (corrects_id), with a
 *                        reason; no row is ever changed. A row goes only with
 *                        its lab request (trash purge, patient deletion).
 *                        One first entry per request; one correction per entry.
 *
 *   npx tsx scripts/migrate-step59.ts            dry run: create, show, roll back
 *   npx tsx scripts/migrate-step59.ts --apply    create and commit
 *
 * Set DATABASE_URL to point it elsewhere (e.g. a Neon branch).
 */
import "dotenv/config";
import postgres from "postgres";

class DryRun extends Error {}

const ROLES = ["patient", "super_admin", "doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"];

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  console.log(`Step 59 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      // Usable once committed (Postgres won't use a new enum value in the transaction that adds it).
      await tx.unsafe(`ALTER TYPE "public"."user_role" ADD VALUE IF NOT EXISTS 'laboratory' BEFORE 'reception'`);

      await tx.unsafe(`
        ALTER TABLE "activity_events" DROP CONSTRAINT IF EXISTS "activity_events_actor_role_check";
        ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_actor_role_check"
          CHECK ("actor_role_at_time" IS NULL OR "actor_role_at_time" IN (${ROLES.map((r) => `'${r}'`).join(", ")})) NOT VALID;
      `);

      await tx`
        CREATE TABLE IF NOT EXISTS lab_work (
          form_record_id uuid PRIMARY KEY REFERENCES form_records(id) ON DELETE CASCADE,
          raised_by_lab boolean NOT NULL DEFAULT false,
          raised_by text REFERENCES "user"(id),
          claimed_by text REFERENCES "user"(id),
          claimed_at timestamptz,
          CHECK ((claimed_by IS NULL) = (claimed_at IS NULL))
        )`;

      await tx`
        CREATE TABLE IF NOT EXISTS lab_results (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          form_record_id uuid NOT NULL REFERENCES form_records(id) ON DELETE CASCADE,
          results jsonb NOT NULL,
          comment text NOT NULL DEFAULT '',
          entered_by text NOT NULL REFERENCES "user"(id),
          entered_by_name text NOT NULL,
          entered_at timestamptz NOT NULL DEFAULT now(),
          corrects_id uuid REFERENCES lab_results(id) ON DELETE CASCADE,
          correction_reason text,
          CHECK (corrects_id IS NULL OR length(trim(coalesce(correction_reason, ''))) > 0)
        )`;
      await tx`CREATE INDEX IF NOT EXISTS lab_results_request_idx ON lab_results (form_record_id, entered_at)`;
      await tx`CREATE UNIQUE INDEX IF NOT EXISTS lab_results_first_idx ON lab_results (form_record_id) WHERE corrects_id IS NULL`;
      await tx`CREATE UNIQUE INDEX IF NOT EXISTS lab_results_corrects_idx ON lab_results (corrects_id) WHERE corrects_id IS NOT NULL`;

      await tx.unsafe(`
        CREATE OR REPLACE FUNCTION lab_results_append_only() RETURNS trigger AS $BODY$
        BEGIN
          IF TG_OP = 'UPDATE' THEN
            RAISE EXCEPTION 'lab_results is append-only: enter a correction instead of changing result %', OLD.id;
          END IF;
          -- A delete is allowed only as part of deleting the lab request itself (ON DELETE CASCADE).
          IF EXISTS (SELECT 1 FROM form_records WHERE id = OLD.form_record_id) THEN
            RAISE EXCEPTION 'lab_results is append-only: result % stays while its lab request exists', OLD.id;
          END IF;
          RETURN OLD;
        END;
        $BODY$ LANGUAGE plpgsql;

        DROP TRIGGER IF EXISTS lab_results_append_only_trigger ON lab_results;
        CREATE TRIGGER lab_results_append_only_trigger
          BEFORE UPDATE OR DELETE ON lab_results
          FOR EACH ROW EXECUTE FUNCTION lab_results_append_only();
      `);

      const [labUsers] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE role::text = 'laboratory'`;
      console.log(`Accounts with the laboratory role: ${labUsers?.n ?? 0} (none are assigned by this migration)`);
      for (const table of ["lab_work", "lab_results"]) {
        const cols = await tx<{ column_name: string; data_type: string }[]>`
          SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ${table} ORDER BY ordinal_position`;
        console.log(table);
        console.table(cols);
      }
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
