/**
 * Step 30: admissions, discharge bills (the Medical Bill) and the settings
 * behind the two printed documents. Idempotent; runs inside the caller's
 * transaction (`npm run db:migrate`, or the rolled-back test).
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

export async function step30Up(tx: Tx): Promise<void> {
  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'admission_status') THEN
        CREATE TYPE "public"."admission_status" AS ENUM('admitted', 'bill_pending', 'discharged');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'discharge_bill_status') THEN
        CREATE TYPE "public"."discharge_bill_status" AS ENUM('draft', 'awaiting_approval', 'approved', 'settled');
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS "admissions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_id" uuid NOT NULL REFERENCES "public"."patients"("id"),
      "account_id" uuid NOT NULL REFERENCES "public"."accounts"("id"),
      "ward" text NOT NULL CHECK (length(trim("ward")) > 0),
      "bed" text,
      "admitted_at" date NOT NULL,
      "discharged_at" date,
      "status" "public"."admission_status" DEFAULT 'admitted' NOT NULL,
      "discharge_bill_id" uuid,
      "admitted_by" text NOT NULL REFERENCES "public"."user"("id"),
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      CONSTRAINT "admissions_discharge_check" CHECK (
        ("status" = 'discharged') = ("discharged_at" IS NOT NULL)
        AND ("discharged_at" IS NULL OR "discharged_at" >= "admitted_at")
      )
    );
    -- One open stay per patient.
    CREATE UNIQUE INDEX IF NOT EXISTS "admissions_one_open_idx" ON "admissions" ("patient_id") WHERE "status" <> 'discharged';
    CREATE INDEX IF NOT EXISTS "admissions_account_idx" ON "admissions" ("account_id", "status");

    -- Bill numbers come only from this sequence, like receipts.
    CREATE SEQUENCE IF NOT EXISTS "discharge_bill_no_seq" AS bigint START WITH 1 MINVALUE 1 NO CYCLE;

    CREATE TABLE IF NOT EXISTS "discharge_bills" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "bill_no" bigint DEFAULT nextval('discharge_bill_no_seq') NOT NULL UNIQUE,
      "admission_id" uuid NOT NULL REFERENCES "public"."admissions"("id"),
      "account_id" uuid NOT NULL REFERENCES "public"."accounts"("id"),
      "patient_id" uuid NOT NULL REFERENCES "public"."patients"("id"),
      "total_bill_kobo" bigint NOT NULL CHECK ("total_bill_kobo" >= 0),
      "deposit_kobo" bigint NOT NULL,
      "balance_kobo" bigint NOT NULL,
      "snapshot" jsonb NOT NULL,
      "prepared_by" text NOT NULL REFERENCES "public"."user"("id"),
      "prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
      "approved_by" text REFERENCES "public"."user"("id"),
      "approved_at" timestamp with time zone,
      "supersedes_bill_id" uuid UNIQUE REFERENCES "public"."discharge_bills"("id"),
      "status" "public"."discharge_bill_status" DEFAULT 'awaiting_approval' NOT NULL,
      CONSTRAINT "discharge_bills_balance_check" CHECK ("balance_kobo" = "total_bill_kobo" - "deposit_kobo")
    );
    ALTER SEQUENCE "discharge_bill_no_seq" OWNED BY "discharge_bills"."bill_no";
    CREATE INDEX IF NOT EXISTS "discharge_bills_admission_idx" ON "discharge_bills" ("admission_id");

    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admissions_discharge_bill_id_fk') THEN
        ALTER TABLE "admissions" ADD CONSTRAINT "admissions_discharge_bill_id_fk"
          FOREIGN KEY ("discharge_bill_id") REFERENCES "public"."discharge_bills"("id");
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_entries_admission_id_fk') THEN
        ALTER TABLE "account_entries" ADD CONSTRAINT "account_entries_admission_id_fk"
          FOREIGN KEY ("admission_id") REFERENCES "public"."admissions"("id");
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS "account_entries_admission_idx" ON "account_entries" ("admission_id");

    -- A prepared bill is frozen: never deleted, and the only changes are its
    -- status moving forward and the approval being stamped once. A late
    -- charge needs a revised bill, which supersedes this one.
    CREATE OR REPLACE FUNCTION discharge_bills_guard() RETURNS trigger AS $BODY$
    DECLARE
      rank_old int;
      rank_new int;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'discharge bills are never deleted (bill %)', OLD.bill_no;
      END IF;
      IF (to_jsonb(NEW) - 'status' - 'approved_by' - 'approved_at') <> (to_jsonb(OLD) - 'status' - 'approved_by' - 'approved_at') THEN
        RAISE EXCEPTION 'bill % is frozen: prepare a revised bill instead', OLD.bill_no;
      END IF;
      IF OLD.approved_at IS NOT NULL AND (NEW.approved_at, NEW.approved_by) IS DISTINCT FROM (OLD.approved_at, OLD.approved_by) THEN
        RAISE EXCEPTION 'bill % is already approved', OLD.bill_no;
      END IF;
      rank_old := array_position(ARRAY['draft', 'awaiting_approval', 'approved', 'settled'], OLD.status::text);
      rank_new := array_position(ARRAY['draft', 'awaiting_approval', 'approved', 'settled'], NEW.status::text);
      IF rank_new < rank_old THEN
        RAISE EXCEPTION 'bill % cannot go back from % to %', OLD.bill_no, OLD.status, NEW.status;
      END IF;
      RETURN NEW;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS discharge_bills_guard_trigger ON "discharge_bills";
    CREATE TRIGGER discharge_bills_guard_trigger
      BEFORE UPDATE OR DELETE ON "discharge_bills"
      FOR EACH ROW EXECUTE FUNCTION discharge_bills_guard();
    DROP TRIGGER IF EXISTS discharge_bills_no_truncate_trigger ON "discharge_bills";
    CREATE TRIGGER discharge_bills_no_truncate_trigger
      BEFORE TRUNCATE ON "discharge_bills"
      FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

    -- Hospital-wide billing settings: one row.
    CREATE TABLE IF NOT EXISTS "billing_settings" (
      "id" text PRIMARY KEY DEFAULT 'default' NOT NULL CHECK ("id" = 'default'),
      "bill_approval_required" boolean DEFAULT true NOT NULL,
      "updated_by" text REFERENCES "public"."user"("id"),
      "updated_at" timestamp with time zone DEFAULT now() NOT NULL
    );
    INSERT INTO "billing_settings" ("id") VALUES ('default') ON CONFLICT DO NOTHING;

    -- The statement's middle columns: which ledger categories get a column, headed how, in what order.
    CREATE TABLE IF NOT EXISTS "statement_columns" (
      "category" "public"."account_entry_category" PRIMARY KEY NOT NULL,
      "label" text NOT NULL CHECK (length(trim("label")) > 0),
      "sort_order" integer NOT NULL DEFAULT 0,
      "enabled" boolean NOT NULL DEFAULT true
    );
    INSERT INTO "statement_columns" ("category", "label", "sort_order", "enabled") VALUES
      ('consultation', 'CONS', 1, true),
      ('lab', 'LAB', 2, true),
      ('drugs', 'DRUGS', 3, true),
      ('scan', 'SCANS', 4, false),
      ('admission', 'ADMISSION', 5, false),
      ('other', 'OTHER', 6, false)
    ON CONFLICT DO NOTHING;

    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
        GRANT SELECT, INSERT ON "admissions" TO "cashier_app";
        GRANT UPDATE ("status", "discharged_at", "discharge_bill_id") ON "admissions" TO "cashier_app";
        GRANT SELECT, INSERT ON "discharge_bills" TO "cashier_app";
        GRANT UPDATE ("status", "approved_by", "approved_at") ON "discharge_bills" TO "cashier_app";
        GRANT USAGE ON SEQUENCE "discharge_bill_no_seq" TO "cashier_app";
        GRANT SELECT ON "billing_settings", "statement_columns" TO "cashier_app";
        -- Admitting and discharging mirror the stay on the patient's status (the Inpatient tab).
        GRANT SELECT ("status", "phone") ON "patients" TO "cashier_app";
        GRANT UPDATE ("status", "updated_at") ON "patients" TO "cashier_app";
      END IF;
    END $$;
  `);
}
