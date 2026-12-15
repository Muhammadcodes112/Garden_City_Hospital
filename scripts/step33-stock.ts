/**
 * Step 33: pharmacy stock. Units on the drug catalogue (inventory_items),
 * batches, the append-only stock movement ledger, stock takes, and the
 * pharmacist role. Stock on hand is SUM(quantity) over non-voided movements:
 * nothing stores a quantity that could drift from them.
 *
 * Additive only. Idempotent; runs inside the caller's transaction
 * (scripts/migrate-step33.ts, `npm run db:migrate`, or the rolled-back test).
 * Note: Postgres can't USE a new enum value in the transaction that adds it,
 * so 'pharmacist' becomes usable once this has committed.
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

export type Step33Counts = { drugs: number; stocked: number; withDispenseUnit: number };

export async function step33Up(tx: Tx): Promise<Step33Counts> {
  const [{ fresh }] = await tx<{ fresh: boolean }[]>`
    SELECT NOT EXISTS (
      SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_items' AND column_name = 'dispense_unit'
    ) AS fresh`;

  await tx.unsafe(`ALTER TYPE "public"."user_role" ADD VALUE IF NOT EXISTS 'pharmacist'`);
  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'dispense_unit') THEN
        CREATE TYPE "public"."dispense_unit" AS ENUM('tablet', 'capsule', 'bottle', 'vial', 'ampoule', 'sachet', 'tube', 'bag', 'suppository');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'stock_movement_kind') THEN
        CREATE TYPE "public"."stock_movement_kind" AS ENUM('receipt', 'dispense', 'return', 'adjustment', 'expiry_writeoff', 'damage');
      END IF;
    END $$;

    -- Stock is counted in the unit that is DISPENSED; packs are converted when received.
    ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "dispense_unit" "dispense_unit";
    ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "pack_size" integer DEFAULT 1 NOT NULL;
    ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "reorder_level" integer DEFAULT 0 NOT NULL;
    -- Off until the pharmacy takes a drug into stock control (receiving it switches it on).
    ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "is_stocked" boolean DEFAULT false NOT NULL;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_stock_units_check') THEN
        ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_stock_units_check" CHECK (
          "pack_size" > 0 AND "reorder_level" >= 0 AND (NOT "is_stocked" OR "dispense_unit" IS NOT NULL)
        );
      END IF;
    END $$;

    -- A delivery. Its quantity_received is a record of the invoice, not a balance.
    CREATE TABLE IF NOT EXISTS "stock_batches" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "drug_id" uuid NOT NULL REFERENCES "public"."inventory_items"("id"),
      "batch_no" text NOT NULL CHECK (length(trim("batch_no")) > 0),
      "expiry_date" date NOT NULL,
      "quantity_received" integer NOT NULL CHECK ("quantity_received" > 0),
      -- What the hospital PAID per dispense unit. The price list is what it charges.
      "unit_cost_kobo" bigint NOT NULL CHECK ("unit_cost_kobo" >= 0),
      "supplier" text,
      "invoice_no" text,
      "received_at" timestamp with time zone DEFAULT now() NOT NULL,
      "received_by" text NOT NULL REFERENCES "public"."user"("id")
    );
    CREATE INDEX IF NOT EXISTS "stock_batches_drug_expiry_idx" ON "stock_batches" ("drug_id", "expiry_date");

    CREATE TABLE IF NOT EXISTS "stock_takes" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "taken_by" text NOT NULL REFERENCES "public"."user"("id"),
      "taken_at" timestamp with time zone DEFAULT now() NOT NULL,
      "note" text
    );

    CREATE TABLE IF NOT EXISTS "stock_take_lines" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "stock_take_id" uuid NOT NULL REFERENCES "public"."stock_takes"("id"),
      "drug_id" uuid NOT NULL REFERENCES "public"."inventory_items"("id"),
      "expected" integer NOT NULL,
      "counted" integer NOT NULL CHECK ("counted" >= 0),
      "variance" integer NOT NULL,
      "reason" text,
      CONSTRAINT "stock_take_lines_variance_check" CHECK (
        "variance" = "counted" - "expected" AND ("variance" = 0 OR length(trim(coalesce("reason", ''))) > 0)
      )
    );
    CREATE INDEX IF NOT EXISTS "stock_take_lines_take_idx" ON "stock_take_lines" ("stock_take_id");

    CREATE TABLE IF NOT EXISTS "stock_movements" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "drug_id" uuid NOT NULL REFERENCES "public"."inventory_items"("id"),
      -- Null: stock that left with no batch to come from (a negative balance) or a found surplus.
      "batch_id" uuid REFERENCES "public"."stock_batches"("id"),
      "kind" "stock_movement_kind" NOT NULL,
      "quantity" integer NOT NULL,
      "reason" text,
      "prescription_id" uuid REFERENCES "public"."form_records"("id") ON DELETE SET NULL,
      "receipt_id" uuid REFERENCES "public"."receipts"("id"),
      "patient_id" uuid REFERENCES "public"."patients"("id") ON DELETE SET NULL,
      "stock_take_id" uuid REFERENCES "public"."stock_takes"("id"),
      "moved_by" text NOT NULL REFERENCES "public"."user"("id"),
      "moved_at" timestamp with time zone DEFAULT now() NOT NULL,
      "voided_at" timestamp with time zone,
      "voided_by" text REFERENCES "public"."user"("id"),
      "void_reason" text,
      CONSTRAINT "stock_movements_sign_check" CHECK (
        "quantity" <> 0
        AND ("kind" NOT IN ('receipt', 'return') OR "quantity" > 0)
        AND ("kind" NOT IN ('dispense', 'expiry_writeoff', 'damage') OR "quantity" < 0)
        AND ("kind" NOT IN ('adjustment', 'expiry_writeoff', 'damage') OR length(trim(coalesce("reason", ''))) > 0)
      ),
      CONSTRAINT "stock_movements_void_check" CHECK (
        ("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
        OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND length(trim(coalesce("void_reason", ''))) > 0)
      )
    );
    CREATE INDEX IF NOT EXISTS "stock_movements_drug_idx" ON "stock_movements" ("drug_id", "moved_at");
    CREATE INDEX IF NOT EXISTS "stock_movements_batch_idx" ON "stock_movements" ("batch_id");
    CREATE INDEX IF NOT EXISTS "stock_movements_receipt_idx" ON "stock_movements" ("receipt_id") WHERE "receipt_id" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS "stock_movements_prescription_idx" ON "stock_movements" ("prescription_id") WHERE "prescription_id" IS NOT NULL;

    -- Append-only, the receipts/ledger discipline: a movement is only ever voided
    -- (the three void fields, once) or unlinked from a deleted patient or form.
    CREATE OR REPLACE FUNCTION stock_movements_guard() RETURNS trigger AS $BODY$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'stock movements are never deleted (movement %)', OLD.id;
      END IF;
      IF (to_jsonb(NEW) - 'patient_id' - 'prescription_id') = (to_jsonb(OLD) - 'patient_id' - 'prescription_id')
        AND (NEW.patient_id IS NULL OR NEW.patient_id IS NOT DISTINCT FROM OLD.patient_id)
        AND (NEW.prescription_id IS NULL OR NEW.prescription_id IS NOT DISTINCT FROM OLD.prescription_id)
        AND (to_jsonb(NEW) <> to_jsonb(OLD)) THEN
        RETURN NEW;
      END IF;
      IF OLD.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'stock movement % is already voided and cannot change', OLD.id;
      END IF;
      IF NEW.voided_at IS NULL
        OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
        RAISE EXCEPTION 'stock movement % can only be voided, not edited', OLD.id;
      END IF;
      RETURN NEW;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS stock_movements_guard_trigger ON "stock_movements";
    CREATE TRIGGER stock_movements_guard_trigger
      BEFORE UPDATE OR DELETE ON "stock_movements"
      FOR EACH ROW EXECUTE FUNCTION stock_movements_guard();

    -- Batches, stock takes and their lines are records: never edited or deleted.
    DROP TRIGGER IF EXISTS stock_movements_no_truncate_trigger ON "stock_movements";
    CREATE TRIGGER stock_movements_no_truncate_trigger BEFORE TRUNCATE ON "stock_movements" FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
    DROP TRIGGER IF EXISTS stock_batches_append_only_trigger ON "stock_batches";
    CREATE TRIGGER stock_batches_append_only_trigger BEFORE UPDATE OR DELETE OR TRUNCATE ON "stock_batches" FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
    DROP TRIGGER IF EXISTS stock_takes_append_only_trigger ON "stock_takes";
    CREATE TRIGGER stock_takes_append_only_trigger BEFORE UPDATE OR DELETE OR TRUNCATE ON "stock_takes" FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
    DROP TRIGGER IF EXISTS stock_take_lines_append_only_trigger ON "stock_take_lines";
    CREATE TRIGGER stock_take_lines_append_only_trigger BEFORE UPDATE OR DELETE OR TRUNCATE ON "stock_take_lines" FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

    -- The cashier dispenses through a sale (FEFO needs batches and expiries) but
    -- never sees what the hospital paid: unit_cost_kobo is left out of the grant.
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
        REVOKE ALL ON "stock_batches" FROM "cashier_app";
        GRANT SELECT ("id", "drug_id", "batch_no", "expiry_date", "quantity_received", "received_at") ON "stock_batches" TO "cashier_app";
        GRANT SELECT, INSERT ON "stock_movements" TO "cashier_app";
        GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "stock_movements" TO "cashier_app";
      END IF;
    END $$;
  `);

  // The catalogue's sale unit, where it is already a dispense unit.
  if (fresh) {
    await tx`
      UPDATE inventory_items SET dispense_unit = (CASE lower(trim(unit))
        WHEN 'tablet' THEN 'tablet' WHEN 'capsule' THEN 'capsule' WHEN 'bottle' THEN 'bottle'
        WHEN 'vial' THEN 'vial' WHEN 'ampoule' THEN 'ampoule' WHEN 'sachet' THEN 'sachet'
        WHEN 'tube' THEN 'tube' WHEN 'bag' THEN 'bag' WHEN 'suppository' THEN 'suppository'
      END)::dispense_unit
      WHERE dispense_unit IS NULL`;
  }

  const [counts] = await tx<Step33Counts[]>`
    SELECT count(*)::int AS drugs,
      count(*) FILTER (WHERE is_stocked)::int AS stocked,
      count(*) FILTER (WHERE dispense_unit IS NOT NULL)::int AS "withDispenseUnit"
    FROM inventory_items`;
  return counts!;
}
