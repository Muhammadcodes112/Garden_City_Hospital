/**
 * Step 48 migration: the app_errors table behind Settings → Errors. Additive:
 * code without Step 48 never touches it, and Step 48's code copes with it
 * missing (the Errors tab says so; reporting still goes to Sentry and email).
 *
 *   npx tsx scripts/migrate-step48.ts            dry run: create, show, roll back
 *   npx tsx scripts/migrate-step48.ts --apply    create and commit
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
  console.log(`Step 48 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      await tx`
        CREATE TABLE IF NOT EXISTS app_errors (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          occurred_at timestamptz NOT NULL DEFAULT now(),
          kind text NOT NULL,
          route text,
          role text,
          message text NOT NULL,
          sentry_event_id text,
          emailed_at timestamptz
        )`;
      await tx`CREATE INDEX IF NOT EXISTS app_errors_occurred_at_idx ON app_errors (occurred_at DESC)`;
      // The cashier connection writes here too when a receipt fails.
      const [{ exists }] = await tx<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') AS exists`;
      if (exists) await tx`GRANT SELECT, INSERT, UPDATE ON app_errors TO cashier_app`;
      const cols = await tx<{ column_name: string; data_type: string }[]>`
        SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'app_errors' ORDER BY ordinal_position`;
      console.table(cols);
      console.log(`cashier_app granted: ${exists}`);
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
