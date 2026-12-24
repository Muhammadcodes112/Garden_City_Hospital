/**
 * Step 37: the role rebuild, and registration handing off to the cashier.
 *
 *  - Every user with role 'admin' becomes 'doctor' (our admins are the
 *    doctors). super_admin, cashier, pharmacist and patient are untouched.
 *  - user_role is rebuilt WITHOUT 'admin', so it cannot come back by
 *    accident: Postgres can't drop an enum value, so a new type replaces it.
 *  - activity_events.actor_role_at_time becomes text. That log is
 *    append-only: rows written by an admin keep saying 'admin', truthfully. A
 *    NOT VALID check makes every NEW row carry one of today's roles.
 *  - accounts.registration_paid / registration_receipt_id: a new account
 *    starts unpaid and waits on the cashier's desk for its folder fee.
 *    Existing accounts are marked paid (they were registered under the old
 *    flow, which took the fee at the desk).
 *
 * Runs inside the caller's transaction. Idempotent. step37Down reverses it
 * (doctor -> admin; nurse/reception have no old equivalent and also go back
 * to admin, which the down's counts report).
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

const NEW_ROLES = ["patient", "super_admin", "doctor", "nurse", "reception", "cashier", "pharmacist"];
const OLD_ROLES = ["patient", "cashier", "admin", "super_admin", "pharmacist"];
const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(", ");

export async function roleCounts(tx: Tx): Promise<Record<string, number>> {
  const rows = await tx<{ role: string | null; n: number }[]>`
    SELECT role::text AS role, count(*)::int AS n FROM "user" GROUP BY 1 ORDER BY 1`;
  return Object.fromEntries(rows.map((r) => [r.role ?? "(null)", r.n]));
}

async function enumLabels(tx: Tx): Promise<string[]> {
  const rows = await tx<{ label: string }[]>`
    SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'user_role' ORDER BY e.enumsortorder`;
  return rows.map((r) => r.label);
}

export async function step37Up(tx: Tx): Promise<{ before: Record<string, number>; after: Record<string, number>; enumLabels: string[]; accountsMarkedPaid: number }> {
  const before = await roleCounts(tx);
  const labels = await enumLabels(tx);

  if (labels.includes("admin")) {
    // ALTER COLUMN TYPE is not an UPDATE: neither the deferred
    // ensure_super_admin_exists trigger nor the append-only guard fires.
    await tx.unsafe(`
      DROP TYPE IF EXISTS "public"."user_role_step37";
      CREATE TYPE "public"."user_role_step37" AS ENUM(${list(NEW_ROLES)});

      ALTER TABLE "user" ALTER COLUMN "role" DROP DEFAULT;
      ALTER TABLE "user" ALTER COLUMN "role" TYPE "public"."user_role_step37"
        USING (CASE "role"::text WHEN 'admin' THEN 'doctor' ELSE "role"::text END)::"public"."user_role_step37";
      ALTER TABLE "user" ALTER COLUMN "role" SET DEFAULT 'patient';

      ALTER TABLE "activity_events" ALTER COLUMN "actor_role_at_time" TYPE text USING "actor_role_at_time"::text;

      DROP TYPE "public"."user_role";
      ALTER TYPE "public"."user_role_step37" RENAME TO "user_role";
    `);
  }

  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_events_actor_role_check') THEN
        -- NOT VALID: history keeps 'admin'; new rows must be a current role.
        ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_actor_role_check"
          CHECK ("actor_role_at_time" IS NULL OR "actor_role_at_time" IN (${list(NEW_ROLES)})) NOT VALID;
      END IF;
    END $$;
  `);

  const hadColumn = (
    await tx`SELECT 1 FROM information_schema.columns WHERE table_name = 'accounts' AND column_name = 'registration_paid'`
  ).length > 0;
  let accountsMarkedPaid = 0;
  if (!hadColumn) {
    await tx.unsafe(`
      -- Existing accounts were registered (and their folder paid) under the old flow.
      ALTER TABLE "accounts" ADD COLUMN "registration_paid" boolean NOT NULL DEFAULT true;
      ALTER TABLE "accounts" ALTER COLUMN "registration_paid" SET DEFAULT false;
      ALTER TABLE "accounts" ADD COLUMN "registration_receipt_id" uuid REFERENCES "public"."receipts"("id");
      CREATE INDEX IF NOT EXISTS "accounts_registration_unpaid_idx" ON "accounts" ("opened_at") WHERE NOT "registration_paid";
    `);
    accountsMarkedPaid = (await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM accounts`)[0]!.n;
  }

  // The cashier takes the folder fee on its restricted connection.
  await tx.unsafe(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
        GRANT UPDATE ("registration_paid", "registration_receipt_id") ON "accounts" TO "cashier_app";
      END IF;
    END $$;
  `);

  return { before, after: await roleCounts(tx), enumLabels: await enumLabels(tx), accountsMarkedPaid };
}

export async function step37Down(tx: Tx): Promise<{ before: Record<string, number>; after: Record<string, number>; enumLabels: string[] }> {
  const before = await roleCounts(tx);
  const labels = await enumLabels(tx);

  await tx.unsafe(`
    ALTER TABLE "activity_events" DROP CONSTRAINT IF EXISTS "activity_events_actor_role_check";
    DROP INDEX IF EXISTS "accounts_registration_unpaid_idx";
    ALTER TABLE "accounts" DROP COLUMN IF EXISTS "registration_receipt_id";
    ALTER TABLE "accounts" DROP COLUMN IF EXISTS "registration_paid";
  `);

  if (!labels.includes("admin")) {
    await tx.unsafe(`
      DROP TYPE IF EXISTS "public"."user_role_step37";
      CREATE TYPE "public"."user_role_step37" AS ENUM(${list(OLD_ROLES)});

      ALTER TABLE "user" ALTER COLUMN "role" DROP DEFAULT;
      ALTER TABLE "user" ALTER COLUMN "role" TYPE "public"."user_role_step37"
        USING (CASE WHEN "role"::text IN ('doctor', 'nurse', 'reception') THEN 'admin' ELSE "role"::text END)::"public"."user_role_step37";
      ALTER TABLE "user" ALTER COLUMN "role" SET DEFAULT 'patient';

      -- Rows written after Step 37 by a doctor/nurse/reception read 'admin' again.
      ALTER TABLE "activity_events" ALTER COLUMN "actor_role_at_time" TYPE "public"."user_role_step37"
        USING (CASE WHEN "actor_role_at_time" IN ('doctor', 'nurse', 'reception') THEN 'admin' ELSE "actor_role_at_time" END)::"public"."user_role_step37";

      DROP TYPE "public"."user_role";
      ALTER TYPE "public"."user_role_step37" RENAME TO "user_role";
    `);
  }

  return { before, after: await roleCounts(tx), enumLabels: await enumLabels(tx) };
}
