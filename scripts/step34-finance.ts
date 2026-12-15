/**
 * Step 34: the money page's one new record, expenses (append-only, voided
 * with a reason, never edited), and a drug reference on receipt lines and
 * ledger charges so drug revenue can be set against drug cost. Additive only.
 * Idempotent; runs inside the caller's transaction (scripts/migrate-step34.ts,
 * `npm run db:migrate`, or the rolled-back test). Needs Step 33.
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

export async function step34Up(tx: Tx): Promise<{ expenses: number }> {
  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'expense_category') THEN
        CREATE TYPE "public"."expense_category" AS ENUM('drug_purchase', 'consumables', 'salaries', 'utilities', 'diesel', 'rent', 'maintenance', 'equipment', 'transport', 'other');
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS "expenses" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "expense_date" date NOT NULL,
      "category" "expense_category" NOT NULL,
      "description" text NOT NULL CHECK (length(trim("description")) > 0),
      "amount_kobo" bigint NOT NULL CHECK ("amount_kobo" > 0),
      "payee" text,
      "payment_method" "payment_mode",
      "reference" text,
      -- Set on the drug purchase a received stock batch posts automatically (one per batch).
      "stock_batch_id" uuid UNIQUE REFERENCES "public"."stock_batches"("id"),
      "recorded_by" text NOT NULL REFERENCES "public"."user"("id"),
      "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
      "voided_at" timestamp with time zone,
      "voided_by" text REFERENCES "public"."user"("id"),
      "void_reason" text,
      CONSTRAINT "expenses_void_check" CHECK (
        ("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
        OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND length(trim(coalesce("void_reason", ''))) > 0)
      )
    );
    CREATE INDEX IF NOT EXISTS "expenses_date_idx" ON "expenses" ("expense_date");

    -- Append-only: the only change is a void (the three void fields, once).
    CREATE OR REPLACE FUNCTION expenses_guard() RETURNS trigger AS $BODY$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'expenses are never deleted (expense %)', OLD.id;
      END IF;
      IF OLD.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'expense % is already voided and cannot change', OLD.id;
      END IF;
      IF NEW.voided_at IS NULL
        OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
        RAISE EXCEPTION 'expense % can only be voided, not edited', OLD.id;
      END IF;
      RETURN NEW;
    END;
    $BODY$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS expenses_guard_trigger ON "expenses";
    CREATE TRIGGER expenses_guard_trigger BEFORE UPDATE OR DELETE ON "expenses" FOR EACH ROW EXECUTE FUNCTION expenses_guard();
    DROP TRIGGER IF EXISTS expenses_no_truncate_trigger ON "expenses";
    CREATE TRIGGER expenses_no_truncate_trigger BEFORE TRUNCATE ON "expenses" FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

    -- Which drug a desk line or a ledger charge was, so drug revenue meets drug cost.
    ALTER TABLE "receipt_lines" ADD COLUMN IF NOT EXISTS "drug_id" uuid REFERENCES "public"."inventory_items"("id");
    ALTER TABLE "account_entries" ADD COLUMN IF NOT EXISTS "drug_id" uuid REFERENCES "public"."inventory_items"("id");
    CREATE INDEX IF NOT EXISTS "receipt_lines_drug_idx" ON "receipt_lines" ("drug_id") WHERE "drug_id" IS NOT NULL;
  `);
  const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM expenses`;
  return { expenses: n };
}
