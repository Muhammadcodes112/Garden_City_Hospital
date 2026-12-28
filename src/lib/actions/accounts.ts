"use server";

import { and, asc, eq, ilike, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCashierDb } from "@/db/cashier";
import { accountEntries, accounts, billingSettings, formAutopostSettings, patients, receiptPrints, receipts, serviceCategories, services } from "@/db/schema";
import { allows, getRole, requireCan, type Action } from "@/lib/authz";
import { accountForDoctor, accountsOverdue, type DoctorAccountView } from "@/lib/patient-summary";
import { getSchemeSection, type SchemeSection } from "@/lib/scheme-account";
import { logEvent } from "@/lib/activity";
import {
  changeAccountArrangement,
  getAccountPayments,
  getAccountSummary,
  getBillingSettings,
  getLedger,
  lagosToday,
  moveMember,
  postEntries,
  transferHolder,
  voidEntry,
  type AccountMember,
  type AccountPayment,
  type AccountSummary,
  type LedgerActor,
  type LedgerRow,
} from "@/lib/accounts";
import { ENTRY_CATEGORIES, type EntryCategory } from "@/lib/account-labels";
import { parseNairaToKobo } from "@/lib/money";
import { formatReceiptNo } from "@/lib/validators/cashier";
import type { PatientScheme } from "@/lib/patient-scheme";
import { PAYMENT_ARRANGEMENTS, type PaymentArrangement } from "@/lib/payment-arrangement";
import { needsPrice } from "@/lib/service-pricing";

// Reads and ledger writes run on the restricted cashier_app connection, so the
// account page shows no clinical data whoever opens it (a cashier or a doctor).
// Moving members and the holder flag change patients/accounts: main connection.

type Result = { success: true } | { success: false; error: string };

async function billingActor(action: Action = "billing.ledger"): Promise<LedgerActor> {
  const session = await requireCan(action);
  return { id: session.user.id, name: session.user.name, role: session.role };
}

function done(path: string): Result {
  revalidatePath(path);
  return { success: true };
}

export type AccountPageData = {
  account: AccountSummary;
  members: AccountMember[];
  ledger: LedgerRow[];
  /** Step 31: every receipt taken against the account, most recent first. */
  payments: AccountPayment[];
  /** Step 42: reception reads the ledger and payments; canWrite (billing.ledger) is what posts, voids and reprints. */
  viewer: { id: string; role: "cashier" | "super_admin" | "reception"; canWrite: boolean };
  /** "Billing requires approval": only a super admin may choose Billing. */
  billingRequiresApproval: boolean;
  /** Step 38: NHIS, KACHMA and Corporate accounts only. */
  scheme: SchemeSection | null;
};

/** Reception: the balance figure, read-only, the cover and the members. No ledger, no receipts. */
export type AccountBalanceView = {
  account: Omit<AccountSummary, "holderPhone"> & { registrationPaid: boolean };
  members: AccountMember[];
  scheme: SchemeSection | null;
};

/**
 * The account page, cut to the viewer's role (Step 37): the full ledger for
 * the cashier and a super admin, the balance for reception, and for a doctor
 * the cover type and an overdue flag with no amount anywhere.
 */
export type AccountPageView =
  | ({ view: "ledger" } & AccountPageData)
  | ({ view: "balance" } & AccountBalanceView)
  | { view: "cover"; account: DoctorAccountView };

export async function getAccountPageData(
  accountId: string,
  filter: { patientId?: string | null; from?: string | null; to?: string | null } = {},
): Promise<AccountPageView | null> {
  const session = await requireCan("billing.cover");
  const role = session.role;
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  const client = getCashierDb();
  const summary = await getAccountSummary(client, accountId);
  if (!summary) return null;
  const [{ registrationPaid }] = await client.select({ registrationPaid: accounts.registrationPaid }).from(accounts).where(eq(accounts.id, accountId));
  if (!allows(role, "billing.balance")) {
    const a = summary.account;
    return { view: "cover", account: await accountForDoctor(client, { ...a, registrationPaid }, summary.members) };
  }
  if (!allows(role, "billing.history")) {
    const { holderPhone: _phone, ...account } = summary.account;
    return { view: "balance", account: { ...account, registrationPaid }, members: summary.members, scheme: await getSchemeSection(client, summary.account) };
  }
  const [ledger, payments, settings] = await Promise.all([
    getLedger(client, accountId, filter),
    getAccountPayments(client, accountId),
    getBillingSettings(client),
  ]);
  return {
    view: "ledger",
    scheme: await getSchemeSection(client, summary.account),
    ...summary,
    ledger,
    payments,
    viewer: { id: session.user.id, role: role as "cashier" | "super_admin" | "reception", canWrite: allows(role, "billing.ledger") },
    billingRequiresApproval: settings.billingRequiresApproval,
  };
}

/** A charge or an adjustment typed on the account page by a cashier or admin. */
export async function postAccountEntry(
  accountId: string,
  input: {
    patientId: string | null;
    entryDate: string;
    kind: "charge" | "adjustment";
    /** Adjustments only: a credit lowers what is owed, a debit raises it. */
    direction: "debit" | "credit";
    category: EntryCategory;
    description: string;
    amount: string;
  },
): Promise<Result> {
  const actor = await billingActor();
  const kobo = parseNairaToKobo(input.amount ?? "");
  if (kobo === null || kobo <= 0) return { success: false, error: "Enter the amount" };
  if (!ENTRY_CATEGORIES.includes(input.category)) return { success: false, error: "Choose a category" };
  if (input.kind !== "charge" && input.kind !== "adjustment") return { success: false, error: "Choose charge or adjustment" };
  const amountKobo = input.kind === "adjustment" && input.direction === "credit" ? -kobo : kobo;
  const res = await postEntries(
    getCashierDb(),
    actor,
    accountId,
    [{ patientId: input.patientId || null, entryDate: input.entryDate || lagosToday(), kind: input.kind, category: input.category, description: input.description ?? "", amountKobo }],
    "account_page",
  );
  return res.ok ? done(`/accounts/${accountId}`) : { success: false, error: res.error };
}

/** Super admin: the figure an account carried on paper, so it starts there instead of at zero. */
export async function postOpeningBalance(accountId: string, input: { entryDate: string; amount: string; inCredit: boolean }): Promise<Result> {
  const actor = await billingActor();
  if (actor.role !== "super_admin") return { success: false, error: "Only a super admin posts an opening balance" };
  const kobo = parseNairaToKobo(input.amount ?? "");
  if (kobo === null || kobo <= 0) return { success: false, error: "Enter the balance brought forward" };
  if (!input.entryDate) return { success: false, error: "Enter the date of the balance" };
  const res = await postEntries(
    getCashierDb(),
    actor,
    accountId,
    [
      {
        entryDate: input.entryDate,
        kind: "balance_bf",
        category: "other",
        description: input.inCredit ? "Balance brought forward (in credit)" : "Balance brought forward",
        amountKobo: input.inCredit ? -kobo : kobo,
      },
    ],
    "account_page",
  );
  return res.ok ? done(`/accounts/${accountId}`) : { success: false, error: res.error };
}

export async function voidAccountEntry(accountId: string, entryId: string, reason: string): Promise<Result> {
  const actor = await billingActor();
  const res = await voidEntry(getCashierDb(), actor, entryId, reason ?? "");
  return res.ok ? done(`/accounts/${accountId}`) : { success: false, error: res.error };
}

export async function moveMemberToAccount(fromAccountId: string, patientId: string, toHospitalNo: string, reason: string): Promise<Result> {
  const session = await requireCan("management");
  const res = await moveMember({ id: session.user.id, name: session.user.name, role: "super_admin" }, patientId, toHospitalNo ?? "", reason ?? "");
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath(`/accounts/${res.value.accountId}`);
  return done(`/accounts/${fromAccountId}`);
}

export async function makeAccountHolder(accountId: string, patientId: string, reason: string): Promise<Result> {
  const session = await requireCan("management");
  const res = await transferHolder({ id: session.user.id, name: session.user.name, role: "super_admin" }, accountId, patientId, reason ?? "");
  return res.ok ? done(`/accounts/${accountId}`) : { success: false, error: res.error };
}

// ---------------------------------------------------------------------------
// Patient record & registration
// ---------------------------------------------------------------------------

export type PatientAccountLink = {
  accountId: string;
  hospitalNo: string;
  displayName: string;
  sponsorName: string;
  isHolder: boolean;
  /** Not an amount: false until the cashier takes the folder fee (the AWAITING PAYMENT chip). */
  registrationPaid: boolean;
  /** Step 37, by role: the balance for reception and the cashier; for a doctor the cover and an overdue flag. */
  arrangement: PaymentArrangement | null;
  balanceKobo: number | null;
  overdue: boolean | null;
  /** Whether the viewer may open the account page at all. */
  canOpen: boolean;
};

/** "Whose account does this bill to?": shown on every patient record, cut to the viewer's role. */
export async function getPatientAccountLink(patientId: string): Promise<PatientAccountLink | null> {
  const session = await requireCan("patients.search");
  const role = session.role;
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) return null;
  const client = getCashierDb();
  const [p] = await client.select({ accountId: patients.accountId }).from(patients).where(eq(patients.id, patientId));
  if (!p) return null;
  const summary = await getAccountSummary(client, p.accountId);
  if (!summary) return null;
  const a = summary.account;
  const [{ registrationPaid }] = await client.select({ registrationPaid: accounts.registrationPaid }).from(accounts).where(eq(accounts.id, a.id));
  const cover = allows(role, "billing.cover");
  const balance = allows(role, "billing.balance");
  return {
    accountId: a.id,
    hospitalNo: a.hospitalNo,
    displayName: a.displayName,
    sponsorName: a.holderName,
    isHolder: a.holderPatientId === patientId,
    registrationPaid,
    arrangement: cover ? a.arrangement : null,
    balanceKobo: balance ? a.balanceKobo : null,
    overdue: cover && !balance ? (await accountsOverdue(client, [a.id])).has(a.id) : null,
    canOpen: cover,
  };
}

export type RegistrationAccount = {
  id: string;
  hospitalNo: string;
  displayName: string;
  type: AccountSummary["type"];
  status: "open" | "closed";
  holderName: string;
  scheme: PatientScheme | null;
  arrangement: PaymentArrangement;
  allowBillingBalance: boolean;
  /** The holder's enrollee/HMO details, to prefill a new member on the account's scheme. */
  schemeNumber: string | null;
  schemeValidTo: string | null;
  companyName: string | null;
  members: AccountMember[];
};

/** Reception types a hospital number: the ACCOUNT, its holder and members. */
export async function findAccountForRegistration(hospitalNo: string): Promise<RegistrationAccount | null> {
  await requireCan("patients.register");
  const no = hospitalNo.trim();
  if (!no) return null;
  const [a] = await db.select({ id: accounts.id }).from(accounts).where(sql`lower(${accounts.hospitalNo}) = lower(${no})`);
  if (!a) return null;
  const summary = await getAccountSummary(db, a.id);
  if (!summary) return null;
  const { account, members } = summary;
  const [holder] = account.holderPatientId
    ? await db
        .select({ schemeNumber: patients.schemeNumber, schemeValidTo: patients.schemeValidTo, companyName: patients.companyName })
        .from(patients)
        .where(eq(patients.id, account.holderPatientId))
    : [];
  return {
    id: account.id,
    hospitalNo: account.hospitalNo,
    displayName: account.displayName,
    type: account.type,
    status: account.status,
    holderName: account.holderName,
    scheme: account.scheme,
    arrangement: account.arrangement,
    allowBillingBalance: account.allowBillingBalance,
    schemeNumber: account.scheme ? holder?.schemeNumber ?? null : null,
    schemeValidTo: account.scheme ? holder?.schemeValidTo ?? null : null,
    companyName: account.scheme === "company" ? holder?.companyName ?? null : null,
    members,
  };
}

export type RegistrationFolder = { id: string; name: string; folderColour: string | null; priceKobo: number };

/** The registration folders on the price list (pink/family, white/single, blue/NHIS, ...). */
/** Step 49: only folders with a price; an unpriced one waits on the price list for a super admin. */
export async function getRegistrationFolders(): Promise<RegistrationFolder[]> {
  await requireCan("patients.register");
  const rows = await db
    .select({ id: services.id, name: services.name, folderColour: services.folderColour, priceKobo: services.priceKobo, allowCustomAmount: services.allowCustomAmount, category: serviceCategories.name })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(and(ilike(serviceCategories.name, "registration%"), eq(services.active, true)))
    .orderBy(asc(services.sortOrder), asc(services.name));
  return rows.filter((f) => !needsPrice(f, f.category)).map(({ id, name, folderColour, priceKobo }) => ({ id, name, folderColour, priceKobo }));
}

// ---------------------------------------------------------------------------
// Settings: post completed clinical forms to accounts (default off)
// ---------------------------------------------------------------------------

export type AutopostSettings = { lab: boolean; prescription: boolean };

export async function getAutopostSettings(): Promise<AutopostSettings> {
  await requireCan("management");
  const rows = await db.select({ formType: formAutopostSettings.formType, enabled: formAutopostSettings.enabled }).from(formAutopostSettings);
  const on = (t: string) => rows.find((r) => r.formType === t)?.enabled ?? false;
  return { lab: on("lab"), prescription: on("prescription") };
}

export async function setAutopost(formType: "lab" | "prescription", enabled: boolean): Promise<Result> {
  const session = await requireCan("management");
  if (formType !== "lab" && formType !== "prescription") return { success: false, error: "Unknown form type" };
  await db.transaction(async (tx) => {
    await tx
      .insert(formAutopostSettings)
      .values({ formType, enabled, updatedBy: session.user.id, updatedAt: new Date() })
      .onConflictDoUpdate({ target: formAutopostSettings.formType, set: { enabled, updatedBy: session.user.id, updatedAt: new Date() } });
    await logEvent({
      tx,
      category: "billing",
      action: "account.autopost_setting",
      summary: `${session.user.name} turned ${enabled ? "ON" : "OFF"} posting completed ${formType === "lab" ? "lab requests" : "prescriptions"} to patients' accounts`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: getRole(session),
      targetType: "form_autopost_setting",
      targetId: formType,
      metadata: { formType, enabled },
    });
  });
  return done("/price-list");
}

// ---------------------------------------------------------------------------
// Step 31: the payment arrangement, payments on the patient record, reprints
// ---------------------------------------------------------------------------

/** Admin action: an account's arrangement changes, with a logged reason. Leaving Billing with a balance warns, never blocks. */
export async function changeArrangement(
  accountId: string,
  input: { arrangement: PaymentArrangement; allowBillingBalance: boolean; reason: string },
): Promise<{ success: true; warning: string | null } | { success: false; error: string }> {
  const session = await requireCan("billing.arrangement");
  if (!PAYMENT_ARRANGEMENTS.includes(input.arrangement)) return { success: false, error: "Choose a payment arrangement" };
  const actor = { id: session.user.id, name: session.user.name, role: getRole(session) as LedgerActor["role"] };
  const res = await changeAccountArrangement(db, actor, accountId, {
    arrangement: input.arrangement,
    allowBillingBalance: input.allowBillingBalance !== false,
    reason: input.reason ?? "",
  });
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath(`/accounts/${accountId}`);
  return { success: true, warning: res.value.warning };
}

export type PatientPayments = {
  account: { id: string; hospitalNo: string; displayName: string; sponsorName: string; isHolder: boolean; balanceKobo: number };
  /** Payments the cashier attributed to this member. The balance is the account's, never theirs. */
  payments: AccountPayment[];
  /** Step 42: false for reception, which reads but never reprints. */
  canReprint: boolean;
};

export async function getPatientPayments(patientId: string): Promise<PatientPayments | null> {
  const { role } = await requireCan("billing.history");
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) return null;
  const client = getCashierDb();
  const [p] = await client.select({ accountId: patients.accountId }).from(patients).where(eq(patients.id, patientId));
  if (!p) return null;
  const summary = await getAccountSummary(client, p.accountId);
  if (!summary) return null;
  const a = summary.account;
  return {
    account: { id: a.id, hospitalNo: a.hospitalNo, displayName: a.displayName, sponsorName: a.holderName, isHolder: a.holderPatientId === patientId, balanceKobo: a.balanceKobo },
    payments: await getAccountPayments(client, a.id, { patientId }),
    canReprint: allows(role, "billing.ledger"),
  };
}

/**
 * Records a reprint of a receipt taken against an account, before it is
 * opened. A reprint keeps the receipt's number and prints "REPRINT" with the
 * time; it never issues a new number.
 */
export async function recordAccountReceiptPrint(accountId: string, receiptId: string): Promise<{ success: true; printId: string; copy: number } | { success: false; error: string }> {
  const session = await requireCan("billing.ledger");
  const role = session.role;
  if (!/^[0-9a-f-]{36}$/i.test(accountId) || !/^[0-9a-f-]{36}$/i.test(receiptId)) return { success: false, error: "Receipt not found" };
  const client = getCashierDb();
  const [r] = await client
    .select({ receiptNo: receipts.receiptNo, hospitalNo: accounts.hospitalNo })
    .from(accountEntries)
    .innerJoin(receipts, eq(accountEntries.receiptId, receipts.id))
    .innerJoin(accounts, eq(accountEntries.accountId, accounts.id))
    .where(and(eq(accountEntries.accountId, accountId), eq(accountEntries.receiptId, receiptId)));
  if (!r) return { success: false, error: "Receipt not found" };
  return client.transaction(async (tx) => {
    const [print] = await tx.insert(receiptPrints).values({ receiptId, printedBy: session.user.id }).returning({ id: receiptPrints.id });
    const [{ copy }] = await tx.select({ copy: sql<number>`count(*)::int` }).from(receiptPrints).where(eq(receiptPrints.receiptId, receiptId));
    await logEvent({
      tx,
      category: "billing",
      action: copy > 1 ? "receipt.reprinted" : "receipt.printed",
      summary: `${session.user.name} ${copy > 1 ? `re-printed (copy ${copy})` : "printed"} receipt ${formatReceiptNo(r.receiptNo)}, a payment on account ${r.hospitalNo}`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: role,
      targetType: "receipt",
      targetId: receiptId,
      metadata: { copy, accountId },
    });
    return { success: true as const, printId: print!.id, copy: copy! };
  });
}

// ---------------------------------------------------------------------------
// Settings (Step 31): who may grant Billing, itemised payment receipts
// ---------------------------------------------------------------------------

export async function setBillingSetting(key: "billingRequiresApproval" | "itemisePaymentReceipt", on: boolean): Promise<Result> {
  const session = await requireCan("management");
  if (key !== "billingRequiresApproval" && key !== "itemisePaymentReceipt") return { success: false, error: "Unknown setting" };
  const label = key === "billingRequiresApproval" ? "\"Billing requires approval\" (only a super admin puts a patient on Billing)" : "itemised charges on payment receipts";
  await db.transaction(async (tx) => {
    await tx.update(billingSettings).set({ [key]: on, updatedBy: session.user.id, updatedAt: new Date() }).where(eq(billingSettings.id, "default"));
    await logEvent({
      tx,
      category: "billing",
      action: key === "billingRequiresApproval" ? "billing_setting.billing_approval" : "billing_setting.itemise_payment_receipt",
      summary: `${session.user.name} turned ${on ? "ON" : "OFF"} ${label}`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: "super_admin",
      targetType: "billing_settings",
      targetId: "default",
      metadata: { [key]: on },
    });
  });
  return done("/price-list");
}
