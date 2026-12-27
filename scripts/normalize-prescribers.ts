/**
 * Step 47: store prescriber / referring / reporting doctor names without a title and
 * in natural case ("DR AMINU" -> "Aminu", "Dr Amir" -> "Amir"); screens add one "Dr.".
 *
 *   npx tsx --env-file=.env scripts/normalize-prescribers.ts            # dry run: prints every change
 *   npx tsx --env-file=.env scripts/normalize-prescribers.ts --apply    # writes them, in one transaction
 *
 * Only the name field inside form_records.data changes; updated_at is left alone so the
 * records keep their place in every list. Run the dry run first and read it.
 */
import { db } from "../src/db";
import { sql } from "drizzle-orm";
import { stripDoctorTitle } from "../src/lib/doctor-title";

const FIELD = { prescription: "prescriberName", lab: "referringDoctor", medical_report: "doctorName" } as const;
const apply = process.argv.includes("--apply");

(async () => {
  const res: any = await db.execute(sql`select id, type, data from form_records`);
  const rows: { id: string; type: keyof typeof FIELD; data: Record<string, unknown> }[] = res.rows ?? res;
  const changes = rows
    .map((r) => {
      const key = FIELD[r.type];
      const before = typeof r.data?.[key] === "string" ? (r.data[key] as string) : "";
      return { id: r.id, type: r.type, key, before, after: stripDoctorTitle(before) };
    })
    .filter((c) => c.before !== c.after);

  const tally = new Map<string, number>();
  for (const c of changes) tally.set(`${c.type.padEnd(15)} ${JSON.stringify(c.before).padEnd(24)} -> ${JSON.stringify(c.after)}`, (tally.get(`${c.type.padEnd(15)} ${JSON.stringify(c.before).padEnd(24)} -> ${JSON.stringify(c.after)}`) ?? 0) + 1);
  for (const [line, n] of tally) console.log(`${line}   (${n})`);
  console.log(`\n${changes.length} of ${rows.length} records ${apply ? "will be" : "would be"} changed.`);

  if (apply && changes.length) {
    await db.transaction(async (tx) => {
      for (const c of changes) {
        await tx.execute(sql`update form_records set data = jsonb_set(data, ${`{${c.key}}`}::text[], to_jsonb(${c.after}::text)) where id = ${c.id}`);
      }
    });
    console.log("Applied.");
  } else if (!apply) {
    console.log("Dry run: nothing written. Add --apply to write.");
  }
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
