/**
 * Step 29 migration: one 'individual' account per existing patient, carrying
 * their file number over as hospital_no. Prints row counts before and after.
 *
 *   npx tsx scripts/migrate-accounts.ts                 dry run: migrate, count, roll back
 *   npx tsx scripts/migrate-accounts.ts --apply         migrate and commit
 *   npx tsx scripts/migrate-accounts.ts --down          dry run of the reversal
 *   npx tsx scripts/migrate-accounts.ts --down --apply  reverse and commit
 *
 * Everything runs in one transaction; any failed check rolls the whole thing back.
 */
import "dotenv/config";
import postgres from "postgres";
import { step29Counts, step29Down, step29Up, type Step29Counts } from "./step29-accounts";

class DryRun extends Error {}

function show(label: string, c: Step29Counts) {
  console.log(`\n${label}`);
  console.table({
    patients: c.patients,
    accounts: c.accounts,
    "patients without an account": c.patientsWithoutAccount,
    "patients whose number differs from their account's": c.patientsWithNumberMismatch,
    "ledger entries": c.entries,
  });
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const down = process.argv.includes("--down");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });

  console.log(`Step 29 ${down ? "ROLLBACK (down)" : "migration (up)"}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      show("Before", await step29Counts(tx));
      if (down) {
        await step29Down(tx);
      } else {
        const { created } = await step29Up(tx);
        console.log(`\nCreated ${created} individual account(s).`);
      }
      const after = await step29Counts(tx);
      show("After", after);
      if (!down && (after.patientsWithoutAccount !== 0 || after.patientsWithNumberMismatch !== 0 || (after.patients > 0 && after.accounts < 1))) {
        throw new Error("post-migration check failed; rolled back");
      }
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
