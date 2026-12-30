/**
 * One-time setup: creates the restricted Postgres role every cashier-area
 * query runs as (src/db/cashier.ts), following the same pattern as
 * scripts/setup-retention-role.ts.
 *
 * Why: the app's main role owns every table, and an owner bypasses
 * GRANT/REVOKE on its own objects, so "the cashier can't see clinical data"
 * can't be enforced on that connection — only by remembering to leave
 * columns out of queries. This role owns nothing, so its grants are real:
 *
 *   patients        SELECT on (id, surname, first_names, hospital_number, age, dob, sex, phone,
 *                   the scheme columns, account_id, label, last_visit, payment_arrangement) ONLY
 *                   — any query touching another patients column fails in Postgres.
 *   user            SELECT on (id, name) — to show who issued a receipt.
 *   services, service_categories          SELECT (the price list).
 *   cashier_shifts  SELECT, INSERT; UPDATE only of the closing columns (DB trigger freezes closed shifts).
 *   shift_reports   SELECT, INSERT (immutable snapshots).
 *   receipts        SELECT, INSERT; UPDATE (status, voided_by, voided_at, void_reason) only.
 *   receipt_lines, receipt_prints         SELECT, INSERT.
 *   receipt_no_seq  USAGE (nextval) — numbers come from the sequence only.
 *   accounts        SELECT (Step 29: the sponsor account a sale is posted to); UPDATE (registration_paid,
 *                   registration_receipt_id): the folder fee (Step 37).
 *   account_entries SELECT, INSERT; UPDATE (voided_at, voided_by, void_reason) only (DB trigger: append-only).
 *   admissions      SELECT, INSERT; UPDATE (status, discharged_at, discharge_bill_id) (Step 30).
 *   discharge_bills SELECT, INSERT; UPDATE (status, approved_by, approved_at) only (DB trigger freezes the rest).
 *   patients        also UPDATE (status, updated_at): admitting/discharging mirrors the stay on the record.
 *   stock_batches   SELECT on every column EXCEPT unit_cost_kobo (Step 33: cost is never the cashier's to see).
 *   stock_movements SELECT, INSERT; UPDATE (voided_at, voided_by, void_reason) only (a sale dispenses; a void reverses).
 *   activity_events INSERT (logging), no read.
 *
 * No access at all to form_records, vitals, medication charts, messages,
 * case_file_data or any other clinical table. DELETE is granted nowhere,
 * and receipts are additionally protected by DB triggers.
 *
 * Run once (after `npm run db:migrate`): npx tsx scripts/setup-cashier-role.ts
 * Prints a connection string — save it as CASHIER_DATABASE_URL in .env and
 * in Vercel's env vars. Re-running is safe: it re-applies grants and does
 * NOT print or rotate an existing role's password.
 */
import "dotenv/config";
import crypto from "crypto";
import postgres from "postgres";

const ROLE = "cashier_app";

function genPassword(): string {
  return crypto.randomBytes(24).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
}

const GRANTS = `
  GRANT USAGE ON SCHEMA public TO "${ROLE}";

  REVOKE ALL ON "patients" FROM "${ROLE}";
  GRANT SELECT ("id", "surname", "first_names", "hospital_number", "age", "dob", "sex", "phone", "insurance_scheme", "scheme", "scheme_number", "scheme_valid_to", "company_name", "account_id", "label", "last_visit", "status", "payment_arrangement") ON "patients" TO "${ROLE}";

  REVOKE ALL ON "user" FROM "${ROLE}";
  GRANT SELECT ("id", "name") ON "user" TO "${ROLE}";

  GRANT SELECT ON "service_categories", "services", "inventory_items" TO "${ROLE}";

  GRANT SELECT, INSERT ON "cashier_shifts" TO "${ROLE}";
  GRANT UPDATE ("closed_at", "status", "expected_cash_kobo", "counted_cash_kobo", "variance_kobo", "closing_note", "report_sent_at") ON "cashier_shifts" TO "${ROLE}";
  GRANT SELECT, INSERT ON "shift_reports" TO "${ROLE}";

  GRANT SELECT, INSERT ON "receipts" TO "${ROLE}";
  GRANT UPDATE ("status", "voided_by", "voided_at", "void_reason") ON "receipts" TO "${ROLE}";

  GRANT SELECT, INSERT ON "receipt_lines", "receipt_prints" TO "${ROLE}";

  GRANT USAGE ON SEQUENCE "receipt_no_seq" TO "${ROLE}";
  -- Step 54: receipt numbers come from per-PC blocks (scripts/migrate-step54.ts).
  GRANT EXECUTE ON FUNCTION reserve_receipt_block(integer) TO "${ROLE}";
  GRANT SELECT, INSERT ON "receipt_blocks", "receipt_number_returns" TO "${ROLE}";

  GRANT SELECT ON "accounts" TO "${ROLE}";
  GRANT UPDATE ("registration_paid", "registration_receipt_id") ON "accounts" TO "${ROLE}";
  GRANT SELECT, INSERT ON "account_entries" TO "${ROLE}";
  GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "account_entries" TO "${ROLE}";

  GRANT SELECT, INSERT ON "admissions" TO "${ROLE}";
  GRANT UPDATE ("status", "discharged_at", "discharge_bill_id") ON "admissions" TO "${ROLE}";
  GRANT SELECT, INSERT ON "discharge_bills" TO "${ROLE}";
  GRANT UPDATE ("status", "approved_by", "approved_at") ON "discharge_bills" TO "${ROLE}";
  GRANT USAGE ON SEQUENCE "discharge_bill_no_seq" TO "${ROLE}";
  GRANT SELECT ON "billing_settings", "statement_columns" TO "${ROLE}";
  GRANT UPDATE ("status", "updated_at") ON "patients" TO "${ROLE}";

  -- Step 33: a sale dispenses stock (FEFO by expiry) but never reads what the hospital paid.
  REVOKE ALL ON "stock_batches" FROM "${ROLE}";
  GRANT SELECT ("id", "drug_id", "batch_no", "expiry_date", "quantity_received", "received_at") ON "stock_batches" TO "${ROLE}";
  GRANT SELECT, INSERT ON "stock_movements" TO "${ROLE}";
  GRANT UPDATE ("voided_at", "voided_by", "void_reason") ON "stock_movements" TO "${ROLE}";

  GRANT INSERT ON "activity_events" TO "${ROLE}";

  -- Step 60: the lab's payment queue; a receipt marks its request paid (a void, unpaid).
  GRANT SELECT ON "lab_work", "lab_request_tests" TO "${ROLE}";
  GRANT UPDATE ("billing_status", "paid_receipt_id", "paid_at") ON "lab_work" TO "${ROLE}";
`;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const sql = postgres(process.env.DATABASE_URL, { prepare: false, connect_timeout: 30, max: 1 });

  try {
    const existing = await sql`SELECT 1 FROM pg_roles WHERE rolname = ${ROLE}`;
    if (existing.length > 0) {
      console.log(`Role "${ROLE}" already exists — leaving its password untouched. Re-applying grants...`);
      await sql.unsafe(GRANTS);
      console.log("Done. If you've lost the password, drop the role and re-run this script to mint a new one.");
      return;
    }

    const password = genPassword();
    const [{ current_database: dbName }] = await sql<{ current_database: string }[]>`SELECT current_database()`;
    await sql.unsafe(`CREATE ROLE "${ROLE}" LOGIN PASSWORD '${password}'`);
    await sql.unsafe(`GRANT CONNECT ON DATABASE "${dbName}" TO "${ROLE}";`);
    await sql.unsafe(GRANTS);

    const dbUrl = new URL(process.env.DATABASE_URL);
    dbUrl.username = ROLE;
    dbUrl.password = password;

    console.log(`\nCreated role "${ROLE}" (cashier area: limited patient columns, receipts, shifts, price list).\n`);
    console.log("Save this as CASHIER_DATABASE_URL (.env and Vercel) — it will not be shown again:\n");
    console.log(dbUrl.toString());
    console.log("");
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
