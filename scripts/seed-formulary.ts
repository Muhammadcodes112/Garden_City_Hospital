/**
 * Step 28: seeds Garden City's formulary (src/lib/formulary.ts) into the drug
 * catalogue (inventory_items) with in_formulary = true and NO price, so each
 * shows "Set price" and can't be sold until the pharmacy prices it.
 *
 *   npx tsx scripts/seed-formulary.ts          dry run: seeds inside a transaction, reports, rolls back
 *   npx tsx scripts/seed-formulary.ts --apply  seeds for real (after the pharmacist signs the list off)
 *
 * Idempotent: a drug already in the catalogue with the same name, strength and
 * form is left alone (it is not re-priced or re-flagged).
 */
import "dotenv/config";
import postgres from "postgres";
import { FORMULARY, FORM_DEFAULTS, drugDisplayName } from "../src/lib/formulary";

const apply = process.argv.includes("--apply");
class DryRun extends Error {}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, connect_timeout: 30, max: 1 });

  let inserted = 0;
  let existing = 0;
  let needPricing = 0;
  try {
    await sql.begin(async (tx) => {
      for (const e of FORMULARY) {
        const name = drugDisplayName(e);
        const strength = e.strength ?? "";
        const found = await tx`
          SELECT id FROM inventory_items
          WHERE name = ${name} AND coalesce(strength, '') = ${strength} AND form = ${e.form}
          LIMIT 1`;
        if (found.length) {
          existing++;
          continue;
        }
        const d = FORM_DEFAULTS[e.form];
        await tx`
          INSERT INTO inventory_items
            (name, category, unit, strength, dosage_form, unit_price, default_frequency, default_duration, is_available, form, in_formulary)
          VALUES
            (${name}, 'Medication', ${d.unit}, ${strength}, ${d.dosageForm}, 0, '', '', true, ${e.form}, true)`;
        inserted++;
      }
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM inventory_items WHERE in_formulary AND unit_price <= 0`;
      needPricing = n;
      if (!apply) throw new DryRun();
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  } finally {
    await sql.end();
  }

  console.log(`${apply ? "Seeded" : "Dry run (rolled back, nothing written)"}: ${FORMULARY.length} formulary drugs`);
  console.log(`  inserted: ${inserted}`);
  console.log(`  already in the catalogue: ${existing}`);
  console.log(`  formulary drugs needing a price: ${needPricing}`);
  if (!apply) console.log("Run with --apply once the pharmacist has signed off the list.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
