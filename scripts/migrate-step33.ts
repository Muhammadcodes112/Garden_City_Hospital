/**
 * Step 33 migration: pharmacy stock (units, batches, movements, stock takes,
 * the pharmacist role). Additive only, so it
 * can go in before the Step 33 code is deployed.
 *
 *   npx tsx scripts/migrate-step33.ts           dry run: migrate, count, roll back
 *   npx tsx scripts/migrate-step33.ts --apply   migrate and commit
 */
import "dotenv/config";
import postgres from "postgres";
import { step33Up } from "./step33-stock";

class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });

  console.log(`Step 33 migration: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      console.log("\nDrugs after the migration:");
      console.table(await step33Up(tx));
      if (!apply) throw new DryRun();
    });
    console.log(apply ? "\nCommitted." : "");
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
    console.log("\nDry run: rolled back. Re-run with --apply to commit.");
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
