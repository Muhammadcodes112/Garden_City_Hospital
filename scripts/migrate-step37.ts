/**
 * Step 37 migration: admin -> doctor, 'admin' removed from user_role, the
 * folder-fee hand-off columns. NOT additive: the code before Step 37 checks
 * for 'admin', so apply this together with the Step 37 deploy.
 *
 *   npx tsx scripts/migrate-step37.ts                  dry run: migrate, print counts, roll back
 *   npx tsx scripts/migrate-step37.ts --apply          migrate and commit
 *   npx tsx scripts/migrate-step37.ts --down           dry run of the reversal
 *   npx tsx scripts/migrate-step37.ts --down --apply   reverse and commit
 *
 * Set DATABASE_URL to point it elsewhere (e.g. a Neon branch).
 */
import "dotenv/config";
import postgres from "postgres";
import { step37Down, step37Up } from "./step37-roles";

class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const down = process.argv.includes("--down");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });

  console.log(`Step 37 ${down ? "REVERSAL" : "migration"} on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      const res = down ? await step37Down(tx) : await step37Up(tx);
      const roles = [...new Set([...Object.keys(res.before), ...Object.keys(res.after)])].sort();
      console.log("\nUsers per role:");
      console.table(Object.fromEntries(roles.map((r) => [r, { before: res.before[r] ?? 0, after: res.after[r] ?? 0 }])));
      console.log(`user_role enum now: ${res.enumLabels.join(", ")}`);
      if ("accountsMarkedPaid" in res) console.log(`Existing accounts marked registration_paid: ${res.accountsMarkedPaid}`);
      const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE role::text = 'admin'`;
      console.log(`Users still 'admin': ${n}`);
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
