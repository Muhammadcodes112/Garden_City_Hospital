/**
 * Step 49 migration: one name format. People's names are stored without titles
 * and in natural case; screens add "Dr." for doctors (src/lib/doctor-title.ts).
 * New saves already go through personName / stripDoctorTitle; this fixes what
 * is stored. Only rows whose value changes are touched. It prints every change.
 *
 *   npx tsx scripts/migrate-step49.ts            dry run: change, show, roll back
 *   npx tsx scripts/migrate-step49.ts --apply    change and commit
 *
 * Set DATABASE_URL to point it elsewhere (e.g. a Neon branch).
 */
import "dotenv/config";
import postgres from "postgres";
import { personName } from "@/lib/person-name";
import { stripDoctorTitle } from "@/lib/doctor-title";

class DryRun extends Error {}

type Change = { table: string; column: string; id: string; from: string; to: string };

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  console.log(`Step 49 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  const changes: Change[] = [];
  try {
    await sql.begin(async (tx) => {
      // [table, column, how to clean it]. Blank values stay blank.
      const plan: [string, string, (s: string) => string][] = [
        ["patients", "surname", personName],
        ["patients", "first_names", personName],
        ["patients", "next_of_kin_name", personName],
        ["patients", "doctor", stripDoctorTitle],
        ["accounts", "holder_name", personName],
        ["user", "name", personName],
        ["doctors", "full_name", stripDoctorTitle],
      ];
      for (const [table, column, clean] of plan) {
        const rows = await tx<{ id: string; v: string }[]>`
          SELECT id::text AS id, ${tx(column)} AS v FROM ${tx(table)} WHERE ${tx(column)} IS NOT NULL AND ${tx(column)} <> ''`;
        for (const r of rows) {
          const to = clean(r.v);
          if (!to || to === r.v) continue; // never blank a name that had something in it
          changes.push({ table, column, id: r.id, from: r.v, to });
          await tx`UPDATE ${tx(table)} SET ${tx(column)} = ${to} WHERE id::text = ${r.id}`;
        }
      }
      console.table(changes.map(({ table, column, from, to }) => ({ table, column, from, to })));
      console.log(`${changes.length} value${changes.length === 1 ? "" : "s"} changed`);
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
