import type postgres from "postgres";

type Tx = postgres.TransactionSql;

/**
 * Step 38: the Billing page's one search box matches a hospital number, the
 * holder, ANY member's name, or a phone, as a substring (ILIKE '%q%'). These
 * trigram indexes keep that an index scan at any size. Idempotent; pg_trgm is
 * already installed by migrate-db.ts (patients' surname/first_names/hospital
 * number already have theirs).
 */
export async function step38Up(tx: Tx): Promise<void> {
  await tx.unsafe(`
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE INDEX IF NOT EXISTS "accounts_hospital_no_trgm_idx" ON "accounts" USING gin ("hospital_no" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "accounts_display_name_trgm_idx" ON "accounts" USING gin ("display_name" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "accounts_holder_name_trgm_idx" ON "accounts" USING gin ("holder_name" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "accounts_holder_phone_trgm_idx" ON "accounts" USING gin ("holder_phone" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "patients_full_name_trgm_idx" ON "patients" USING gin ((first_names || ' ' || surname) gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "patients_phone_trgm_idx" ON "patients" USING gin ("phone" gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "patients_account_idx" ON "patients" ("account_id");
  `);
}
