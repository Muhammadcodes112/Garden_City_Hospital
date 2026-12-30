import "dotenv/config";
import postgres from "postgres";
import { step29Up } from "./step29-accounts";
import { step30Up } from "./step30-admissions";
import { step31Up } from "./step31-billing";
import { step33Up } from "./step33-stock";
import { step34Up } from "./step34-finance";
import { step37Up } from "./step37-roles";
import { step38Up } from "./step38-billing";

async function migrate() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set");
  }

  const sql = postgres(process.env.DATABASE_URL, { prepare: false, connect_timeout: 30, max: 1 });

  console.log("Applying database migrations...");

  try {
    await sql.unsafe(`
      CREATE EXTENSION IF NOT EXISTS pg_trgm;

      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'account_deleted';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'admin_created';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'access_code_regenerated';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'access_code_updated';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'soft_deleted';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'restored';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'permanently_deleted';

      CREATE TABLE IF NOT EXISTS "access_code_settings" (
        "id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
        "period_seconds" integer DEFAULT 2592000 NOT NULL,
        "anchor_at" timestamp DEFAULT now() NOT NULL,
        "version" integer DEFAULT 1 NOT NULL,
        "updated_by" text,
        "updated_at" timestamp DEFAULT now() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS "failed_signups" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "ip_address" text,
        "email" text,
        "reason" text,
        "created_at" timestamp DEFAULT now() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS "two_factor" (
        "id" text PRIMARY KEY NOT NULL,
        "secret" text NOT NULL,
        "backup_codes" text NOT NULL,
        "user_id" text NOT NULL,
        "verified" boolean DEFAULT true,
        "failed_verification_count" integer DEFAULT 0,
        "locked_until" timestamp
      );

      ALTER TABLE "activity_logs" ALTER COLUMN "form_record_id" DROP NOT NULL;
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "impersonated_by" text;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'admin';
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banned" boolean DEFAULT false;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "ban_reason" text;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "ban_expires" timestamp;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean DEFAULT false;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;

      ALTER TABLE "form_records" ADD COLUMN IF NOT EXISTS "search_text" text DEFAULT '' NOT NULL;
      ALTER TABLE "form_records" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
      ALTER TABLE "form_records" ADD COLUMN IF NOT EXISTS "deleted_by" text;

      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "dob" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "marital_status" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "next_of_kin_name" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "next_of_kin_relationship" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "next_of_kin_phone" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "next_of_kin_address" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "x_ray_number" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "place_of_origin" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "tribe" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "occupation" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "religion" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "blood_group" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "rhesus" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "genotype" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "allergies" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'Outpatient';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "doctor" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "last_visit" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_status" text DEFAULT 'pending';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_confirmed_at" timestamp;
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_confirmed_by" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_amount" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_method" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_reference" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_evidence_url" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_evidence_name" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "payment_notes" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "insurance_scheme" text DEFAULT '';
      ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "case_file_data" jsonb DEFAULT '{}'::jsonb;

      CREATE INDEX IF NOT EXISTS "patients_payment_status_idx" ON "patients" ("payment_status");
    `);

    // Foreign keys & Indexes
    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'access_code_settings_updated_by_user_id_fk') THEN
          ALTER TABLE "access_code_settings" ADD CONSTRAINT "access_code_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'two_factor_user_id_user_id_fk') THEN
          ALTER TABLE "two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'form_records_deleted_by_user_id_fk') THEN
          ALTER TABLE "form_records" ADD CONSTRAINT "form_records_deleted_by_user_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      CREATE INDEX IF NOT EXISTS "failed_signups_ip_idx" ON "failed_signups" USING btree ("ip_address");
      CREATE INDEX IF NOT EXISTS "failed_signups_created_at_idx" ON "failed_signups" USING btree ("created_at");
      CREATE INDEX IF NOT EXISTS "two_factor_user_id_idx" ON "two_factor" USING btree ("user_id");
      CREATE INDEX IF NOT EXISTS "two_factor_secret_idx" ON "two_factor" USING btree ("secret");
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'super_admin_promoted';
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'super_admin_demoted';
      DROP INDEX IF EXISTS "unique_super_admin_idx";

      CREATE INDEX IF NOT EXISTS "form_records_deleted_at_idx" ON "form_records" USING btree ("deleted_at");
      CREATE INDEX IF NOT EXISTS "patients_surname_trgm_idx" ON "patients" USING gin ("surname" gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "patients_first_names_trgm_idx" ON "patients" USING gin ("first_names" gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "patients_hospital_number_trgm_idx" ON "patients" USING gin ("hospital_number" gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "form_records_search_text_trgm_idx" ON "form_records" USING gin ("search_text" gin_trgm_ops);
    `);

    // Backfill search_text for form records
    await sql.unsafe(`
      UPDATE "form_records" fr
      SET "search_text" = LOWER(
        CONCAT_WS(' ',
          p."surname",
          p."first_names",
          p."hospital_number",
          fr."data"->>'provisionalDiagnosis',
          fr."data"->>'referringDoctor',
          fr."data"->>'prescriberName',
          fr."data"->>'refNo',
          fr."data"->>'doctorName',
          fr."data"->>'hospitalClinic',
          fr."data"->>'wardClinic',
          fr."data"::text
        )
      )
      FROM "patients" p
      WHERE fr."patient_id" = p."id" AND (fr."search_text" IS NULL OR fr."search_text" = '');
    `);

    // Internal admin-to-admin messaging
    await sql.unsafe(`
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'message_sent';

      DO $$ BEGIN
        CREATE TYPE "public"."message_attachment_kind" AS ENUM('form_record', 'share_link', 'file');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;

      CREATE TABLE IF NOT EXISTS "conversations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "dm_key" text UNIQUE,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "last_message_at" timestamp DEFAULT now() NOT NULL
      );

      CREATE TABLE IF NOT EXISTS "conversation_participants" (
        "conversation_id" uuid NOT NULL,
        "user_id" text NOT NULL,
        "last_read_at" timestamp,
        "muted" boolean DEFAULT false NOT NULL,
        PRIMARY KEY ("conversation_id", "user_id")
      );

      CREATE TABLE IF NOT EXISTS "messages" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "conversation_id" uuid NOT NULL,
        "sender_id" text NOT NULL,
        "body" text,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "edited_at" timestamp,
        "deleted_at" timestamp
      );

      CREATE TABLE IF NOT EXISTS "message_attachments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "message_id" uuid NOT NULL,
        "kind" "public"."message_attachment_kind" NOT NULL,
        "form_record_id" uuid,
        "share_link_id" uuid,
        "file_url" text,
        "file_name" text,
        "file_size" integer,
        "mime_type" text
      );

      ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "conversation_id" uuid;
    `);

    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_conversation_id_conversations_id_fk') THEN
          ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_user_id_user_id_fk') THEN
          ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_conversation_id_conversations_id_fk') THEN
          ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_sender_id_user_id_fk') THEN
          ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_user_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_message_id_messages_id_fk') THEN
          ALTER TABLE "message_attachments" ADD CONSTRAINT "message_attachments_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_form_record_id_form_records_id_fk') THEN
          ALTER TABLE "message_attachments" ADD CONSTRAINT "message_attachments_form_record_id_form_records_id_fk" FOREIGN KEY ("form_record_id") REFERENCES "public"."form_records"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_share_link_id_share_links_id_fk') THEN
          ALTER TABLE "message_attachments" ADD CONSTRAINT "message_attachments_share_link_id_share_links_id_fk" FOREIGN KEY ("share_link_id") REFERENCES "public"."share_links"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_logs_conversation_id_conversations_id_fk') THEN
          ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;

      CREATE INDEX IF NOT EXISTS "conversations_last_message_at_idx" ON "conversations" USING btree ("last_message_at");
      CREATE INDEX IF NOT EXISTS "conversation_participants_user_id_idx" ON "conversation_participants" USING btree ("user_id");
      CREATE INDEX IF NOT EXISTS "messages_conversation_id_created_at_idx" ON "messages" USING btree ("conversation_id", "created_at" desc);

      -- A message must have a body, an attachment, or both. Postgres CHECK
      -- constraints can't reference other tables, so this is enforced with a
      -- deferred constraint trigger checked at transaction commit — this lets
      -- sendMessage() insert the message row then its attachment row(s) in
      -- the same transaction without tripping the check mid-transaction.
      CREATE OR REPLACE FUNCTION messages_require_content() RETURNS trigger AS $BODY$
      BEGIN
        IF NEW.body IS NULL AND NOT EXISTS (
          SELECT 1 FROM message_attachments WHERE message_id = NEW.id
        ) THEN
          RAISE EXCEPTION 'message % must have a body or at least one attachment', NEW.id;
        END IF;
        RETURN NEW;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS messages_require_content_trigger ON "messages";
      CREATE CONSTRAINT TRIGGER messages_require_content_trigger
        AFTER INSERT OR UPDATE ON "messages"
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION messages_require_content();
    `);

    // Internal record-sharing (Step 14): log who sent which record to whom.
    await sql.unsafe(`
      ALTER TYPE "public"."activity_action" ADD VALUE IF NOT EXISTS 'record_shared_internally';
    `);

    // Pharmacy pricing inventory (added to schema.ts in 8184eeb but never
    // migrated — the table never existed, so inventory reads/writes were
    // silently failing and getting swallowed by seedInventoryIfNeeded()'s
    // try/catch).
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "inventory_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "name" text NOT NULL,
        "category" text DEFAULT 'Medication' NOT NULL,
        "unit" text DEFAULT 'Tablet',
        "strength" text DEFAULT '',
        "dosage_form" text DEFAULT 'Oral',
        "unit_price" integer DEFAULT 0 NOT NULL,
        "default_frequency" text DEFAULT 'TDS (3x daily)',
        "default_duration" text DEFAULT '5 days',
        "stock_quantity" integer DEFAULT 100,
        "is_available" boolean DEFAULT true NOT NULL,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS "inventory_items_category_idx" ON "inventory_items" USING btree ("category");
      CREATE INDEX IF NOT EXISTS "inventory_items_name_idx" ON "inventory_items" USING btree ("name");
    `);

    // Step 16: patient accounts + role enum, super-admin audit trail, and a
    // DB-level backstop ensuring at least one super_admin always exists.
    //
    // This UPDATE runs in its own transaction (own sql.unsafe() call) and
    // deliberately BEFORE the trigger exists: once ensure_super_admin_exists_trigger
    // is created below, any UPDATE on "user" queues a deferred trigger event
    // for the rest of that transaction, and Postgres refuses to ALTER TABLE
    // "user" (e.g. the ADD COLUMNs further down) while a trigger event on it
    // is still pending — so this must fully commit first.
    await sql.unsafe(`
      -- Only normalize legacy text data if the column hasn't been converted to enum yet.
      -- Previously this ran unconditionally and reset all cashiers and patients to 'admin'!
      DO $$ BEGIN
        IF (SELECT data_type FROM information_schema.columns WHERE table_name = 'user' AND column_name = 'role') = 'text' THEN
          UPDATE "user" SET role = 'admin' WHERE role IS DISTINCT FROM 'super_admin';
        END IF;
      END $$;
    `);

    await sql.unsafe(`
      DO $$ BEGIN
        CREATE TYPE "public"."user_role" AS ENUM('patient', 'admin', 'super_admin');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;

      -- Only the first run needs to convert the column; re-running
      -- ALTER COLUMN TYPE against an already-enum column (with the
      -- constraint trigger below in place) errors, so guard it.
      DO $$ BEGIN
        IF (SELECT data_type FROM information_schema.columns WHERE table_name = 'user' AND column_name = 'role') = 'text' THEN
          ALTER TABLE "user" ALTER COLUMN "role" DROP DEFAULT;
          ALTER TABLE "user" ALTER COLUMN "role" TYPE "public"."user_role" USING role::text::"public"."user_role";
          ALTER TABLE "user" ALTER COLUMN "role" SET DEFAULT 'patient';
        END IF;
      END $$;

      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "promoted_by" text;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "promoted_at" timestamp;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "role_changed_reason" text;

      ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "target_user_id" text;
      ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "old_role" text;
      ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "new_role" text;
      ALTER TABLE "activity_logs" ADD COLUMN IF NOT EXISTS "reason" text;
    `);

    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_promoted_by_user_id_fk') THEN
          ALTER TABLE "user" ADD CONSTRAINT "user_promoted_by_user_id_fk" FOREIGN KEY ("promoted_by") REFERENCES "public"."user"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_logs_target_user_id_user_id_fk') THEN
          ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_target_user_id_user_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."user"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
        END IF;
      END $$;

      -- Already dropped in an earlier migration (kept here as a documented,
      -- idempotent no-op per Step 16's instruction to confirm it's gone).
      DROP INDEX IF EXISTS "unique_super_admin_idx";

      -- DB-level backstop: a single-row unique index can't express "at least
      -- one must exist", so this is a deferred constraint trigger (same
      -- pattern as messages_require_content_trigger above) that runs at
      -- transaction commit, after all statements in the role-change
      -- transaction have applied — a promote-then-demote within one
      -- transaction is fine as long as the end state has >= 1 super_admin.
      CREATE OR REPLACE FUNCTION ensure_super_admin_exists() RETURNS trigger AS $BODY$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM "user" WHERE role = 'super_admin' AND deleted_at IS NULL
        ) THEN
          RAISE EXCEPTION 'At least one super_admin must exist at all times';
        END IF;
        RETURN NULL;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS ensure_super_admin_exists_trigger ON "user";
      CREATE CONSTRAINT TRIGGER ensure_super_admin_exists_trigger
        AFTER UPDATE OR DELETE ON "user"
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW
        EXECUTE FUNCTION ensure_super_admin_exists();
    `);

    // Step 16 D: patient sign-up fields + hard rate limiting.
    await sql.unsafe(`
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "phone" text;

      CREATE TABLE IF NOT EXISTS "signup_attempts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "ip_address" text NOT NULL,
        "email" text NOT NULL,
        "created_at" timestamp DEFAULT now() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS "signup_attempts_ip_idx" ON "signup_attempts" USING btree ("ip_address");
      CREATE INDEX IF NOT EXISTS "signup_attempts_email_idx" ON "signup_attempts" USING btree ("email");
      CREATE INDEX IF NOT EXISTS "signup_attempts_created_at_idx" ON "signup_attempts" USING btree ("created_at");
    `);

    // Step 17: append-only activity log.
    await sql.unsafe(`
      DO $$ BEGIN
        CREATE TYPE "public"."activity_category" AS ENUM('auth', 'records', 'sharing', 'messages', 'appointments', 'accounts');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;

      CREATE TABLE IF NOT EXISTS "activity_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "occurred_at" timestamptz DEFAULT now() NOT NULL,
        "actor_id" text,
        "actor_role_at_time" "public"."user_role",
        "actor_label" text,
        "category" "public"."activity_category" NOT NULL,
        "action" text NOT NULL,
        "target_type" text,
        "target_id" text,
        "summary" text NOT NULL,
        "ip_hash" text,
        "user_agent" text,
        "metadata" jsonb DEFAULT '{}'::jsonb
      );

      CREATE INDEX IF NOT EXISTS "activity_events_occurred_at_idx" ON "activity_events" USING btree ("occurred_at" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_actor_occurred_idx" ON "activity_events" USING btree ("actor_id", "occurred_at" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_category_occurred_idx" ON "activity_events" USING btree ("category", "occurred_at" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_occurred_id_idx" ON "activity_events" USING btree ("occurred_at" DESC, "id" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_category_occurred_id_idx" ON "activity_events" USING btree ("category", "occurred_at" DESC, "id" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_actor_occurred_id_idx" ON "activity_events" USING btree ("actor_id", "occurred_at" DESC, "id" DESC);
      CREATE INDEX IF NOT EXISTS "activity_events_metadata_gin_idx" ON "activity_events" USING gin ("metadata");
      CREATE INDEX IF NOT EXISTS "activity_events_summary_trgm_idx" ON "activity_events" USING gin ("summary" gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "activity_events_actor_label_trgm_idx" ON "activity_events" USING gin ("actor_label" gin_trgm_ops);
    `);

    // Append-only enforcement. UPDATE is never permitted, full stop — not
    // even the retention job ever needs it. DELETE is blocked UNLESS the
    // caller explicitly opts in for the current transaction only
    // (SET LOCAL app.allow_retention_delete = 'true'), which is exactly
    // what scripts/retention-activity-events.ts does, and only after it has
    // confirmed the archive write succeeded. Nothing else in the app ever
    // sets that flag.
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION activity_events_append_only() RETURNS trigger AS $BODY$
      BEGIN
        IF TG_OP = 'DELETE' AND current_setting('app.allow_retention_delete', true) = 'true' THEN
          RETURN NULL;
        END IF;
        RAISE EXCEPTION 'activity_events is append-only: % is not permitted', TG_OP;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS activity_events_append_only_trigger ON "activity_events";
      CREATE TRIGGER activity_events_append_only_trigger
        BEFORE UPDATE OR DELETE ON "activity_events"
        FOR EACH STATEMENT
        EXECUTE FUNCTION activity_events_append_only();
    `);

    // -------------------------------------------------------------------------
    // Step 18: Public & Staff Appointments Schema Migration
    // -------------------------------------------------------------------------
    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'appointment_status') THEN
          CREATE TYPE "public"."appointment_status" AS ENUM(
            'booked', 'arrived', 'in_consultation', 'completed', 'cancelled', 'no_show'
          );
        END IF;
      END $$;

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'appointment_booked_by') THEN
          CREATE TYPE "public"."appointment_booked_by" AS ENUM('patient', 'staff');
        END IF;
      END $$;

      CREATE TABLE IF NOT EXISTS "doctors" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
        "full_name" text NOT NULL,
        "specialty" text NOT NULL,
        "active" boolean DEFAULT true NOT NULL,
        "slot_minutes" integer DEFAULT 30 NOT NULL,
        "buffer_minutes" integer DEFAULT 0 NOT NULL,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );

      CREATE INDEX IF NOT EXISTS "doctors_active_idx" ON "doctors" ("active");
      CREATE INDEX IF NOT EXISTS "doctors_specialty_idx" ON "doctors" ("specialty");

      CREATE TABLE IF NOT EXISTS "doctor_schedules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "doctor_id" uuid NOT NULL REFERENCES "doctors"("id") ON DELETE CASCADE,
        "weekday" integer NOT NULL,
        "starts_at" text NOT NULL,
        "ends_at" text NOT NULL,
        "effective_from" timestamptz,
        "effective_to" timestamptz,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );

      CREATE INDEX IF NOT EXISTS "doctor_schedules_doctor_weekday_idx" ON "doctor_schedules" ("doctor_id", "weekday");

      CREATE TABLE IF NOT EXISTS "doctor_time_off" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "doctor_id" uuid NOT NULL REFERENCES "doctors"("id") ON DELETE CASCADE,
        "starts_at" timestamptz NOT NULL,
        "ends_at" timestamptz NOT NULL,
        "reason" text,
        "created_at" timestamptz DEFAULT now() NOT NULL
      );

      CREATE INDEX IF NOT EXISTS "doctor_time_off_doctor_idx" ON "doctor_time_off" ("doctor_id");

      CREATE TABLE IF NOT EXISTS "appointments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "patient_user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
        "patient_name" text NOT NULL,
        "patient_phone" text NOT NULL,
        "patient_email" text,
        "doctor_id" uuid NOT NULL REFERENCES "doctors"("id") ON DELETE RESTRICT,
        "starts_at" timestamptz NOT NULL,
        "ends_at" timestamptz NOT NULL,
        "status" "appointment_status" DEFAULT 'booked' NOT NULL,
        "reason" text,
        "note" text,
        "booked_by" "appointment_booked_by" DEFAULT 'patient' NOT NULL,
        "booked_by_user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL,
        "cancelled_at" timestamptz,
        "cancelled_reason" text
      );

      -- CRITICAL PARTIAL UNIQUE INDEX TO PREVENT DOUBLE-BOOKING IN THE DATABASE
      CREATE UNIQUE INDEX IF NOT EXISTS "appointments_doctor_slot_unique_idx"
        ON "appointments" ("doctor_id", "starts_at")
        WHERE "status" NOT IN ('cancelled', 'no_show');

      CREATE INDEX IF NOT EXISTS "appointments_patient_user_idx" ON "appointments" ("patient_user_id");
      CREATE INDEX IF NOT EXISTS "appointments_starts_at_idx" ON "appointments" ("starts_at");
      CREATE INDEX IF NOT EXISTS "appointments_doctor_status_idx" ON "appointments" ("doctor_id", "status");

      CREATE TABLE IF NOT EXISTS "sms_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "recipient" text NOT NULL,
        "message" text NOT NULL,
        "provider" text DEFAULT 'termii' NOT NULL,
        "status" text DEFAULT 'sent' NOT NULL,
        "error_message" text,
        "appointment_id" uuid REFERENCES "appointments"("id") ON DELETE SET NULL,
        "created_at" timestamptz DEFAULT now() NOT NULL
      );

      CREATE INDEX IF NOT EXISTS "sms_logs_created_at_idx" ON "sms_logs" ("created_at");
    `);

    // Seed doctors and default weekly schedules if none exist
    const [{ count: doctorCount }] = await sql`SELECT count(*)::int as count FROM doctors`;
    if (doctorCount === 0) {
      console.log("Seeding initial doctors and weekly schedules...");
      const seededDoctors = [
        { name: "Dr. Ibrahim Musa", specialty: "Cardiology", slot: 30 },
        { name: "Dr. Fatima Abdullahi", specialty: "Pediatrics", slot: 30 },
        { name: "Dr. Sarah Usman", specialty: "Obstetrics & Gynecology", slot: 30 },
        { name: "Dr. Ahmed Bello", specialty: "General Medicine", slot: 30 },
        { name: "Dr. Ngozi Eze", specialty: "Ophthalmology", slot: 30 },
      ];

      for (const doc of seededDoctors) {
        const [insertedDoc] = await sql`
          INSERT INTO doctors (full_name, specialty, slot_minutes, active)
          VALUES (${doc.name}, ${doc.specialty}, ${doc.slot}, true)
          RETURNING id;
        `;

        // Monday to Friday: 09:00 - 17:00 (weekdays 1 to 5)
        for (let weekday = 1; weekday <= 5; weekday++) {
          await sql`
            INSERT INTO doctor_schedules (doctor_id, weekday, starts_at, ends_at)
            VALUES (${insertedDoc.id}, ${weekday}, '09:00', '17:00');
          `;
        }
        // Saturday: 10:00 - 14:00 (weekday 6)
        await sql`
          INSERT INTO doctor_schedules (doctor_id, weekday, starts_at, ends_at)
          VALUES (${insertedDoc.id}, 6, '10:00', '14:00');
        `;
      }
      console.log("Seeded 5 doctors with Monday-Saturday schedules.");
    }

    // Doctor/staff signature image, reused automatically on every new form.
    await sql.unsafe(`
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "signature_url" text;
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "signature_updated_at" timestamp;
    `);

    // Bulk "send patient file to colleague(s)" — a new message attachment
    // kind pointing at a patient row, alongside the existing form_record/
    // share_link/file kinds.
    await sql.unsafe(`
      ALTER TYPE "public"."message_attachment_kind" ADD VALUE IF NOT EXISTS 'patient_file';
      ALTER TABLE "message_attachments" ADD COLUMN IF NOT EXISTS "patient_id" uuid;
    `);

    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_patient_id_patients_id_fk') THEN
          ALTER TABLE "message_attachments" ADD CONSTRAINT "message_attachments_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
        END IF;
      END $$;
    `);

    // Medication administration chart (given / not given per dose round).
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "medication_administrations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "form_record_id" uuid NOT NULL REFERENCES "public"."form_records"("id") ON DELETE cascade,
        "item_id" text NOT NULL,
        "drug_label" text NOT NULL,
        "date" text NOT NULL,
        "slot" text NOT NULL,
        "given" boolean NOT NULL,
        "reason" text,
        "recorded_by" text REFERENCES "public"."user"("id"),
        "recorded_by_name" text NOT NULL,
        "recorded_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "medication_administrations_dose_unique_idx"
        ON "medication_administrations" ("form_record_id", "item_id", "date", "slot");
    `);

    // Payment history: one row per cashier confirmation. Backfills each
    // currently-paid patient's existing payment as their first history row.
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "patient_payments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "patient_id" uuid NOT NULL REFERENCES "public"."patients"("id") ON DELETE cascade,
        "amount" text DEFAULT '',
        "method" text DEFAULT '',
        "reference" text DEFAULT '',
        "notes" text DEFAULT '',
        "evidence_url" text DEFAULT '',
        "evidence_name" text DEFAULT '',
        "confirmed_by" text DEFAULT '',
        "confirmed_at" timestamp DEFAULT now() NOT NULL,
        "reverted_at" timestamp
      );
      CREATE INDEX IF NOT EXISTS "patient_payments_patient_id_idx" ON "patient_payments" ("patient_id");

      INSERT INTO "patient_payments" ("patient_id", "amount", "method", "reference", "notes", "evidence_url", "evidence_name", "confirmed_by", "confirmed_at")
      SELECT p."id", p."payment_amount", p."payment_method", p."payment_reference", p."payment_notes",
             p."payment_evidence_url", p."payment_evidence_name", p."payment_confirmed_by",
             COALESCE(p."payment_confirmed_at", p."updated_at")
      FROM "patients" p
      WHERE p."payment_status" = 'paid'
        AND NOT EXISTS (SELECT 1 FROM "patient_payments" pp WHERE pp."patient_id" = p."id");
    `);

    // Vital signs history (BP, pulse, temperature, SpO2) per patient.
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "patient_vitals" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "patient_id" uuid NOT NULL REFERENCES "public"."patients"("id") ON DELETE cascade,
        "blood_pressure" text,
        "pulse" integer,
        "temperature" text,
        "spo2" integer,
        "notes" text,
        "recorded_by" text REFERENCES "public"."user"("id"),
        "recorded_by_name" text NOT NULL,
        "recorded_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS "patient_vitals_patient_recorded_idx" ON "patient_vitals" ("patient_id", "recorded_at");
    `);

    // Billing activity category (price list changes, and later receipts).
    await sql.unsafe(`ALTER TYPE "public"."activity_category" ADD VALUE IF NOT EXISTS 'billing';`);

    // Service catalogue & price list. Amounts are integer kobo (bigint).
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "service_categories" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "name" text NOT NULL UNIQUE,
        "sort_order" integer DEFAULT 0 NOT NULL,
        "active" boolean DEFAULT true NOT NULL
      );

      CREATE TABLE IF NOT EXISTS "services" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "category_id" uuid NOT NULL REFERENCES "public"."service_categories"("id"),
        "name" text NOT NULL,
        "code" text,
        "price_kobo" bigint DEFAULT 0 NOT NULL CHECK ("price_kobo" >= 0),
        "folder_colour" text,
        "allow_custom_amount" boolean DEFAULT false NOT NULL,
        "sort_order" integer DEFAULT 0 NOT NULL,
        "active" boolean DEFAULT true NOT NULL,
        "notes" text,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "services_category_name_unique_idx" ON "services" ("category_id", "name");

      CREATE TABLE IF NOT EXISTS "service_price_history" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "service_id" uuid NOT NULL REFERENCES "public"."services"("id"),
        "old_price_kobo" bigint NOT NULL,
        "new_price_kobo" bigint NOT NULL,
        "changed_by" text REFERENCES "public"."user"("id"),
        "changed_at" timestamp with time zone DEFAULT now() NOT NULL,
        "reason" text NOT NULL
      );
      CREATE INDEX IF NOT EXISTS "service_price_history_service_idx" ON "service_price_history" ("service_id", "changed_at");
    `);

    // Reconcile CACHMA -> KACHMA if previously seeded under CACHMA.
    await sql.unsafe(`
      DO $$
      DECLARE
        kachma_id uuid;
        cachma_id uuid;
      BEGIN
        SELECT id INTO kachma_id FROM services WHERE name = 'Yellow folder — KACHMA' LIMIT 1;
        SELECT id INTO cachma_id FROM services WHERE name = 'Yellow folder — CACHMA' LIMIT 1;

        IF cachma_id IS NOT NULL AND kachma_id IS NOT NULL THEN
          -- Both exist: archive the old CACHMA row so FK references stay valid without violating unique index.
          UPDATE services SET active = false, name = 'Yellow folder — CACHMA (archived)' WHERE id = cachma_id;
        ELSIF cachma_id IS NOT NULL THEN
          -- Only CACHMA exists: rename it to KACHMA.
          UPDATE services SET name = 'Yellow folder — KACHMA' WHERE id = cachma_id;
        END IF;
      END $$;
    `);

    // Seed the catalogue. Insert-if-missing only: re-running never duplicates
    // a service or overwrites a price the hospital has since set.
    // price 0 = not yet known ("needs price" in the UI).
    const catalogue: {
      category: string;
      items: { name: string; naira: number; folderColour?: string; allowCustomAmount?: boolean }[];
    }[] = [
      {
        category: "Registration (folders)",
        items: [
          { name: "White folder — Private", naira: 5000, folderColour: "white" },
          { name: "Pink folder — Family", naira: 10000, folderColour: "pink" },
          { name: "Green folder — Dr. Mrs.", naira: 0, folderColour: "green" },
          { name: "Yellow folder — KACHMA", naira: 0, folderColour: "yellow" },
          { name: "Blue folder — NHIS", naira: 0, folderColour: "blue" },
          { name: "Gynaecology (GYU)", naira: 17000 },
          { name: "ANC registration", naira: 65000 },
        ],
      },
      {
        category: "Scans",
        items: [
          { name: "Scan — General Doctor", naira: 5000 },
          { name: "Scan — Dr. Mrs.", naira: 10000 },
          { name: "Egg scan", naira: 25000 },
          { name: "Breast scan", naira: 7500 },
        ],
      },
      {
        category: "Consultation",
        items: [
          { name: "General Doctor", naira: 0 },
          { name: "Dr. Mrs.", naira: 0 },
          { name: "Dr. Amir", naira: 0 },
          { name: "Other doctor", naira: 0 },
        ],
      },
      {
        category: "Other",
        items: [
          { name: "Lab Test / Investigation", naira: 0 },
          { name: "X-Ray", naira: 0 },
          { name: "ECG", naira: 0 },
          { name: "Drugs", naira: 0 },
          { name: "Vaccine", naira: 0 },
          { name: "Antenatal", naira: 0 },
          { name: "Admission", naira: 0 },
          { name: "Discharge", naira: 0 },
          { name: "Delivery deposit", naira: 0 },
          { name: "Plaster", naira: 0 },
          { name: "Others", naira: 0, allowCustomAmount: true },
        ],
      },
    ];

    for (const [catIndex, cat] of catalogue.entries()) {
      await sql`
        INSERT INTO service_categories (name, sort_order)
        VALUES (${cat.category}, ${catIndex})
        ON CONFLICT (name) DO NOTHING;
      `;
      const [{ id: categoryId }] = await sql`SELECT id FROM service_categories WHERE name = ${cat.category};`;
      for (const [itemIndex, item] of cat.items.entries()) {
        await sql`
          INSERT INTO services (category_id, name, price_kobo, folder_colour, allow_custom_amount, sort_order)
          VALUES (${categoryId}, ${item.name}, ${item.naira * 100}, ${item.folderColour ?? null}, ${item.allowCustomAmount ?? false}, ${itemIndex})
          ON CONFLICT (category_id, name) DO NOTHING;
        `;
      }
    }
    console.log("Service catalogue ready.");

    // Step 21: cashier role, shifts and receipts.
    await sql.unsafe(`
      ALTER TYPE "public"."user_role" ADD VALUE IF NOT EXISTS 'cashier';

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_mode') THEN
          CREATE TYPE "public"."payment_mode" AS ENUM('cash', 'transfer', 'pos', 'cheque');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'receipt_status') THEN
          CREATE TYPE "public"."receipt_status" AS ENUM('issued', 'voided');
        END IF;
      END $$;

      -- Receipt numbers come ONLY from this sequence: concurrent cashiers can
      -- never collide, and a consumed number is never reused (even if the
      -- issuing transaction later rolls back, the gap is left, not refilled).
      -- Starts at 1 per the hospital (the old paper book is in the 0037xxx range).
      CREATE SEQUENCE IF NOT EXISTS "receipt_no_seq" AS bigint START WITH 1 MINVALUE 1 NO CYCLE;

      CREATE TABLE IF NOT EXISTS "cashier_shifts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "cashier_id" text NOT NULL REFERENCES "public"."user"("id"),
        "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
        "closed_at" timestamp with time zone
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "cashier_shifts_one_open_idx" ON "cashier_shifts" ("cashier_id") WHERE closed_at IS NULL;
      CREATE INDEX IF NOT EXISTS "cashier_shifts_opened_at_idx" ON "cashier_shifts" ("opened_at");

      CREATE TABLE IF NOT EXISTS "receipts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "receipt_no" bigint DEFAULT nextval('receipt_no_seq') NOT NULL UNIQUE,
        "patient_id" uuid REFERENCES "public"."patients"("id") ON DELETE SET NULL,
        "payer_name" text NOT NULL CHECK (length(trim("payer_name")) > 0),
        "total_kobo" bigint NOT NULL CHECK ("total_kobo" >= 0),
        "amount_in_words" text NOT NULL,
        "payment_mode" "public"."payment_mode" NOT NULL,
        "teller_or_transfer_ref" text,
        "cheque_no" text,
        "shift_id" uuid NOT NULL REFERENCES "public"."cashier_shifts"("id"),
        "issued_by" text NOT NULL REFERENCES "public"."user"("id"),
        "issued_at" timestamp with time zone DEFAULT now() NOT NULL,
        "status" "public"."receipt_status" DEFAULT 'issued' NOT NULL,
        "voided_by" text REFERENCES "public"."user"("id"),
        "voided_at" timestamp with time zone,
        "void_reason" text,
        CONSTRAINT "receipts_void_fields_check" CHECK (
          ("status" = 'issued' AND "voided_by" IS NULL AND "voided_at" IS NULL AND "void_reason" IS NULL)
          OR ("status" = 'voided' AND "voided_by" IS NOT NULL AND "voided_at" IS NOT NULL AND "void_reason" IS NOT NULL AND length(trim("void_reason")) > 0)
        )
      );
      ALTER SEQUENCE "receipt_no_seq" OWNED BY "receipts"."receipt_no";
      CREATE INDEX IF NOT EXISTS "receipts_shift_idx" ON "receipts" ("shift_id", "issued_at");
      CREATE INDEX IF NOT EXISTS "receipts_patient_idx" ON "receipts" ("patient_id");
      CREATE INDEX IF NOT EXISTS "receipts_issued_at_idx" ON "receipts" ("issued_at");

      CREATE TABLE IF NOT EXISTS "receipt_lines" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "receipt_id" uuid NOT NULL REFERENCES "public"."receipts"("id"),
        "service_id" uuid REFERENCES "public"."services"("id"),
        "description" text NOT NULL,
        "qty" integer NOT NULL CHECK ("qty" > 0),
        "unit_price_kobo" bigint NOT NULL CHECK ("unit_price_kobo" > 0),
        "line_total_kobo" bigint NOT NULL,
        CONSTRAINT "receipt_lines_total_check" CHECK ("line_total_kobo" = "qty" * "unit_price_kobo")
      );
      CREATE INDEX IF NOT EXISTS "receipt_lines_receipt_idx" ON "receipt_lines" ("receipt_id");

      CREATE TABLE IF NOT EXISTS "receipt_prints" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "receipt_id" uuid NOT NULL REFERENCES "public"."receipts"("id"),
        "printed_by" text REFERENCES "public"."user"("id"),
        "printed_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      CREATE INDEX IF NOT EXISTS "receipt_prints_receipt_idx" ON "receipt_prints" ("receipt_id");

      -- Receipts are never deleted (not by a cashier, a super admin, or a
      -- cron job), and the only permitted change is issued -> voided with
      -- the void fields filled in; every other column is frozen at issue.
      -- Step 26 columns, added here because receipts_guard() below freezes them.
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'patient_scheme') THEN
          CREATE TYPE "public"."patient_scheme" AS ENUM('self_paying', 'nhis', 'kachma', 'company');
        END IF;
      END $$;
      ALTER TABLE "receipts" ADD COLUMN IF NOT EXISTS "scheme" "patient_scheme";
      ALTER TABLE "receipts" ADD COLUMN IF NOT EXISTS "scheme_number" text;
      ALTER TABLE "receipts" ADD COLUMN IF NOT EXISTS "company_name" text;

      CREATE OR REPLACE FUNCTION receipts_guard() RETURNS trigger AS $BODY$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'receipts are never deleted (receipt %)', OLD.receipt_no;
        END IF;
        -- A Super Admin deleting a patient file only unlinks it (FK ON DELETE
        -- SET NULL); the receipt, including payer_name, is otherwise untouched.
        IF OLD.patient_id IS NOT NULL AND NEW.patient_id IS NULL
          AND (NEW.id, NEW.receipt_no, NEW.payer_name, NEW.total_kobo, NEW.amount_in_words, NEW.payment_mode,
               NEW.teller_or_transfer_ref, NEW.cheque_no, NEW.shift_id, NEW.issued_by, NEW.issued_at,
               NEW.status, NEW.voided_by, NEW.voided_at, NEW.void_reason,
               NEW.scheme, NEW.scheme_number, NEW.company_name)
              IS NOT DISTINCT FROM
              (OLD.id, OLD.receipt_no, OLD.payer_name, OLD.total_kobo, OLD.amount_in_words, OLD.payment_mode,
               OLD.teller_or_transfer_ref, OLD.cheque_no, OLD.shift_id, OLD.issued_by, OLD.issued_at,
               OLD.status, OLD.voided_by, OLD.voided_at, OLD.void_reason,
               OLD.scheme, OLD.scheme_number, OLD.company_name)
        THEN
          RETURN NEW;
        END IF;
        IF OLD.status = 'voided' THEN
          RAISE EXCEPTION 'receipt % is already voided and cannot change', OLD.receipt_no;
        END IF;
        IF NEW.status <> 'voided'
          OR (NEW.id, NEW.receipt_no, NEW.patient_id, NEW.payer_name, NEW.total_kobo, NEW.amount_in_words,
              NEW.payment_mode, NEW.teller_or_transfer_ref, NEW.cheque_no, NEW.shift_id, NEW.issued_by, NEW.issued_at,
              NEW.scheme, NEW.scheme_number, NEW.company_name)
             IS DISTINCT FROM
             (OLD.id, OLD.receipt_no, OLD.patient_id, OLD.payer_name, OLD.total_kobo, OLD.amount_in_words,
              OLD.payment_mode, OLD.teller_or_transfer_ref, OLD.cheque_no, OLD.shift_id, OLD.issued_by, OLD.issued_at,
              OLD.scheme, OLD.scheme_number, OLD.company_name)
        THEN
          RAISE EXCEPTION 'receipt % can only be voided, not edited', OLD.receipt_no;
        END IF;
        RETURN NEW;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS receipts_guard_trigger ON "receipts";
      CREATE TRIGGER receipts_guard_trigger
        BEFORE UPDATE OR DELETE ON "receipts"
        FOR EACH ROW EXECUTE FUNCTION receipts_guard();

      -- Lines and print logs are fully append-only (same pattern as activity_events).
      CREATE OR REPLACE FUNCTION append_only_guard() RETURNS trigger AS $BODY$
      BEGIN
        RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS receipt_lines_append_only_trigger ON "receipt_lines";
      CREATE TRIGGER receipt_lines_append_only_trigger
        BEFORE UPDATE OR DELETE ON "receipt_lines"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

      DROP TRIGGER IF EXISTS receipt_prints_append_only_trigger ON "receipt_prints";
      CREATE TRIGGER receipt_prints_append_only_trigger
        BEFORE UPDATE OR DELETE ON "receipt_prints"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

      -- TRUNCATE skips row/statement DELETE triggers, so block it explicitly.
      DROP TRIGGER IF EXISTS receipts_no_truncate_trigger ON "receipts";
      CREATE TRIGGER receipts_no_truncate_trigger
        BEFORE TRUNCATE ON "receipts"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
      DROP TRIGGER IF EXISTS receipt_lines_no_truncate_trigger ON "receipt_lines";
      CREATE TRIGGER receipt_lines_no_truncate_trigger
        BEFORE TRUNCATE ON "receipt_lines"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();
    `);

    // Step 22: shift floats & cash reconciliation, immutable closed shifts,
    // stored report snapshots, and the shift_report message attachment.
    await sql.unsafe(`
      ALTER TYPE "public"."message_attachment_kind" ADD VALUE IF NOT EXISTS 'shift_report';

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'shift_status') THEN
          CREATE TYPE "public"."shift_status" AS ENUM('open', 'closed');
        END IF;
      END $$;

      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "status" "public"."shift_status" DEFAULT 'open' NOT NULL;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "opening_float_kobo" bigint DEFAULT 0 NOT NULL;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "expected_cash_kobo" bigint;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "counted_cash_kobo" bigint;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "variance_kobo" bigint;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "closing_note" text;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "report_sent_at" timestamp with time zone;
      ALTER TABLE "cashier_shifts" ADD COLUMN IF NOT EXISTS "cashier_name" text;
      UPDATE "cashier_shifts" SET "status" = 'closed' WHERE "closed_at" IS NOT NULL AND "status" = 'open';

      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cashier_shifts_state_check') THEN
          ALTER TABLE "cashier_shifts" ADD CONSTRAINT "cashier_shifts_state_check" CHECK (
            "opening_float_kobo" >= 0
            AND ("counted_cash_kobo" IS NULL OR "counted_cash_kobo" >= 0)
            AND (("status" = 'open' AND "closed_at" IS NULL)
                 OR ("status" = 'closed' AND "closed_at" IS NOT NULL))
            -- A short or over drawer can't be closed without an explanation.
            AND ("variance_kobo" IS NULL OR "variance_kobo" = 0
                 OR ("closing_note" IS NOT NULL AND length(trim("closing_note")) > 0))
          );
        END IF;
      END $$;

      -- Shifts are never deleted. A closed shift is frozen: the only change
      -- still allowed is stamping report_sent_at once ("Send to management").
      CREATE OR REPLACE FUNCTION cashier_shifts_guard() RETURNS trigger AS $BODY$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'cashier shifts are never deleted';
        END IF;
        IF OLD.status = 'closed' THEN
          IF OLD.report_sent_at IS NULL AND NEW.report_sent_at IS NOT NULL
            AND (NEW.id, NEW.cashier_id, NEW.opened_at, NEW.closed_at, NEW.status, NEW.opening_float_kobo,
                 NEW.expected_cash_kobo, NEW.counted_cash_kobo, NEW.variance_kobo, NEW.closing_note)
                IS NOT DISTINCT FROM
                (OLD.id, OLD.cashier_id, OLD.opened_at, OLD.closed_at, OLD.status, OLD.opening_float_kobo,
                 OLD.expected_cash_kobo, OLD.counted_cash_kobo, OLD.variance_kobo, OLD.closing_note)
          THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'shift % is closed and cannot be reopened or edited', OLD.id;
        END IF;
        IF (NEW.id, NEW.cashier_id, NEW.opened_at, NEW.opening_float_kobo)
           IS DISTINCT FROM (OLD.id, OLD.cashier_id, OLD.opened_at, OLD.opening_float_kobo) THEN
          RAISE EXCEPTION 'a shift''s cashier, start time and opening float are fixed when it opens';
        END IF;
        RETURN NEW;
      END;
      $BODY$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS cashier_shifts_guard_trigger ON "cashier_shifts";
      CREATE TRIGGER cashier_shifts_guard_trigger
        BEFORE UPDATE OR DELETE ON "cashier_shifts"
        FOR EACH ROW EXECUTE FUNCTION cashier_shifts_guard();

      CREATE TABLE IF NOT EXISTS "shift_reports" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "shift_id" uuid NOT NULL UNIQUE REFERENCES "public"."cashier_shifts"("id"),
        "snapshot" jsonb NOT NULL,
        "created_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      DROP TRIGGER IF EXISTS shift_reports_append_only_trigger ON "shift_reports";
      CREATE TRIGGER shift_reports_append_only_trigger
        BEFORE UPDATE OR DELETE ON "shift_reports"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

      ALTER TABLE "message_attachments" ADD COLUMN IF NOT EXISTS "shift_report_id" uuid;
    `);

    // -------------------------------------------------------------------------
    // Step 25: the payment scheme is part of the patient's record. Added
    // nullable, backfilled to self_paying (so the count is real and a re-run
    // touches 0 rows), then made NOT NULL — all in one transaction so no row
    // inserted mid-migration is left without a scheme.
    // -------------------------------------------------------------------------
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'patient_scheme') THEN
            CREATE TYPE "public"."patient_scheme" AS ENUM('self_paying', 'nhis', 'kachma', 'company');
          END IF;
        END $$;

        ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "scheme" "patient_scheme";
        ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "scheme_number" text;
        ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "scheme_valid_to" date;
        ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "company_name" text;
        ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "scheme_set_at" timestamp;
      `);

      const backfill = await tx`UPDATE "patients" SET "scheme" = 'self_paying' WHERE "scheme" IS NULL`;
      console.log(`Step 25 backfill: ${backfill.count} patient(s) set to self_paying.`);

      await tx.unsafe(`
        ALTER TABLE "patients" ALTER COLUMN "scheme" SET DEFAULT 'self_paying';
        ALTER TABLE "patients" ALTER COLUMN "scheme" SET NOT NULL;
        CREATE INDEX IF NOT EXISTS "patients_scheme_idx" ON "patients" ("scheme");

        -- A scheme other than self-paying must carry its enrollee/HMO number;
        -- Company also needs the company name.
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_scheme_number_check') THEN
            ALTER TABLE "patients" ADD CONSTRAINT "patients_scheme_number_check" CHECK (
              "scheme" = 'self_paying'
              OR (length(trim(coalesce("scheme_number", ''))) > 0
                  AND ("scheme" <> 'company' OR length(trim(coalesce("company_name", ''))) > 0))
            );
          END IF;
        END $$;
      `);
    });

    // -------------------------------------------------------------------------
    // Step 26: every receipt line splits its full value into what the scheme
    // owes (covered) and what the patient paid. Existing lines were all paid
    // at the desk: covered 0, paid = line total. receipt_lines is append-only,
    // so its guard is lifted only inside this transaction for the backfill.
    // -------------------------------------------------------------------------
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        ALTER TABLE "receipt_lines" ADD COLUMN IF NOT EXISTS "covered_kobo" bigint;
        ALTER TABLE "receipt_lines" ADD COLUMN IF NOT EXISTS "paid_kobo" bigint;
        ALTER TABLE "receipt_lines" DISABLE TRIGGER "receipt_lines_append_only_trigger";
      `);
      const backfill = await tx`UPDATE "receipt_lines" SET "covered_kobo" = 0, "paid_kobo" = "line_total_kobo" WHERE "paid_kobo" IS NULL`;
      console.log(`Step 26 backfill: ${backfill.count} receipt line(s) set to covered 0 / paid = line total.`);
      await tx.unsafe(`
        ALTER TABLE "receipt_lines" ENABLE TRIGGER "receipt_lines_append_only_trigger";
        ALTER TABLE "receipt_lines" ALTER COLUMN "covered_kobo" SET DEFAULT 0;
        ALTER TABLE "receipt_lines" ALTER COLUMN "covered_kobo" SET NOT NULL;
        ALTER TABLE "receipt_lines" ALTER COLUMN "paid_kobo" SET NOT NULL;

        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'receipt_lines_split_check') THEN
            ALTER TABLE "receipt_lines" ADD CONSTRAINT "receipt_lines_split_check" CHECK (
              "line_total_kobo" >= 0 AND "covered_kobo" >= 0 AND "paid_kobo" >= 0
              AND "covered_kobo" + "paid_kobo" = "line_total_kobo"
            );
          END IF;
        END $$;

        -- A fully covered dispensing is a ₦0 receipt. Step 21 required total > 0.
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'receipts_total_kobo_check'
                     AND pg_get_constraintdef(oid) LIKE '%> 0%') THEN
            ALTER TABLE "receipts" DROP CONSTRAINT "receipts_total_kobo_check";
            ALTER TABLE "receipts" ADD CONSTRAINT "receipts_total_kobo_check" CHECK ("total_kobo" >= 0);
          END IF;
        END $$;

        -- Claims: lines with a covered amount, by date.
        CREATE INDEX IF NOT EXISTS "receipts_scheme_issued_idx" ON "receipts" ("scheme", "issued_at");
      `);
    });

    // -------------------------------------------------------------------------
    // Step 28: the hospital formulary on the drug catalogue (inventory_items).
    // Columns only; the drugs themselves are seeded by scripts/seed-formulary.ts
    // once the pharmacist has signed the list off.
    // -------------------------------------------------------------------------
    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'drug_form') THEN
          CREATE TYPE "public"."drug_form" AS ENUM('tablet', 'capsule', 'syrup', 'suspension', 'injection', 'iv_antibiotic', 'iv_fluid');
        END IF;
      END $$;
      ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "form" "drug_form";
      ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "in_formulary" boolean DEFAULT false NOT NULL;
      ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "dispense_count" integer DEFAULT 0 NOT NULL;
      CREATE INDEX IF NOT EXISTS "inventory_items_formulary_idx" ON "inventory_items" ("in_formulary", "form");
    `);

    // -------------------------------------------------------------------------
    // Step 29: sponsor accounts and the account ledger. The DDL and backfill
    // live in scripts/step29-accounts.ts (also runnable on its own, with a dry
    // run, counts and a reversal: scripts/migrate-accounts.ts).
    // -------------------------------------------------------------------------
    await sql.begin(async (tx) => {
      const { created } = await step29Up(tx);
      console.log(`Step 29: ${created} individual account(s) created for existing patients.`);
    });

    // Step 30: admissions, discharge bills, billing settings, statement columns.
    await sql.begin((tx) => step30Up(tx));
    console.log("Step 30: admissions and discharge bills ready.");

    // Step 31: payment arrangements on accounts, the billing settings, payment balance snapshots.
    await sql.begin(async (tx) => {
      const counts = await step31Up(tx);
      console.log(`Step 31: accounts by arrangement ${JSON.stringify(counts)}.`);
    });

    // Step 33: pharmacy stock: units, batches, the movement ledger, stock takes, the pharmacist role.
    await sql.begin(async (tx) => {
      const counts = await step33Up(tx);
      console.log(`Step 33: ${JSON.stringify(counts)}.`);
    });

    // Step 34: expenses, and drug references on receipt lines and ledger charges.
    await sql.begin((tx) => step34Up(tx));
    console.log("Step 34: expenses ready.");

    // Step 37: admin -> doctor, 'admin' dropped from user_role, the folder-fee hand-off.
    await sql.begin((tx) => step37Up(tx));
    console.log("Step 37: roles rebuilt.");

    // Step 38: indexes behind the Billing page's search (holder, any member, phone).
    await sql.begin((tx) => step38Up(tx));
    console.log("Step 38: billing search indexes ready.");

    await sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_attachments_shift_report_id_shift_reports_id_fk') THEN
          ALTER TABLE "message_attachments" ADD CONSTRAINT "message_attachments_shift_report_id_shift_reports_id_fk"
            FOREIGN KEY ("shift_report_id") REFERENCES "public"."shift_reports"("id") ON DELETE no action ON UPDATE no action;
        END IF;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
          GRANT SELECT ("dob", "insurance_scheme") ON "patients" TO "cashier_app";
          GRANT SELECT ("scheme", "scheme_number", "scheme_valid_to", "company_name") ON "patients" TO "cashier_app";
          GRANT SELECT ON "inventory_items" TO "cashier_app";
        END IF;
      END $$;
    `);

    console.log("✅ Database schema migration complete!");
  } catch (err) {
    console.error("Migration error:", err);
    process.exit(1);
  } finally {
    await sql.end();
  }
}

migrate();
