import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  boolean,
  uuid,
  jsonb,
  integer,
  bigint,
  index,
  uniqueIndex,
  primaryKey,
  date,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Better Auth tables (email/password only + admin plugin & 2FA plugin).
// ---------------------------------------------------------------------------

// Step 37: 'admin' is gone (admins became doctors). scripts/step37-roles.ts rebuilt the type.
// Step 59: 'laboratory' (scripts/migrate-step59.ts).
export const userRole = pgEnum("user_role", ["patient", "super_admin", "doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"]);

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: userRole("role").default("patient"),
    phone: text("phone"),
    banned: boolean("banned").default(false),
    banReason: text("ban_reason"),
    banExpires: timestamp("ban_expires"),
    twoFactorEnabled: boolean("two_factor_enabled").default(false),
    deletedAt: timestamp("deleted_at"),
    // Step 16: role-change audit trail. promotedBy/promotedAt track the most
    // recent role change; the full history lives in activity_logs (see
    // activityLogs.targetUserId/oldRole/newRole/reason below).
    promotedBy: text("promoted_by"),
    promotedAt: timestamp("promoted_at"),
    roleChangedReason: text("role_changed_reason"),
    // Doctor/staff signature image, uploaded once from the account menu and
    // reused automatically on every new form they create (the lab request form,
    // Step 61; createPrescriptionDraftRecord, createMedicalReportDraftRecord).
    signatureUrl: text("signature_url"),
    signatureUpdatedAt: timestamp("signature_updated_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("user_role_idx").on(table.role),
  ],
);

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  impersonatedBy: text("impersonated_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until"),
  },
  (table) => [
    index("two_factor_user_id_idx").on(table.userId),
    index("two_factor_secret_idx").on(table.secret),
  ],
);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull(),
  count: integer("count").notNull().default(0),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// ---------------------------------------------------------------------------
// Access Code & Security Settings
// ---------------------------------------------------------------------------

export const accessCodeSettings = pgTable("access_code_settings", {
  id: text("id").primaryKey().default("default"),
  periodSeconds: integer("period_seconds").notNull().default(2592000), // 30 days default
  anchorAt: timestamp("anchor_at").notNull().defaultNow(),
  version: integer("version").notNull().default(1),
  updatedBy: text("updated_by").references(() => user.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const failedSignups = pgTable(
  "failed_signups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ipAddress: text("ip_address"),
    email: text("email"),
    reason: text("reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("failed_signups_ip_idx").on(table.ipAddress),
    index("failed_signups_created_at_idx").on(table.createdAt),
  ],
);

// Step 16 D: every sign-up POST (patient or staff, success or failure) logs
// one row here before any account is created, so the rate limit can't be
// bypassed by requests that fail validation downstream.
export const signupAttempts = pgTable(
  "signup_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ipAddress: text("ip_address").notNull(),
    email: text("email").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("signup_attempts_ip_idx").on(table.ipAddress),
    index("signup_attempts_email_idx").on(table.email),
    index("signup_attempts_created_at_idx").on(table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Application tables
// ---------------------------------------------------------------------------

export const formType = pgEnum("form_type", ["lab", "prescription", "medical_report"]);
export const formStatus = pgEnum("form_status", ["draft", "completed"]);
export const activityAction = pgEnum("activity_action", [
  "created",
  "completed",
  "downloaded",
  "shared",
  "link_revoked",
  "reopened",
  "account_deleted",
  "admin_created",
  "access_code_regenerated",
  "access_code_updated",
  "soft_deleted",
  "restored",
  "permanently_deleted",
  "super_admin_promoted",
  "super_admin_demoted",
  "message_sent",
  "record_shared_internally",
]);

// Step 25: the payment scheme is part of the patient's record; the cashier reads it.
export const patientScheme = pgEnum("patient_scheme", ["self_paying", "nhis", "kachma", "company"]);

// ---------------------------------------------------------------------------
// Step 29: sponsor accounts. The hospital number belongs to the ACCOUNT; a
// father, his wife and children are all patients under one number, and every
// charge any of them makes lands on his balance. The holder is a member of
// his own account (holder_patient_id), or, for a company or an absent
// sponsor, only a name (holder_name). DB check: exactly one of the two.
// holder_patient_id's FK (DEFERRABLE: account and holder are inserted
// together) and the holder-is-a-member rule are created in
// scripts/step29-accounts.ts, as is the trigger that keeps
// patients.hospital_number equal to the account's hospital_no.
// ---------------------------------------------------------------------------

export const accountType = pgEnum("account_type", ["individual", "family", "corporate"]);
// Step 31: "when does money arrive?" (the scheme answers "who pays?"). See src/lib/payment-arrangement.ts.
export const paymentArrangement = pgEnum("payment_arrangement", ["cash", "billing", "nhis", "kachma", "corporate"]);
export const accountStatus = pgEnum("account_status", ["open", "closed"]);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hospitalNo: text("hospital_no").notNull().unique(),
    displayName: text("display_name").notNull(),
    holderPatientId: uuid("holder_patient_id"),
    holderName: text("holder_name"),
    holderPhone: text("holder_phone"),
    type: accountType("type").notNull(),
    // The registration folder (a service in "Registration (folders)"). Null on migrated accounts.
    folderServiceId: uuid("folder_service_id").references(() => services.id),
    // Members inherit it at registration unless their own record says otherwise.
    scheme: patientScheme("scheme"),
    // Step 31: set on the account so every member inherits it. New accounts pay cash.
    paymentArrangement: paymentArrangement("payment_arrangement").notNull().default("cash"),
    // NHIS/KACHMA: the uncovered portion stays on the account rather than being refused at the desk.
    allowBillingBalance: boolean("allow_billing_balance").notNull().default(true),
    status: accountStatus("status").notNull().default("open"),
    // Step 37: reception opens the account, the cashier takes the folder fee.
    // Until the receipt exists the account waits on the cashier's desk.
    registrationPaid: boolean("registration_paid").notNull().default(false),
    registrationReceiptId: uuid("registration_receipt_id").references((): AnyPgColumn => receipts.id),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // Step 54 phase 4: the count in GCSH/<year>/<count>, from a PC's block of 50 (the retry key).
    hospitalNoN: bigint("hospital_no_n", { mode: "number" }).unique(),
    numberBlockId: uuid("number_block_id").references((): AnyPgColumn => hospitalNumberBlocks.id),
    // Registered with no internet: accepted as written on the folder, differences listed for review.
    registeredOffline: boolean("registered_offline").notNull().default(false),
    // Step 60: opened by the lab for a walk-in (name, age, sex only); reception completes it.
    registeredByLab: boolean("registered_by_lab").notNull().default(false),
    clientRegisteredAt: timestamp("client_registered_at", { withTimezone: true }),
    offlineFlags: jsonb("offline_flags").$type<string[]>(),
    flagsReviewedAt: timestamp("flags_reviewed_at", { withTimezone: true }),
    flagsReviewedBy: text("flags_reviewed_by").references((): AnyPgColumn => user.id),
  },
  (table) => [
    index("accounts_holder_patient_idx").on(table.holderPatientId),
    index("accounts_payment_arrangement_idx").on(table.paymentArrangement),
  ],
);

export const patients = pgTable("patients", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  // Short form on a statement row: "ALH ASD", "MRS ASD". Defaults to initials.
  label: text("label"),
  surname: text("surname").notNull(),
  firstNames: text("first_names").notNull(),
  age: text("age").default(""),
  sex: text("sex").default(""),
  dob: text("dob").default(""),
  maritalStatus: text("marital_status").default(""),
  phone: text("phone").default(""),
  address: text("address").default(""),
  // Step 29: a mirror of the account's hospital_no, kept equal by a DB trigger
  // (members share it). Read it freely; the number itself lives on accounts.
  hospitalNumber: text("hospital_number").notNull(),
  nextOfKinName: text("next_of_kin_name").default(""),
  nextOfKinRelationship: text("next_of_kin_relationship").default(""),
  nextOfKinPhone: text("next_of_kin_phone").default(""),
  nextOfKinAddress: text("next_of_kin_address").default(""),
  xRayNumber: text("x_ray_number").default(""),
  placeOfOrigin: text("place_of_origin").default(""),
  tribe: text("tribe").default(""),
  occupation: text("occupation").default(""),
  religion: text("religion").default(""),
  bloodGroup: text("blood_group").default(""),
  rhesus: text("rhesus").default(""),
  genotype: text("genotype").default(""),
  allergies: text("allergies").default(""),
  status: text("status").default("Outpatient"),
  doctor: text("doctor").default(""),
  lastVisit: text("last_visit").default(""),
  paymentStatus: text("payment_status").notNull().default("pending"),
  paymentConfirmedAt: timestamp("payment_confirmed_at"),
  paymentConfirmedBy: text("payment_confirmed_by").default(""),
  paymentAmount: text("payment_amount").default(""),
  paymentMethod: text("payment_method").default(""),
  paymentReference: text("payment_reference").default(""),
  paymentEvidenceUrl: text("payment_evidence_url").default(""),
  paymentEvidenceName: text("payment_evidence_name").default(""),
  paymentNotes: text("payment_notes").default(""),
  insuranceScheme: text("insurance_scheme").default(""),
  scheme: patientScheme("scheme").notNull().default("self_paying"),
  // Enrollee (NHIS/KACHMA) or HMO (company) number; required unless self-paying (DB check).
  schemeNumber: text("scheme_number"),
  schemeValidTo: date("scheme_valid_to"),
  companyName: text("company_name"),
  // When the front desk last saved the scheme. Null = never confirmed (the
  // Step 25 backfill), which is what the Patients list's "Scheme not set" filter finds.
  schemeSetAt: timestamp("scheme_set_at"),
  // Step 31: this patient pays differently from the rest of their account. Null = the account's arrangement.
  paymentArrangement: paymentArrangement("payment_arrangement"),
  caseFileData: jsonb("case_file_data").default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("patients_payment_status_idx").on(table.paymentStatus),
  index("patients_scheme_idx").on(table.scheme),
  index("patients_account_idx").on(table.accountId),
  index("patients_hospital_number_idx").on(table.hospitalNumber),
]);

export const formRecords = pgTable(
  "form_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: formType("type").notNull(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    status: formStatus("status").notNull().default("draft"),
    data: jsonb("data").notNull().default({}),
    searchText: text("search_text").notNull().default(""),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
    deletedAt: timestamp("deleted_at"),
    deletedBy: text("deleted_by").references(() => user.id),
    // Step 54: bumped by a DB trigger on every change to data, status, patient or deletion
    // (scripts/migrate-step54.ts), never by the app. A save names the version it was
    // made from; if the record moved since, it is a conflict, not an overwrite.
    version: integer("version").notNull().default(1),
  },
  (table) => [
    index("form_records_type_idx").on(table.type),
    index("form_records_status_idx").on(table.status),
    index("form_records_patient_id_idx").on(table.patientId),
    index("form_records_updated_at_idx").on(table.updatedAt),
    index("form_records_deleted_at_idx").on(table.deletedAt),
    index("form_records_search_text_idx").on(table.searchText),
  ],
);

// ---------------------------------------------------------------------------
// Step 59: the laboratory's work on a lab request (scripts/migrate-step59.ts).
// lab_results is APPEND-ONLY (DB trigger): a correction is a new row pointing
// at the one it corrects, never an edit.
// ---------------------------------------------------------------------------

export const labWork = pgTable("lab_work", {
  formRecordId: uuid("form_record_id")
    .primaryKey()
    .references(() => formRecords.id, { onDelete: "cascade" }),
  /** The lab raised it for a walk-in: no doctor ordered this test. */
  raisedByLab: boolean("raised_by_lab").notNull().default(false),
  raisedBy: text("raised_by").references(() => user.id),
  claimedBy: text("claimed_by").references(() => user.id),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  // Step 60: a request the lab raised from its priced catalogue. Null on doctors' requests.
  //   draft            saved, not sent
  //   awaiting_payment sent; a cash patient pays at the cashier first (not enforced)
  //   awaiting_sample  paid, or charged to the account: in the Waiting queue
  billingStatus: text("billing_status").$type<"draft" | "awaiting_payment" | "awaiting_sample">(),
  /** The tests' prices added up when it was sent: frozen, as the discharge bill snapshot. */
  totalKobo: bigint("total_kobo", { mode: "number" }),
  /** The patient, so the cashier's queue needs no clinical table. */
  patientId: uuid("patient_id").references(() => patients.id, { onDelete: "cascade" }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  paidReceiptId: uuid("paid_receipt_id").references((): AnyPgColumn => receipts.id),
  paidAt: timestamp("paid_at", { withTimezone: true }),
});

// ---------------------------------------------------------------------------
// Step 60: the laboratory's priced test catalogue (scripts/migrate-step60.ts).
// Tests are deactivated, never deleted: requests reference them. Every price
// change is in lab_test_price_history (append-only, DB trigger).
// ---------------------------------------------------------------------------

export const labTests = pgTable("lab_tests", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  category: text("category").notNull(),
  priceKobo: bigint("price_kobo", { mode: "number" }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  /** What a panel contains, shown as a sub-line ("bilirubin, ALP, AST…"). */
  subTests: text("sub_tests"),
  sortOrder: integer("sort_order").notNull().default(0),
  /** Why the price needs checking; cleared when a super admin confirms or corrects it. */
  priceCheck: text("price_check"),
  createdBy: text("created_by").references(() => user.id),
  updatedBy: text("updated_by").references(() => user.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const labTestPriceHistory = pgTable(
  "lab_test_price_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    testId: uuid("test_id")
      .notNull()
      .references(() => labTests.id),
    /** Null when the test was created. Equal to the new price when it was confirmed unchanged. */
    oldPriceKobo: bigint("old_price_kobo", { mode: "number" }),
    newPriceKobo: bigint("new_price_kobo", { mode: "number" }).notNull(),
    /** Null for the seed from the hospital's price sheet. */
    changedBy: text("changed_by").references(() => user.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason").notNull().default(""),
  },
  (table) => [index("lab_test_price_history_test_idx").on(table.testId, table.changedAt)],
);

/** The tests on a lab-raised request, with the price frozen when it was sent. */
export const labRequestTests = pgTable(
  "lab_request_tests",
  {
    formRecordId: uuid("form_record_id")
      .notNull()
      .references(() => formRecords.id, { onDelete: "cascade" }),
    testId: uuid("test_id")
      .notNull()
      .references(() => labTests.id),
    name: text("name").notNull(),
    category: text("category").notNull(),
    subTests: text("sub_tests"),
    priceKobo: bigint("price_kobo", { mode: "number" }).notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.formRecordId, table.testId] })],
);

/** One line per requested test. Step 51 adds unit, reference range and flag to each line. */
export type LabResultLine = { testId: string; label: string; value: string };

export const labResults = pgTable(
  "lab_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    formRecordId: uuid("form_record_id")
      .notNull()
      .references(() => formRecords.id, { onDelete: "cascade" }),
    results: jsonb("results").$type<LabResultLine[]>().notNull(),
    comment: text("comment").notNull().default(""),
    enteredBy: text("entered_by")
      .notNull()
      .references(() => user.id),
    enteredByName: text("entered_by_name").notNull(),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
    correctsId: uuid("corrects_id").references((): AnyPgColumn => labResults.id, { onDelete: "cascade" }),
    correctionReason: text("correction_reason"),
  },
  (table) => [
    index("lab_results_request_idx").on(table.formRecordId, table.enteredAt),
    uniqueIndex("lab_results_first_idx").on(table.formRecordId).where(sql`corrects_id IS NULL`),
    uniqueIndex("lab_results_corrects_idx").on(table.correctsId).where(sql`corrects_id IS NOT NULL`),
  ],
);

export const shareLinks = pgTable("share_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  formRecordId: uuid("form_record_id")
    .notNull()
    .references(() => formRecords.id),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdBy: text("created_by")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const activityLogs = pgTable("activity_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id),
  formRecordId: uuid("form_record_id").references(() => formRecords.id),
  conversationId: uuid("conversation_id").references(() => conversations.id),
  action: activityAction("action").notNull(),
  // Step 16 role-change audit fields. Only populated for
  // super_admin_promoted/super_admin_demoted rows; null otherwise.
  targetUserId: text("target_user_id"),
  oldRole: text("old_role"),
  newRole: text("new_role"),
  reason: text("reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Step 28: the formulary's dosage forms, in picker order.
export const drugForm = pgEnum("drug_form", ["tablet", "capsule", "syrup", "suspension", "injection", "iv_antibiotic", "iv_fluid"]);
// Step 33: the unit a drug is counted and dispensed in. Packs are converted to it when received.
export const dispenseUnit = pgEnum("dispense_unit", ["tablet", "capsule", "bottle", "vial", "ampoule", "sachet", "tube", "bag", "suppository"]);

export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    category: text("category").notNull().default("Medication"),
    unit: text("unit").default("Tablet"),
    strength: text("strength").default(""),
    dosageForm: text("dosage_form").default("Oral"),
    // Price in NGN (Naira). 0 = not priced yet: shows "Set price" and can't be sold.
    unitPrice: integer("unit_price").notNull().default(0),
    defaultFrequency: text("default_frequency").default("TDS (3x daily)"),
    defaultDuration: text("default_duration").default("5 days"),
    stockQuantity: integer("stock_quantity").default(100),
    isAvailable: boolean("is_available").notNull().default(true),
    // Step 28: the formulary (drugs the hospital stocks) leads the prescription picker,
    // grouped by form and ordered by how often each is prescribed.
    form: drugForm("form"),
    inFormulary: boolean("in_formulary").notNull().default(false),
    // Prescriptions completed with this drug on them.
    dispenseCount: integer("dispense_count").notNull().default(0),
    // Step 33: stock control. Quantities are in dispense units; stock on hand is never stored
    // (it is SUM(stock_movements.quantity)). Off until the pharmacy takes the drug into stock.
    dispenseUnit: dispenseUnit("dispense_unit"),
    packSize: integer("pack_size").notNull().default(1),
    reorderLevel: integer("reorder_level").notNull().default(0),
    isStocked: boolean("is_stocked").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("inventory_items_category_idx").on(table.category),
    index("inventory_items_name_idx").on(table.name),
    index("inventory_items_formulary_idx").on(table.inFormulary, table.form),
  ]
);

// ---------------------------------------------------------------------------
// Internal admin-to-admin messaging
// ---------------------------------------------------------------------------

export const messageAttachmentKind = pgEnum("message_attachment_kind", [
  "form_record",
  "share_link",
  "file",
  "patient_file",
  "shift_report",
]);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dmKey: text("dm_key").unique(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at").notNull().defaultNow(),
  },
  (table) => [index("conversations_last_message_at_idx").on(table.lastMessageAt)],
);

export const conversationParticipants = pgTable(
  "conversation_participants",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at"),
    muted: boolean("muted").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.userId] }),
    index("conversation_participants_user_id_idx").on(table.userId),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderId: text("sender_id")
      .notNull()
      .references(() => user.id),
    body: text("body"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    editedAt: timestamp("edited_at"),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => [
    index("messages_conversation_id_created_at_idx").on(table.conversationId, table.createdAt),
  ],
);

export const messageAttachments = pgTable("message_attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id")
    .notNull()
    .references(() => messages.id, { onDelete: "cascade" }),
  kind: messageAttachmentKind("kind").notNull(),
  formRecordId: uuid("form_record_id").references(() => formRecords.id),
  shareLinkId: uuid("share_link_id").references(() => shareLinks.id),
  patientId: uuid("patient_id").references(() => patients.id),
  // Cashier shift report sent to management (Step 22). No FK: shift_reports is declared later in this file.
  shiftReportId: uuid("shift_report_id"),
  fileUrl: text("file_url"),
  fileName: text("file_name"),
  fileSize: integer("file_size"),
  mimeType: text("mime_type"),
});

// ---------------------------------------------------------------------------
// Step 17: append-only activity log.
//
// actorId/actorRoleAtTime/actorLabel are deliberately snapshots, not live
// joins — a later role change or (eventual) account deletion must never
// rewrite what already happened. actorId has no FK: the row must survive
// regardless of what happens to the user table.
// ---------------------------------------------------------------------------

export const activityCategory = pgEnum("activity_category", [
  "auth",
  "records",
  "sharing",
  "messages",
  "appointments",
  "accounts",
  "billing",
]);

export const activityEvents = pgTable(
  "activity_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    actorId: text("actor_id"),
    // Text since Step 37: rows written by an 'admin' keep saying so. A NOT VALID
    // check (scripts/step37-roles.ts) holds new rows to the current roles.
    actorRoleAtTime: text("actor_role_at_time"),
    actorLabel: text("actor_label"),
    category: activityCategory("category").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    summary: text("summary").notNull(),
    ipHash: text("ip_hash"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").default({}),
  },
  (table) => [
    index("activity_events_occurred_at_idx").on(table.occurredAt.desc()),
    index("activity_events_actor_occurred_idx").on(table.actorId, table.occurredAt.desc()),
    index("activity_events_category_occurred_idx").on(table.category, table.occurredAt.desc()),
    // GIN index on metadata is created via raw SQL in migrate-db.ts —
    // drizzle-kit's declarative index builder doesn't have a clean GIN+jsonb
    // helper in this version; this entry documents its existence.
  ],
);

// ---------------------------------------------------------------------------
// Step 18: Public & Staff Appointments Schema
// ---------------------------------------------------------------------------

export const appointmentStatus = pgEnum("appointment_status", [
  "booked",
  "arrived",
  "in_consultation",
  "completed",
  "cancelled",
  "no_show",
]);

export const appointmentBookedBy = pgEnum("appointment_booked_by", [
  "patient",
  "staff",
]);

export const doctors = pgTable(
  "doctors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => user.id),
    fullName: text("full_name").notNull(),
    specialty: text("specialty").notNull(),
    active: boolean("active").notNull().default(true),
    slotMinutes: integer("slot_minutes").notNull().default(30),
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("doctors_active_idx").on(table.active),
    index("doctors_specialty_idx").on(table.specialty),
  ],
);

export const doctorSchedules = pgTable(
  "doctor_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(), // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
    startsAt: text("starts_at").notNull(), // "09:00"
    endsAt: text("ends_at").notNull(),     // "17:00"
    effectiveFrom: timestamp("effective_from", { withTimezone: true }),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("doctor_schedules_doctor_weekday_idx").on(table.doctorId, table.weekday),
  ],
);

export const doctorTimeOff = pgTable(
  "doctor_time_off",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("doctor_time_off_doctor_idx").on(table.doctorId),
  ],
);

export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientUserId: text("patient_user_id").references(() => user.id),
    patientName: text("patient_name").notNull(),
    patientPhone: text("patient_phone").notNull(),
    patientEmail: text("patient_email"),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: appointmentStatus("status").notNull().default("booked"),
    reason: text("reason"),
    note: text("note"),
    bookedBy: appointmentBookedBy("booked_by").notNull().default("patient"),
    bookedByUserId: text("booked_by_user_id").references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledReason: text("cancelled_reason"),
  },
  (table) => [
    // CRITICAL PARTIAL UNIQUE INDEX PREVENTING DOUBLE-BOOKING AT DB LEVEL
    uniqueIndex("appointments_doctor_slot_unique_idx")
      .on(table.doctorId, table.startsAt)
      .where(sql`status NOT IN ('cancelled', 'no_show')`),
    index("appointments_patient_user_idx").on(table.patientUserId),
    index("appointments_starts_at_idx").on(table.startsAt),
    index("appointments_doctor_status_idx").on(table.doctorId, table.status),
  ],
);

export const smsLogs = pgTable(
  "sms_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipient: text("recipient").notNull(),
    message: text("message").notNull(),
    provider: text("provider").notNull().default("termii"),
    status: text("status").notNull().default("sent"),
    errorMessage: text("error_message"),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sms_logs_created_at_idx").on(table.createdAt),
  ],
);


// ---------------------------------------------------------------------------
// Medication administration chart: one row per prescribed drug, per day, per
// dose round, recording whether it was given (and, if not, why) so the next
// shift can see what has and hasn't been administered. Kept out of the
// prescription's form JSON so concurrent charting by different staff can't
// clobber each other via the editor's autosave.
// ---------------------------------------------------------------------------

export const medicationAdministrations = pgTable(
  "medication_administrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    formRecordId: uuid("form_record_id")
      .notNull()
      .references(() => formRecords.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    drugLabel: text("drug_label").notNull(),
    date: text("date").notNull(), // YYYY-MM-DD
    slot: text("slot").notNull(), // morning | afternoon | evening | night
    given: boolean("given").notNull(),
    reason: text("reason"),
    recordedBy: text("recorded_by").references(() => user.id),
    recordedByName: text("recorded_by_name").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("medication_administrations_dose_unique_idx").on(table.formRecordId, table.itemId, table.date, table.slot),
  ],
);

// ---------------------------------------------------------------------------
// Payment history. The patients.payment_* columns hold the current clearance
// state; each cashier confirmation also lands here so earlier payments are
// kept when a returning patient is cleared again.
// ---------------------------------------------------------------------------

export const patientPayments = pgTable(
  "patient_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    amount: text("amount").default(""),
    method: text("method").default(""),
    reference: text("reference").default(""),
    notes: text("notes").default(""),
    evidenceUrl: text("evidence_url").default(""),
    evidenceName: text("evidence_name").default(""),
    confirmedBy: text("confirmed_by").default(""),
    confirmedAt: timestamp("confirmed_at").notNull().defaultNow(),
    revertedAt: timestamp("reverted_at"),
  },
  (table) => [index("patient_payments_patient_id_idx").on(table.patientId)],
);

// ---------------------------------------------------------------------------
// Vital signs: one row per reading so the trend (and who took it, when) is
// kept. The Patients page shows the latest; the case file shows them all.
// ---------------------------------------------------------------------------

export const patientVitals = pgTable(
  "patient_vitals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    bloodPressure: text("blood_pressure"), // e.g. "120/80"
    pulse: integer("pulse"), // bpm
    temperature: text("temperature"), // °C, kept as entered e.g. "37.2"
    spo2: integer("spo2"), // %
    notes: text("notes"),
    recordedBy: text("recorded_by").references(() => user.id),
    recordedByName: text("recorded_by_name").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("patient_vitals_patient_recorded_idx").on(table.patientId, table.recordedAt)],
);

// ---------------------------------------------------------------------------
// Service catalogue & price list. Every amount is integer kobo in a bigint
// column (₦12,000 = 1200000) — never a float. A price of 0 means the hospital
// hasn't set it yet ("needs price"). Receipts must snapshot the price charged,
// never reference services.price_kobo, so old receipts keep old figures.
// ---------------------------------------------------------------------------

export const serviceCategories = pgTable("service_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const services = pgTable(
  "services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => serviceCategories.id),
    name: text("name").notNull(),
    code: text("code"),
    priceKobo: bigint("price_kobo", { mode: "number" }).notNull().default(0),
    // Matches the physical folder colours on the registration desk.
    folderColour: text("folder_colour"),
    // e.g. "Others": the cashier types the amount at the point of sale.
    allowCustomAmount: boolean("allow_custom_amount").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("services_category_name_unique_idx").on(table.categoryId, table.name)],
);

export const servicePriceHistory = pgTable(
  "service_price_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id),
    oldPriceKobo: bigint("old_price_kobo", { mode: "number" }).notNull(),
    newPriceKobo: bigint("new_price_kobo", { mode: "number" }).notNull(),
    changedBy: text("changed_by").references(() => user.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason").notNull(),
  },
  (table) => [index("service_price_history_service_idx").on(table.serviceId, table.changedAt)],
);

// ---------------------------------------------------------------------------
// Cashier shifts & receipts (Step 21). Receipts are cash-accountability
// records: numbered from a Postgres SEQUENCE (never count/max+1), never
// deleted (DB trigger), and only ever changed by voiding. Lines store the
// price AS CHARGED, not a reference to the current price.
// ---------------------------------------------------------------------------

export const paymentMode = pgEnum("payment_mode", ["cash", "transfer", "pos", "cheque"]);
export const receiptStatus = pgEnum("receipt_status", ["issued", "voided"]);
export const shiftStatus = pgEnum("shift_status", ["open", "closed"]);

export const cashierShifts = pgTable(
  "cashier_shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cashierId: text("cashier_id")
      .notNull()
      .references(() => user.id),
    // The desk shares one cashier account; whoever is on shift types their name at Start.
    // Null on shifts opened before that, which fall back to the account name.
    cashierName: text("cashier_name"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    status: shiftStatus("status").notNull().default("open"),
    // Cash already in the drawer at handover, entered when the shift starts.
    openingFloatKobo: bigint("opening_float_kobo", { mode: "number" }).notNull().default(0),
    // Set once, at close: what the system expected, what was counted, and the difference (counted − expected).
    expectedCashKobo: bigint("expected_cash_kobo", { mode: "number" }),
    countedCashKobo: bigint("counted_cash_kobo", { mode: "number" }),
    varianceKobo: bigint("variance_kobo", { mode: "number" }),
    closingNote: text("closing_note"),
    reportSentAt: timestamp("report_sent_at", { withTimezone: true }),
  },
  (table) => [
    // At most one open shift per cashier.
    uniqueIndex("cashier_shifts_one_open_idx").on(table.cashierId).where(sql`closed_at IS NULL`),
    index("cashier_shifts_opened_at_idx").on(table.openedAt),
  ],
);

export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // From receipt_no_seq; displayed zero-padded to 7 digits (0000001).
    receiptNo: bigint("receipt_no", { mode: "number" })
      .notNull()
      .unique()
      .default(sql`nextval('receipt_no_seq')`),
    // Deleting a patient file unlinks (SET NULL); payer_name keeps the receipt readable.
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    payerName: text("payer_name").notNull(),
    totalKobo: bigint("total_kobo", { mode: "number" }).notNull(),
    amountInWords: text("amount_in_words").notNull(),
    paymentMode: paymentMode("payment_mode").notNull(),
    tellerOrTransferRef: text("teller_or_transfer_ref"),
    chequeNo: text("cheque_no"),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => cashierShifts.id),
    issuedBy: text("issued_by")
      .notNull()
      .references(() => user.id),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    status: receiptStatus("status").notNull().default("issued"),
    voidedBy: text("voided_by").references(() => user.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    // Step 26: the scheme the sale was under, snapshotted for claims (the patient's
    // record may change later). Null on receipts issued before Step 26.
    scheme: patientScheme("scheme"),
    schemeNumber: text("scheme_number"),
    companyName: text("company_name"),
    // Step 54: the PC's block the number came from (null before blocks).
    blockId: uuid("block_id").references(() => receiptBlocks.id),
    // Step 54: issued on a PC with no internet and accepted as printed when it arrived.
    issuedOffline: boolean("issued_offline").notNull().default(false),
    clientIssuedAt: timestamp("client_issued_at", { withTimezone: true }),
    // What had changed by the time it arrived (prices, shift, scheme), for the super admin.
    offlineFlags: jsonb("offline_flags").$type<string[]>(),
    flagsReviewedAt: timestamp("flags_reviewed_at", { withTimezone: true }),
    flagsReviewedBy: text("flags_reviewed_by").references(() => user.id),
  },
  (table) => [
    index("receipts_shift_idx").on(table.shiftId, table.issuedAt),
    index("receipts_patient_idx").on(table.patientId),
    index("receipts_issued_at_idx").on(table.issuedAt),
  ],
);

export const receiptLines = pgTable(
  "receipt_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    serviceId: uuid("service_id").references(() => services.id),
    description: text("description").notNull(),
    qty: integer("qty").notNull(),
    unitPriceKobo: bigint("unit_price_kobo", { mode: "number" }).notNull(),
    // Step 26: the full value dispensed, split into what the scheme owes and what the
    // patient paid at the desk. DB check: covered + paid = line total, none negative.
    lineTotalKobo: bigint("line_total_kobo", { mode: "number" }).notNull(),
    coveredKobo: bigint("covered_kobo", { mode: "number" }).notNull().default(0),
    paidKobo: bigint("paid_kobo", { mode: "number" }).notNull(),
    // Step 34: the pharmacy drug sold on this line (FK in scripts/step34-finance.ts). Null on older lines.
    drugId: uuid("drug_id"),
  },
  (table) => [index("receipt_lines_receipt_idx").on(table.receiptId)],
);

// One row per print. The first print is the original; later ones print "DUPLICATE".
export const receiptPrints = pgTable(
  "receipt_prints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    printedBy: text("printed_by").references(() => user.id),
    printedAt: timestamp("printed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("receipt_prints_receipt_idx").on(table.receiptId)],
);

// Immutable snapshot of a shift's report, written when the shift closes.
// Reopening it later shows what was sent, not what the data looks like now.
export const shiftReports = pgTable("shift_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  shiftId: uuid("shift_id")
    .notNull()
    .unique()
    .references(() => cashierShifts.id),
  snapshot: jsonb("snapshot").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Step 29: the account ledger. The ONLY source of truth for a balance:
// balance = SUM(amount_kobo) over entries that aren't voided. No balance is
// stored anywhere. A charge is money OWED, never money received: it is never
// summed with receipts, and only a deposit/payment (which carries the desk
// receipt that took the cash) links the two. Append-only (DB trigger): a
// mistake is voided with a reason, never edited or deleted.
// ---------------------------------------------------------------------------

export const accountEntryKind = pgEnum("account_entry_kind", ["charge", "deposit", "payment", "adjustment", "balance_bf"]);
export const accountEntryCategory = pgEnum("account_entry_category", ["consultation", "lab", "drugs", "scan", "admission", "other"]);

export const accountEntries = pgTable(
  "account_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    // Which member it was for. The balance still belongs to the account.
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    // The clinical date, which may differ from when it was typed.
    entryDate: date("entry_date").notNull(),
    kind: accountEntryKind("kind").notNull(),
    category: accountEntryCategory("category").notNull(),
    description: text("description").notNull(),
    // POSITIVE = owed (charge); NEGATIVE = deposit, payment or credit. DB checks the sign per kind.
    amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
    // Set only when money changed hands at the desk (deposit/payment).
    receiptId: uuid("receipt_id").references(() => receipts.id),
    // The stay it belongs to (Step 30): set automatically while the member has an open admission.
    // FK to admissions is created in scripts/step30-admissions.ts (declared later in this file).
    admissionId: uuid("admission_id"),
    // Step 34: the drug a charge was for (desk sales, completed prescriptions). FK in scripts/step34-finance.ts.
    drugId: uuid("drug_id"),
    // Step 31, deposits/payments: what the account owed just before, printed as the receipt's Previous Balance.
    balanceBeforeKobo: bigint("balance_before_kobo", { mode: "number" }),
    // The completed lab request / prescription that posted it, so completing it again never charges twice.
    formRecordId: uuid("form_record_id").references(() => formRecords.id, { onDelete: "set null" }),
    postedBy: text("posted_by")
      .notNull()
      .references(() => user.id),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
  },
  (table) => [
    index("account_entries_account_idx").on(table.accountId, table.entryDate),
    index("account_entries_patient_idx").on(table.patientId),
    index("account_entries_posted_idx").on(table.postedBy, table.postedAt),
    index("account_entries_form_record_idx").on(table.formRecordId),
  ],
);

// Step 29: whether completing a clinical form posts its charge to the
// patient's account. One row per form type; no row = off.
export const formAutopostSettings = pgTable("form_autopost_settings", {
  formType: formType("form_type").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  updatedBy: text("updated_by").references(() => user.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Step 30: admissions and the Medical Bill. A bill is one patient's stay; the
// balance behind it belongs to the account. Once prepared, a bill's figures
// are frozen in `snapshot` (DB trigger): a late charge needs a REVISED bill,
// which supersedes it. Numbers come from discharge_bill_no_seq.
// ---------------------------------------------------------------------------

export const admissionStatus = pgEnum("admission_status", ["admitted", "bill_pending", "discharged"]);
export const dischargeBillStatus = pgEnum("discharge_bill_status", ["draft", "awaiting_approval", "approved", "settled"]);

export const admissions = pgTable(
  "admissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    ward: text("ward").notNull(),
    bed: text("bed"),
    admittedAt: date("admitted_at").notNull(),
    dischargedAt: date("discharged_at"),
    status: admissionStatus("status").notNull().default("admitted"),
    // The current bill (the latest revision). FK created in scripts/step30-admissions.ts.
    dischargeBillId: uuid("discharge_bill_id"),
    admittedBy: text("admitted_by")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("admissions_one_open_idx").on(table.patientId).where(sql`status <> 'discharged'`),
    index("admissions_account_idx").on(table.accountId, table.status),
  ],
);

export const dischargeBills = pgTable(
  "discharge_bills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    billNo: bigint("bill_no", { mode: "number" })
      .notNull()
      .unique()
      .default(sql`nextval('discharge_bill_no_seq')`),
    admissionId: uuid("admission_id")
      .notNull()
      .references(() => admissions.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    totalBillKobo: bigint("total_bill_kobo", { mode: "number" }).notNull(),
    depositKobo: bigint("deposit_kobo", { mode: "number" }).notNull(),
    balanceKobo: bigint("balance_kobo", { mode: "number" }).notNull(),
    snapshot: jsonb("snapshot").notNull(),
    preparedBy: text("prepared_by")
      .notNull()
      .references(() => user.id),
    preparedAt: timestamp("prepared_at", { withTimezone: true }).notNull().defaultNow(),
    approvedBy: text("approved_by").references(() => user.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    supersedesBillId: uuid("supersedes_bill_id"),
    status: dischargeBillStatus("status").notNull().default("awaiting_approval"),
  },
  (table) => [index("discharge_bills_admission_idx").on(table.admissionId)],
);

export const billingSettings = pgTable("billing_settings", {
  id: text("id").primaryKey().default("default"),
  // Discharge waits for management to approve the bill (the paper's MGT signature). Default on.
  billApprovalRequired: boolean("bill_approval_required").notNull().default(true),
  // Step 31: only a super admin may put an account (or a patient) on Billing. Default off.
  billingRequiresApproval: boolean("billing_requires_approval").notNull().default(false),
  // Step 31: list the charges a payment settles on its receipt. Default off: a long stay runs to pages.
  itemisePaymentReceipt: boolean("itemise_payment_receipt").notNull().default(false),
  updatedBy: text("updated_by").references(() => user.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The statement of account's middle columns. Seeded CONS / LAB / DRUGS (the paper format).
export const statementColumns = pgTable("statement_columns", {
  category: accountEntryCategory("category").primaryKey(),
  label: text("label").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  enabled: boolean("enabled").notNull().default(true),
});

// ---------------------------------------------------------------------------
// Step 33: pharmacy stock. A batch is a delivery; stock_movements is the
// append-only ledger and the ONLY source of quantity: stock on hand =
// SUM(quantity) over non-voided movements, per batch and per drug. DB checks
// the sign per kind; a trigger allows only a void. unit_cost_kobo is what the
// hospital PAID (the price list is what it charges) and is not granted to
// the cashier role. DDL: scripts/step33-stock.ts.
// ---------------------------------------------------------------------------

export const stockMovementKind = pgEnum("stock_movement_kind", ["receipt", "dispense", "return", "adjustment", "expiry_writeoff", "damage"]);

export const stockBatches = pgTable(
  "stock_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    drugId: uuid("drug_id")
      .notNull()
      .references(() => inventoryItems.id),
    batchNo: text("batch_no").notNull(),
    expiryDate: date("expiry_date").notNull(),
    quantityReceived: integer("quantity_received").notNull(),
    unitCostKobo: bigint("unit_cost_kobo", { mode: "number" }).notNull(),
    supplier: text("supplier"),
    invoiceNo: text("invoice_no"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    receivedBy: text("received_by")
      .notNull()
      .references(() => user.id),
  },
  (table) => [index("stock_batches_drug_expiry_idx").on(table.drugId, table.expiryDate)],
);

export const stockTakes = pgTable("stock_takes", {
  id: uuid("id").primaryKey().defaultRandom(),
  takenBy: text("taken_by")
    .notNull()
    .references(() => user.id),
  takenAt: timestamp("taken_at", { withTimezone: true }).notNull().defaultNow(),
  note: text("note"),
});

export const stockTakeLines = pgTable(
  "stock_take_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stockTakeId: uuid("stock_take_id")
      .notNull()
      .references(() => stockTakes.id),
    drugId: uuid("drug_id")
      .notNull()
      .references(() => inventoryItems.id),
    expected: integer("expected").notNull(),
    counted: integer("counted").notNull(),
    variance: integer("variance").notNull(),
    reason: text("reason"),
  },
  (table) => [index("stock_take_lines_take_idx").on(table.stockTakeId)],
);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    drugId: uuid("drug_id")
      .notNull()
      .references(() => inventoryItems.id),
    // Null: stock that left with no batch to come from (a negative balance), or a surplus found at a count.
    batchId: uuid("batch_id").references(() => stockBatches.id),
    kind: stockMovementKind("kind").notNull(),
    // Dispense units. Positive adds, negative removes.
    quantity: integer("quantity").notNull(),
    reason: text("reason"),
    prescriptionId: uuid("prescription_id").references(() => formRecords.id, { onDelete: "set null" }),
    receiptId: uuid("receipt_id").references(() => receipts.id),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    stockTakeId: uuid("stock_take_id").references(() => stockTakes.id),
    movedBy: text("moved_by")
      .notNull()
      .references(() => user.id),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
  },
  (table) => [
    index("stock_movements_drug_idx").on(table.drugId, table.movedAt),
    index("stock_movements_batch_idx").on(table.batchId),
  ],
);

// ---------------------------------------------------------------------------
// Step 34: expenses, the money going out. Append-only (DB trigger allows only
// a void). A received stock batch posts its drug purchase automatically.
// ---------------------------------------------------------------------------

export const expenseCategory = pgEnum("expense_category", [
  "drug_purchase",
  "consumables",
  "salaries",
  "utilities",
  "diesel",
  "rent",
  "maintenance",
  "equipment",
  "transport",
  "other",
]);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expenseDate: date("expense_date").notNull(),
    category: expenseCategory("category").notNull(),
    description: text("description").notNull(),
    amountKobo: bigint("amount_kobo", { mode: "number" }).notNull(),
    payee: text("payee"),
    paymentMethod: paymentMode("payment_method"),
    reference: text("reference"),
    stockBatchId: uuid("stock_batch_id")
      .unique()
      .references(() => stockBatches.id),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => user.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
  },
  (table) => [index("expenses_date_idx").on(table.expenseDate)],
);

// ---------------------------------------------------------------------------
// Step 48: the errors the super admin sees under Settings → Errors. Only the
// shape of each error (src/lib/sentry-scrub.ts shapeMessage), never patient
// data; Sentry holds the stack traces. scripts/migrate-step48.ts creates it.
// ---------------------------------------------------------------------------

export const appErrors = pgTable(
  "app_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    // server | payment | transaction | test
    kind: text("kind").notNull(),
    route: text("route"),
    role: text("role"),
    message: text("message").notNull(),
    sentryEventId: text("sentry_event_id"),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
  },
  (table) => [index("app_errors_occurred_at_idx").on(table.occurredAt.desc())],
);

/**
 * Step 54: every time a PC lost the internet, and for how long (scripts/migrate-step54.ts).
 * The id is made on the PC, so an outage sent twice is stored once. Settings →
 * Offline shows the monthly summary: how many, total minutes, longest.
 */
export const deviceOutages = pgTable(
  "device_outages",
  {
    id: uuid("id").primaryKey(),
    deviceId: text("device_id").notNull(),
    userId: text("user_id").references(() => user.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("device_outages_started_at_idx").on(table.startedAt.desc())],
);

/**
 * Step 54: idempotency keys. Every write from a PC's queue carries a key made on
 * the PC; the first request stores its answer here in the same transaction as
 * the write, and any retry with the same key gets that answer back, unchanged.
 */
export const clientOps = pgTable("client_ops", {
  key: text("key").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id),
  kind: text("kind").notNull(),
  status: integer("status").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Step 54: work a PC gave up sending (5 attempts, or refused outright), so the
 * super admin sees it under Settings → Offline with the reason. The work itself
 * stays on the PC; nothing clinical is stored here. Resolved when it goes through.
 */
export const syncFailures = pgTable("sync_failures", {
  key: text("key").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id),
  deviceId: text("device_id").notNull(),
  kind: text("kind").notNull(),
  recordId: text("record_id"),
  reason: text("reason").notNull(),
  attempts: integer("attempts").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  reportedAt: timestamp("reported_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});

/**
 * Step 54 phase 5: a prescription handed over with no internet. The drugs left
 * the shelf, so it is always recorded when it arrives (the stock movements are
 * in stock_movements as usual); every one is listed under Settings → Offline
 * until someone reconciles the stock. `id` is the PC's own id for it.
 */
export const offlineDispenses = pgTable("offline_dispenses", {
  id: uuid("id").primaryKey(),
  prescriptionId: uuid("prescription_id").references(() => formRecords.id, { onDelete: "set null" }),
  patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
  patientName: text("patient_name").notNull(),
  dispensedBy: text("dispensed_by")
    .notNull()
    .references(() => user.id),
  deviceId: text("device_id").notNull(),
  clientDispensedAt: timestamp("client_dispensed_at", { withTimezone: true }).notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  /** What the pharmacy handed over: drug, name as shown, quantity. */
  lines: jsonb("lines").$type<{ drugId: string; name: string; quantity: number }[]>().notNull(),
  /** What had changed by the time it arrived. Empty still means: count the stock. */
  flags: jsonb("flags").$type<string[]>().notNull().default([]),
  reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
  reconciledBy: text("reconciled_by").references(() => user.id),
});

/**
 * Step 54: 200 receipt numbers reserved for one cashier on one PC, carved off
 * receipt_no_seq by reserve_receipt_block() (scripts/migrate-step54.ts). The PC
 * issues from it online and offline; every number ends up a receipt or a
 * returned number with a reason.
 */
export const receiptBlocks = pgTable("receipt_blocks", {
  id: uuid("id").primaryKey().defaultRandom(),
  cashierId: text("cashier_id").notNull().references(() => user.id),
  deviceId: text("device_id").notNull(),
  firstNo: bigint("first_no", { mode: "number" }).notNull().unique(),
  lastNo: bigint("last_no", { mode: "number" }).notNull(),
  reservedAt: timestamp("reserved_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: text("closed_by").references(() => user.id),
  closeReason: text("close_reason"),
});

/** Step 54: a number from a block that will never be a receipt, and why. */
export const receiptNumberReturns = pgTable("receipt_number_returns", {
  receiptNo: bigint("receipt_no", { mode: "number" }).primaryKey(),
  blockId: uuid("block_id").notNull().references(() => receiptBlocks.id),
  reason: text("reason").notNull(),
  returnedBy: text("returned_by").notNull().references(() => user.id),
  returnedAt: timestamp("returned_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Step 54 E: hospital numbers, as receipt_blocks: 50 per person per PC, carved off hospital_no_seq. */
export const hospitalNumberBlocks = pgTable("hospital_number_blocks", {
  id: uuid("id").primaryKey().defaultRandom(),
  holderId: text("holder_id")
    .notNull()
    .references(() => user.id),
  deviceId: text("device_id").notNull(),
  firstNo: bigint("first_no", { mode: "number" }).notNull().unique(),
  lastNo: bigint("last_no", { mode: "number" }).notNull(),
  reservedAt: timestamp("reserved_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: text("closed_by").references(() => user.id),
  closeReason: text("close_reason"),
});

export const hospitalNumberReturns = pgTable("hospital_number_returns", {
  n: bigint("n", { mode: "number" }).primaryKey(),
  blockId: uuid("block_id").notNull().references(() => hospitalNumberBlocks.id),
  reason: text("reason").notNull(),
  returnedBy: text("returned_by").notNull().references(() => user.id),
  returnedAt: timestamp("returned_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Step 57: notifications for every account, and each person's own settings.
// Created by scripts/migrate-step57.ts.
// ---------------------------------------------------------------------------

/** One row per person told something. Read rows are cleared after 30 days. */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    link: text("link"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
    relatedType: text("related_type"),
    relatedId: text("related_id"),
    /** A timed check's key (e.g. "obs:<admission>:<gap start>"), so no one is told twice. */
    dedupeKey: text("dedupe_key"),
  },
  (table) => [
    index("notifications_user_idx").on(table.userId, table.createdAt),
    uniqueIndex("notifications_dedupe_idx").on(table.userId, table.dedupeKey).where(sql`dedupe_key IS NOT NULL`),
  ],
);

/** Step 57: a person's own settings. No row = the defaults for their role. */
export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** Notification kinds this person turned off. */
  mutedKinds: jsonb("muted_kinds").$type<string[]>().notNull().default([]),
  /** The chime. Null = the role's default (off for patients, on for staff). */
  sound: boolean("sound"),
  /** A nurse's wards, for "new admission to my ward". Empty = every ward. */
  wards: jsonb("wards").$type<string[]>().notNull().default([]),
  textSize: text("text_size").$type<"normal" | "large" | "larger">().notNull().default("normal"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Step 57: one row, when the timed notification checks last ran. */
export const notificationChecks = pgTable("notification_checks", {
  id: integer("id").primaryKey(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
});
