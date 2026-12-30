/**
 * Step 57 migration. Additive, and safe to run again: every statement checks first.
 *   notifications       one row per person told something: kind, words, where it
 *                       leads, read or not. dedupe_key stops a timed check
 *                       (medication due, a batch expiring) telling anyone twice.
 *   user_preferences    each person's own settings: kinds turned off, the sound,
 *                       a nurse's wards, text size.
 *   notification_checks one row: when the timed checks last ran, so they run at
 *                       most once a minute whichever server answers the poll.
 *   The white folder's name: "White folder — Single" becomes "White folder —
 *   Private". Same row, colour and price. Receipts and shift reports already
 *   issued keep the words they were printed with.
 *
 *   npx tsx scripts/migrate-step57.ts            dry run: create, show, roll back
 *   npx tsx scripts/migrate-step57.ts --apply    create and commit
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
  console.log(`Step 57 migration on ${new URL(process.env.DATABASE_URL).host}: ${apply ? "APPLYING" : "dry run, nothing is committed"}`);
  try {
    await sql.begin(async (tx) => {
      await tx`
        CREATE TABLE IF NOT EXISTS notifications (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          kind text NOT NULL,
          title text NOT NULL,
          body text NOT NULL DEFAULT '',
          link text,
          created_at timestamptz NOT NULL DEFAULT now(),
          read_at timestamptz,
          related_type text,
          related_id text,
          dedupe_key text
        )`;
      await tx`CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC)`;
      await tx`CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_idx ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL`;
      await tx`
        CREATE TABLE IF NOT EXISTS user_preferences (
          user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
          muted_kinds jsonb NOT NULL DEFAULT '[]'::jsonb,
          sound boolean,
          wards jsonb NOT NULL DEFAULT '[]'::jsonb,
          text_size text NOT NULL DEFAULT 'normal' CHECK (text_size IN ('normal', 'large', 'larger')),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`;
      await tx`
        CREATE TABLE IF NOT EXISTS notification_checks (
          id integer PRIMARY KEY CHECK (id = 1),
          checked_at timestamptz NOT NULL
        )`;
      await tx`INSERT INTO notification_checks (id, checked_at) VALUES (1, 'epoch') ON CONFLICT (id) DO NOTHING`;

      const renamed = await tx<{ id: string; price_kobo: string }[]>`
        UPDATE services SET name = 'White folder — Private'
        WHERE name = 'White folder — Single' AND folder_colour = 'white'
        RETURNING id, price_kobo::text`;
      const [white] = await tx<{ name: string; price_kobo: string }[]>`SELECT name, price_kobo::text FROM services WHERE folder_colour = 'white' LIMIT 1`;
      console.log(renamed.length ? `Renamed the white folder: now "${white?.name}", price unchanged (${Number(white?.price_kobo) / 100} naira)` : `White folder already "${white?.name ?? "(none)"}"`);

      for (const table of ["notifications", "user_preferences", "notification_checks"]) {
        const cols = await tx<{ column_name: string; data_type: string }[]>`
          SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ${table} ORDER BY ordinal_position`;
        console.log(table);
        console.table(cols);
      }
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
