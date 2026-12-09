"use server";

import { and, asc, eq, ilike, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { getCashierDb } from "@/db/cashier";
import { accounts, formAutopostSettings, patients, serviceCategories, services } from "@/db/schema";
import { getRole, requireBillingAccess, requireStaff, requireSuperAdmin } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import {
  getAccountSummary,
  getLedger,
  lagosToday,
  moveMember,
  postEntries,
  transferHolder,
  voidEntry,
  type AccountMember,
  type AccountSummary,
  type LedgerActor,
  type LedgerRow,
} from "@/lib/accounts";
import { ENTRY_CATEGORIES, type EntryCategory } from "@/lib/account-labels";
import { parseNairaToKobo } from "@/lib/money";
import type { PatientScheme } from "@/lib/patient-scheme";

// Reads and ledger writes run on the restricted cashier_app connection, so the
// account page shows no clinical data whoever opens it (a cashier or a doctor).
// Moving members and the holder flag change patients/accounts: main connection.

type Result = { success: true } | { success: false; error: string };

async function billingActor(): Promise<LedgerActor> {
  const { session, role } = await requireBillingAccess();
  return { id: session.user.id, name: session.user.name, role };
}

function done(path: string): Result {
  revalidatePath(path);
  return { success: true };
}

export type AccountPageData = {
  account: AccountSummary;
  members: AccountMember[];
  ledger: LedgerRow[];
  viewer: { id: string; role: "cashier" | "admin" | "super_admin" };
};

export async function getAccountPageData(
  accountId: string,
  filter: { patientId?: string | null; from?: string | null; to?: string | null } = {},
): Promise<AccountPageData | null> {
  const { session, role } = await requireBillingAccess();
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  const client = getCashierDb();
  const summary = await getAccountSummary(client, accountId);
  if (!summary) return null;
  return { ...summary, ledger: await getLedger(client, accountId, filter), viewer: { id: session.user.id, role } };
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
  const session = await requireSuperAdmin();
  const res = await moveMember({ id: session.user.id, name: session.user.name, role: "super_admin" }, patientId, toHospitalNo ?? "", reason ?? "");
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath(`/accounts/${res.value.accountId}`);
  return done(`/accounts/${fromAccountId}`);
}

export async function makeAccountHolder(accountId: string, patientId: string, reason: string): Promise<Result> {
  const session = await requireSuperAdmin();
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
  balanceKobo: number;
};

/** "Whose account does this bill to?": shown on every patient record. */
export async function getPatientAccountLink(patientId: string): Promise<PatientAccountLink | null> {
  await requireBillingAccess();
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) return null;
  const client = getCashierDb();
  const [p] = await client.select({ accountId: patients.accountId }).from(patients).where(eq(patients.id, patientId));
  if (!p) return null;
  const summary = await getAccountSummary(client, p.accountId);
  if (!summary) return null;
  const a = summary.account;
  return {
    accountId: a.id,
    hospitalNo: a.hospitalNo,
    displayName: a.displayName,
    sponsorName: a.holderName,
    isHolder: a.holderPatientId === patientId,
    balanceKobo: a.balanceKobo,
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
  /** The holder's enrollee/HMO details, to prefill a new member on the account's scheme. */
  schemeNumber: string | null;
  schemeValidTo: string | null;
  companyName: string | null;
  members: AccountMember[];
};

/** Reception types a hospital number: the ACCOUNT, its holder and members. */
export async function findAccountForRegistration(hospitalNo: string): Promise<RegistrationAccount | null> {
  await requireStaff();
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
    schemeNumber: account.scheme ? holder?.schemeNumber ?? null : null,
    schemeValidTo: account.scheme ? holder?.schemeValidTo ?? null : null,
    companyName: account.scheme === "company" ? holder?.companyName ?? null : null,
    members,
  };
}

export type RegistrationFolder = { id: string; name: string; folderColour: string | null; priceKobo: number };

/** The registration folders on the price list (pink/family, white/single, blue/NHIS, ...). */
export async function getRegistrationFolders(): Promise<RegistrationFolder[]> {
  await requireStaff();
  return db
    .select({ id: services.id, name: services.name, folderColour: services.folderColour, priceKobo: services.priceKobo })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(and(ilike(serviceCategories.name, "registration%"), eq(services.active, true)))
    .orderBy(asc(services.sortOrder), asc(services.name));
}

// ---------------------------------------------------------------------------
// Settings: post completed clinical forms to accounts (default off)
// ---------------------------------------------------------------------------

export type AutopostSettings = { lab: boolean; prescription: boolean };

export async function getAutopostSettings(): Promise<AutopostSettings> {
  await requireSuperAdmin();
  const rows = await db.select({ formType: formAutopostSettings.formType, enabled: formAutopostSettings.enabled }).from(formAutopostSettings);
  const on = (t: string) => rows.find((r) => r.formType === t)?.enabled ?? false;
  return { lab: on("lab"), prescription: on("prescription") };
}

export async function setAutopost(formType: "lab" | "prescription", enabled: boolean): Promise<Result> {
  const session = await requireSuperAdmin();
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
