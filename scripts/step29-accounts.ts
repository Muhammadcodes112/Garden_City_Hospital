/**
 * Step 29: sponsor accounts and the account ledger: the DDL, the backfill and
 * its reversal. Run through scripts/migrate-accounts.ts (dry run, up, down,
 * with row counts) or as part of `npm run db:migrate`.
 *
 * Both functions take an open transaction: Postgres DDL is transactional, so
 * a failed check anywhere leaves the database exactly as it was.
 */
import type postgres from "postgres";

type Tx = postgres.TransactionSql;

export type Step29Counts = {
  patients: number;
  accounts: number;
  patientsWithoutAccount: number;
  patientsWithNumberMismatch: number;
  entries: number;
};

export async function step29Counts(tx: Tx): Promise<Step29Counts> {
  const [{ exists }] = await tx<{ exists: boolean }[]>`SELECT to_regclass('accounts') IS NOT NULL AS exists`;
  const [{ patients }] = await tx<{ patients: number }[]>`SELECT count(*)::int AS patients FROM patients`;
  if (!exists) return { patients, accounts: 0, patientsWithoutAccount: patients, patientsWithNumberMismatch: 0, entries: 0 };
  const [row] = await tx<Omit<Step29Counts, "patients">[]>`
    SELECT
      (SELECT count(*)::int FROM accounts) AS accounts,
      (SELECT count(*)::int FROM patients WHERE account_id IS NULL) AS "patientsWithoutAccount",
      (SELECT count(*)::int FROM patients p JOIN accounts a ON a.id = p.account_id WHERE p.hospital_number <> a.hospital_no) AS "patientsWithNumberMismatch",
      (SELECT count(*)::int FROM account_entries) AS entries`;
  return { patients, ...row! };
}

/**
 * Creates the tables and backfills one 'individual' account per existing
 * patient, carrying their file number over as hospital_no with themselves as
 * holder. Idempotent: a re-run creates nothing new. Throws (rolling back) if
 * any patient's number would change or any patient is left without an account.
 */
export async function step29Up(tx: Tx): Promise<{ created: number }> {
  const before = new Map(
    (await tx<{ id: string; n: string }[]>`SELECT id, hospital_number AS n FROM patients`).map((r) => [r.id, r.n]),
  );

  await tx.unsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_type') THEN
        CREATE TYPE "public"."account_type" AS ENUM('individual', 'family', 'corporate');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_status') THEN
        CREATE TYPE "public"."account_status" AS ENUM('open', 'closed');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_entry_kind') THEN
        CREATE TYPE "public"."account_entry_kind" AS ENUM('charge', 'deposit', 'payment', 'adjustment', 'balance_bf');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_entry_category') THEN
        CREATE TYPE "public"."account_entry_category" AS ENUM('consultation', 'lab', 'drugs', 'scan', 'admission', 'other');
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS "accounts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "hospital_no" text NOT NULL UNIQUE CHECK (length(trim("hospital_no")) > 0),
      "display_name" text NOT NULL CHECK (length(trim("display_name")) > 0),
      "holder_patient_id" uuid,
      "holder_name" text,
      "holder_phone" text,
      "type" "public"."account_type" NOT NULL,
      "folder_service_id" uuid REFERENCES "public"."services"("id"),
      "scheme" "public"."patient_scheme",
      "status" "public"."account_status" DEFAULT 'open' NOT NULL,
      "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
      "closed_at" timestamp with time zone,
      -- The bill prints from the holder: exactly one of the two is set, never neither.
      CONSTRAINT "accounts_holder_check" CHECK (
        ("holder_patient_id" IS NOT NULL AND "holder_name" IS NULL)
        OR ("holder_patient_id" IS NULL AND "holder_name" IS NOT NULL AND length(trim("holder_name")) > 0)
      ),
      CONSTRAINT "accounts_status_check" CHECK (("status" = 'open') = ("closed_at" IS NULL))
    );
    CREATE INDEX IF NOT EXISTS "accounts_holder_patient_idx" ON "accounts" ("holder_patient_id");

    ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "account_id" uuid;
    ALTER TABLE "patients" ADD COLUMN IF NOT EXISTS "label" text;
  `);

  // One individual account per patient, the patient as holder, the number unchanged.
  const created = await tx`
    WITH ins AS (
      INSERT INTO accounts (hospital_no, display_name, holder_patient_id, holder_phone, type, scheme, opened_at)
      SELECT
        p.hospital_number,
        coalesce(nullif(upper(trim(regexp_replace(coalesce(p.first_names, '') || ' ' || coalesce(p.surname, ''), '\\s+', ' ', 'g'))), ''), p.hospital_number),
        p.id,
        nullif(trim(coalesce(p.phone, '')), ''),
        'individual',
        CASE WHEN p.scheme <> 'self_paying' THEN p.scheme END,
        p.created_at
      FROM patients p
      WHERE p.account_id IS NULL
      RETURNING id, holder_patient_id
    )
    UPDATE patients p SET account_id = ins.id FROM ins WHERE p.id = ins.holder_patient_id`;

  // Labels default to initials ("Sani Dauda" -> "SD"); a nameless draft gets none.
  await tx`
    UPDATE patients SET label = nullif(upper(
      coalesce((SELECT string_agg(left(w, 1), '') FROM regexp_split_to_table(trim(first_names || ' ' || surname), '\\s+') AS w WHERE w <> ''), '')
    ), '')
    WHERE label IS NULL`;

  await tx.unsafe(`
    ALTER TABLE "patients" ALTER COLUMN "account_id" SET NOT NULL;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_account_id_accounts_id_fk') THEN
        ALTER TABLE "patients" ADD CONSTRAINT "patients_account_id_accounts_id_fk"
          FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id");
      END IF;
      -- Deferred: an account and its holder are inserted in the same transaction.
      -- No cascade: deleting a patient who holds an account fails here too.
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounts_holder_patient_id_patients_id_fk') THEN
        ALTER TABLE "accounts" ADD CONSTRAINT "accounts_holder_patient_id_patients_id_fk"
          FOREIGN KEY ("holder_patient_id") REFERENCES "public"."patients"("id") DEFERRABLE INITIALLY DEFERRED;
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS "patients_account_idx" ON "patients" ("account_id");

    -- Members share the account's number, so it is no longer unique per patient.
    ALTER TABLE "patients" DROP CONSTRAINT IF EXISTS "patients_hospital_number_unique";
    CREATE INDEX IF NOT EXISTS "patients_hospital_number_idx" ON "patients" ("hospital_number");

    -- patients.hospital_number mirrors accounts.hospital_no. A number typed on a
    -- patient (the form editors' patient block) renames a one-person individual
    -- account; on a shared account the account's number always wins. A
    -- one-person account opened from a blank form (named after its number) is
    -- renamed after its patient once they have a name.
    CREATE OR REPLACE FUNCTION patients_account_number() RETURNS trigger AS $BODY$
    DECLARE
      acc RECORD;
      full_name text;
    BEGIN
      SELECT id, hospital_no, type, holder_patient_id INTO acc FROM accounts WHERE id = NEW.account_id;
      IF NOT FOUND THEN
        RETURN NEW;
      END IF;
      IF NEW.hospital_number IS DISTINCT FROM acc.hospital_no THEN
        IF TG_OP = 'UPDATE' AND NEW.account_id = OLD.account_id
          AND NEW.hospital_number IS DISTINCT FROM OLD.hospital_number
          AND length(trim(coalesce(NEW.hospital_number, ''))) > 0
          AND acc.type = 'individual'
          AND NOT EXISTS (SELECT 1 FROM patients WHERE account_id = acc.id AND id <> NEW.id)
        THEN
          PERFORM set_config('gch.renaming_patient', NEW.id::text, true);
          UPDATE accounts
            SET hospital_no = NEW.hospital_number,
                display_name = CASE WHEN display_name = hospital_no THEN NEW.hospital_number ELSE display_name END
            WHERE id = acc.id;
          PERFORM set_config('gch.renaming_patient', '', true);
        ELSE
          NEW.hospital_number := acc.hospital_no;
        END IF;
      END IF;
      full_name := upper(trim(regexp_replace(coalesce(NEW.first_names, '') || ' ' || coalesce(NEW.surname, ''), '\\s+', ' ', 'g')));
      IF acc.type = 'individual' AND acc.holder_patient_id = NEW.id AND full_name <> '' THEN
        UPDATE accounts SET display_name = full_name WHERE id = acc.id AND display_name = hospital_no;
      END IF;
      RETURN NEW;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS patients_account_number_trigger ON "patients";
    CREATE TRIGGER patients_account_number_trigger
      BEFORE INSERT OR UPDATE OF account_id, hospital_number, first_names, surname ON "patients"
      FOR EACH ROW EXECUTE FUNCTION patients_account_number();

    CREATE OR REPLACE FUNCTION accounts_propagate_number() RETURNS trigger AS $BODY$
    BEGIN
      UPDATE patients SET hospital_number = NEW.hospital_no
      WHERE account_id = NEW.id
        AND hospital_number IS DISTINCT FROM NEW.hospital_no
        AND id::text <> coalesce(current_setting('gch.renaming_patient', true), '');
      RETURN NULL;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS accounts_propagate_number_trigger ON "accounts";
    CREATE TRIGGER accounts_propagate_number_trigger
      AFTER UPDATE OF hospital_no ON "accounts"
      FOR EACH ROW EXECUTE FUNCTION accounts_propagate_number();

    -- The holder is a member of their own account: checked at commit (against
    -- the rows as they are then), after both rows exist. Moving the holder out
    -- needs the flag transferred to another member first.
    CREATE OR REPLACE FUNCTION accounts_holder_is_member() RETURNS trigger AS $BODY$
    DECLARE
      bad text;
    BEGIN
      SELECT a.hospital_no INTO bad
      FROM accounts a JOIN patients p ON p.id = a.holder_patient_id
      WHERE p.account_id <> a.id
        AND (CASE WHEN TG_TABLE_NAME = 'accounts' THEN a.id = NEW.id ELSE a.holder_patient_id = NEW.id END)
      LIMIT 1;
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'the holder of account % must be one of its members: transfer the holder flag to another member first', bad;
      END IF;
      RETURN NULL;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS accounts_holder_is_member_trigger ON "accounts";
    CREATE CONSTRAINT TRIGGER accounts_holder_is_member_trigger
      AFTER INSERT OR UPDATE OF holder_patient_id ON "accounts"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION accounts_holder_is_member();
    DROP TRIGGER IF EXISTS patients_holder_is_member_trigger ON "patients";
    CREATE CONSTRAINT TRIGGER patients_holder_is_member_trigger
      AFTER UPDATE OF account_id ON "patients"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION accounts_holder_is_member();

    CREATE TABLE IF NOT EXISTS "account_entries" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "account_id" uuid NOT NULL REFERENCES "public"."accounts"("id"),
      "patient_id" uuid REFERENCES "public"."patients"("id") ON DELETE SET NULL,
      "entry_date" date NOT NULL,
      "kind" "public"."account_entry_kind" NOT NULL,
      "category" "public"."account_entry_category" NOT NULL,
      "description" text NOT NULL CHECK (length(trim("description")) > 0),
      "amount_kobo" bigint NOT NULL,
      "receipt_id" uuid REFERENCES "public"."receipts"("id"),
      "admission_id" uuid,
      "form_record_id" uuid REFERENCES "public"."form_records"("id") ON DELETE SET NULL,
      "posted_by" text NOT NULL REFERENCES "public"."user"("id"),
      "posted_at" timestamp with time zone DEFAULT now() NOT NULL,
      "voided_at" timestamp with time zone,
      "voided_by" text REFERENCES "public"."user"("id"),
      "void_reason" text,
      -- Charges are owed (positive); deposits and payments are money in (negative)
      -- and always carry the desk receipt that took it; a charge never does.
      CONSTRAINT "account_entries_amount_check" CHECK (
        "amount_kobo" <> 0
        AND ("kind" <> 'charge' OR ("amount_kobo" > 0 AND "receipt_id" IS NULL))
        AND ("kind" NOT IN ('deposit', 'payment') OR ("amount_kobo" < 0 AND "receipt_id" IS NOT NULL))
        AND ("kind" NOT IN ('adjustment', 'balance_bf') OR "receipt_id" IS NULL)
      ),
      CONSTRAINT "account_entries_void_check" CHECK (
        ("voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
        OR ("voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND length(trim(coalesce("void_reason", ''))) > 0)
      )
    );
    CREATE INDEX IF NOT EXISTS "account_entries_account_idx" ON "account_entries" ("account_id", "entry_date");
    CREATE INDEX IF NOT EXISTS "account_entries_patient_idx" ON "account_entries" ("patient_id");
    CREATE INDEX IF NOT EXISTS "account_entries_posted_idx" ON "account_entries" ("posted_by", "posted_at");
    CREATE INDEX IF NOT EXISTS "account_entries_form_record_idx" ON "account_entries" ("form_record_id");
    -- One opening balance per account (a voided one can be re-posted), one entry per receipt.
    CREATE UNIQUE INDEX IF NOT EXISTS "account_entries_one_balance_bf_idx" ON "account_entries" ("account_id")
      WHERE "kind" = 'balance_bf' AND "voided_at" IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS "account_entries_receipt_idx" ON "account_entries" ("receipt_id")
      WHERE "receipt_id" IS NOT NULL;

    -- Append-only, the receipts pattern: the only change is a void (the three
    -- void fields, once), or an entry being unlinked from a deleted patient or form.
    CREATE OR REPLACE FUNCTION account_entries_guard() RETURNS trigger AS $BODY$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'account entries are never deleted (entry %)', OLD.id;
      END IF;
      -- Deleting a patient or a form record unlinks the entry; the charge stays.
      IF (to_jsonb(NEW) - 'patient_id' - 'form_record_id') = (to_jsonb(OLD) - 'patient_id' - 'form_record_id')
        AND (NEW.patient_id IS NULL OR NEW.patient_id IS NOT DISTINCT FROM OLD.patient_id)
        AND (NEW.form_record_id IS NULL OR NEW.form_record_id IS NOT DISTINCT FROM OLD.form_record_id)
        AND (to_jsonb(NEW) <> to_jsonb(OLD)) THEN
        RETURN NEW;
      END IF;
      IF OLD.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'account entry % is already voided and cannot change', OLD.id;
      END IF;
      IF NEW.voided_at IS NULL
        OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
        RAISE EXCEPTION 'account entry % can only be voided, not edited', OLD.id;
      END IF;
      RETURN NEW;
    END;
    $BODY$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS account_entries_guard_trigger ON "account_entries";
    CREATE TRIGGER account_entries_guard_trigger
      BEFORE UPDATE OR DELETE ON "account_entries"
      FOR EACH ROW EXECUTE FUNCTION account_entries_guard();
    DROP TRIGGER IF EXISTS account_entries_no_truncate_trigger ON "account_entries";
    CREATE TRIGGER account_entries_no_truncate_trigger
      BEFORE TRUNCATE ON "account_entries"
      FOR EACH STATEMENT EXECUTE FUNCTION append_only_guard();

    CREATE TABLE IF NOT EXISTS "form_autopost_settings" (
      "form_type" "public"."form_type" PRIMARY KEY NOT NULL,
      "enabled" boolean DEFAULT false NOT NULL,
      "updated_by" text REFERENCES "public"."user"("id"),
      "updated_at" timestamp with time zone DEFAULT now() NOT NULL
    );

    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cashier_app') THEN
        GRANT SELECT ("account_id", "label", "last_visit") ON "patients" TO "cashier_app";
        GRANT SELECT ON "accounts" TO "cashier_app";
        GRANT SELECT, INSERT ON "account_entries" TO "cashier_app";
        GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "account_entries" TO "cashier_app";
      END IF;
    END $$;
  `);

  const after = await tx<{ id: string; n: string; a: string | null }[]>`SELECT id, hospital_number AS n, account_id AS a FROM patients`;
  for (const p of after) {
    if (!p.a) throw new Error(`patient ${p.id} has no account after the migration`);
    if (before.has(p.id) && before.get(p.id) !== p.n) throw new Error(`patient ${p.id}'s number changed: ${before.get(p.id)} -> ${p.n}`);
  }
  return { created: created.count };
}

/**
 * Reverses step29Up. Refuses (rolling back, nothing changed) once Step 29 is
 * in real use: if any ledger entry exists, or any account has more than one
 * member (the per-patient unique number could not be restored).
 */
export async function step29Down(tx: Tx): Promise<void> {
  const [{ exists }] = await tx<{ exists: boolean }[]>`SELECT to_regclass('accounts') IS NOT NULL AS exists`;
  if (!exists) return;
  const [{ entries }] = await tx<{ entries: number }[]>`SELECT count(*)::int AS entries FROM account_entries`;
  if (entries > 0) throw new Error(`refusing to roll back: ${entries} ledger entr${entries === 1 ? "y exists" : "ies exist"} and would be lost`);
  const shared = await tx<{ hospital_no: string; members: number }[]>`
    SELECT a.hospital_no, count(*)::int AS members FROM accounts a JOIN patients p ON p.account_id = a.id
    GROUP BY a.hospital_no HAVING count(*) > 1`;
  if (shared.length > 0) {
    throw new Error(`refusing to roll back: ${shared.length} account(s) have several members (e.g. ${shared[0]!.hospital_no}); move them to their own accounts first`);
  }

  await tx.unsafe(`
    DROP TRIGGER IF EXISTS patients_account_number_trigger ON "patients";
    DROP TRIGGER IF EXISTS patients_holder_is_member_trigger ON "patients";
    DROP TABLE IF EXISTS "form_autopost_settings";
    DROP TABLE IF EXISTS "account_entries";
    ALTER TABLE "patients" DROP COLUMN IF EXISTS "account_id";
    ALTER TABLE "patients" DROP COLUMN IF EXISTS "label";
    DROP TABLE IF EXISTS "accounts";
    DROP FUNCTION IF EXISTS patients_account_number();
    DROP FUNCTION IF EXISTS accounts_propagate_number();
    DROP FUNCTION IF EXISTS accounts_holder_is_member();
    DROP FUNCTION IF EXISTS account_entries_guard();
    DROP INDEX IF EXISTS "patients_hospital_number_idx";
    ALTER TABLE "patients" ADD CONSTRAINT "patients_hospital_number_unique" UNIQUE ("hospital_number");
    DROP TYPE IF EXISTS "public"."account_entry_category";
    DROP TYPE IF EXISTS "public"."account_entry_kind";
    DROP TYPE IF EXISTS "public"."account_status";
    DROP TYPE IF EXISTS "public"."account_type";
  `);
}
