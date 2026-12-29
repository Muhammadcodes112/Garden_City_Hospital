/**
 * Step 56: find patient rows the case-file bug may have overwritten. READ ONLY:
 * runs in a read-only transaction and changes nothing; it reports, never corrects.
 *
 * What the bug wrote: Edit File -> Save on a case file whose body still held the
 * previously opened patient sent that patient's name, age, sex, DOB, phone, address,
 * next of kin, blood group, allergies, status and notes to the clicked patient's id.
 * The row kept its own hospital number and account. So we look for:
 *   1. copies: two patients with the same name and the same phone/address/next of kin;
 *   2. a patient whose name no longer matches their own account's holder name;
 *   3. impossible combinations: maternity on a male or a child under 12.
 * Forms store no copy of the patient (they join the row), so a damaged row is the
 * damage; each finding lists the forms attached to it.
 *
 *   npx tsx scripts/check-step56-damage.ts
 */
import "dotenv/config";
import postgres from "postgres";

type Row = { id: string; hospital_number: string | null; surname: string; first_names: string; age: string | null; sex: string | null; status: string | null; updated_at: Date; forms: number };

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  console.log(`Database: ${new URL(url).host.split(".")[0]}`);
  const sql = postgres(url, { max: 1, prepare: false });
  const cols = sql`p.id, p.hospital_number, p.surname, p.first_names, p.age, p.sex, p.status, p.updated_at,
    (select count(*)::int from form_records f where f.patient_id = p.id and f.deleted_at is null) as forms`;

  const found = await sql.begin("read only", async (tx) => {
    const copies = await tx<(Row & { twin: string })[]>`
      select ${cols}, q.hospital_number || ' ' || q.first_names || ' ' || q.surname as twin
      from patients p join patients q on q.id <> p.id
        and lower(trim(q.surname)) = lower(trim(p.surname)) and lower(trim(q.first_names)) = lower(trim(p.first_names))
        and (   (nullif(trim(p.phone), '') is not null and q.phone = p.phone)
             or (nullif(trim(p.address), '') is not null and lower(trim(q.address)) = lower(trim(p.address)))
             or (nullif(trim(p.next_of_kin_name), '') is not null and lower(trim(q.next_of_kin_name)) = lower(trim(p.next_of_kin_name))))
      order by p.surname, p.first_names, p.hospital_number`;
    const renamed = await tx<(Row & { holder: string })[]>`
      select ${cols}, a.holder_name as holder
      from patients p join accounts a on a.holder_patient_id = p.id
      where a.holder_name is not null
        and position(lower(trim(p.surname)) in lower(a.holder_name)) = 0
        and position(lower(split_part(trim(p.first_names), ' ', 1)) in lower(a.holder_name)) = 0
      order by p.updated_at desc`;
    const impossible = await tx<Row[]>`
      select ${cols} from patients p
      where p.status ilike '%maternity%'
        and (p.sex ilike 'm%' or (p.age ~ '^\\s*\\d+' and substring(p.age from '\\d+')::int < 12))
      order by p.updated_at desc`;
    return { copies, renamed, impossible };
  });
  await sql.end();

  const line = (r: Row) =>
    `${(r.hospital_number ?? "(no number)").padEnd(20)} ${`${r.first_names} ${r.surname}`.padEnd(30)} ${String(r.age ?? "—").padEnd(9)} ${String(r.sex ?? "—").padEnd(7)} ${String(r.status ?? "—").padEnd(24)} ${r.forms} form(s), changed ${r.updated_at.toISOString().slice(0, 10)}`;
  const section = <T extends Row>(title: string, rows: T[], extra: (r: T) => string) => {
    console.log(`\n${title}: ${rows.length}`);
    for (const r of rows) console.log(`  ${line(r)}  ${extra(r)}`);
  };
  section("1. Same name and same phone/address/next of kin as another patient", found.copies, (r) => `same as ${r.twin}`);
  section("2. Name differs from their own account's holder name", found.renamed, (r) => `account holder: ${r.holder}`);
  section("3. Maternity on a male or a child under 12", found.impossible, () => "");
  console.log("\nRead only: nothing was changed. Check each against the paper folder before correcting.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
