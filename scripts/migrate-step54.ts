/**
 * Step 54 migration, phase 1: the device_outages table behind Settings →
 * Offline. Additive: code without Step 54 never touches it.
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
      const cols = await tx<{ column_name: string; data_type: string }[]>`
        SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'device_outages' ORDER BY ordinal_position`;
      console.table(cols);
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
