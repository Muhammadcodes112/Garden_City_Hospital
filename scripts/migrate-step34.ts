/**
 * Step 34 migration: expenses and drug references for the money page.
 * Additive only (needs Step 33), so it
 * can go in before the Step 34 code is deployed.
 *
 *   npx tsx scripts/migrate-step34.ts           dry run: migrate, count, roll back
 *   npx tsx scripts/migrate-step34.ts --apply   migrate and commit
 */
import "dotenv/config";
import postgres from "postgres";
import { step34Up } from "./step34-finance";

class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });

  console.log(`Step 34 migration: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      console.log("\nAfter the migration:");
      console.table(await step34Up(tx));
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
