import "server-only";
import { and, inArray, sql } from "drizzle-orm";
import { accountEntries, accounts } from "@/db/schema";
import { accountBalancesKobo, type Client } from "@/lib/accounts";
import { allows, type Role } from "@/lib/permissions";

/**
 * Field-level access (Step 37). Hiding a page is not access control: every
 * endpoint and page that returns a patient, a prescription or an account
 * passes it through one of the serialisers below, which keep ONLY the fields
 * the caller's role may see. They are allow-lists: a column added to the
 * table later is stripped for everyone until it is named here.
 *
 *   identity  who the patient is and how to reach them        every staff role
 *   cover     who pays: scheme, arrangement                    super, doctor, reception, cashier
 *   balance   what the account owes, read-only                 super, reception, cashier
 *   money     the old per-patient payment fields               super, cashier
 *   clinical  blood group, genotype, ALLERGIES, the case file  super, doctor, nurse
 *   lab       lab requests and their results (Step 59)       super, doctor, nurse, laboratory
 *
 * The laboratory gets identity (which carries age and sex: reference ranges
 * differ by both) and lab history only: no prescriptions, reports, vitals,
 * medication or amounts.
 *
 * A doctor gets the cover type and an overdue flag, never an amount.
 */

const IDENTITY = [
  "id",
  "accountId",
  "label",
  "surname",
  "firstNames",
  "age",
  "sex",
  "dob",
  "maritalStatus",
  "phone",
  "address",
  "hospitalNumber",
  "nextOfKinName",
  "nextOfKinRelationship",
  "nextOfKinPhone",
  "nextOfKinAddress",
  "placeOfOrigin",
  "tribe",
  "occupation",
  "religion",
  "status",
  "doctor",
  "lastVisit",
  "createdAt",
  "updatedAt",
  // Not an amount: whether the folder fee is still owed (the AWAITING PAYMENT chip).
  "registrationPaid",
] as const;

const COVER = ["scheme", "schemeNumber", "schemeValidTo", "companyName", "schemeSetAt", "insuranceScheme", "paymentArrangement", "accountArrangement"] as const;
const BALANCE = ["balanceKobo"] as const;
const MONEY = [
  "paymentStatus",
  "paymentConfirmedAt",
  "paymentConfirmedBy",
  "paymentAmount",
  "paymentMethod",
  "paymentReference",
  "paymentEvidenceUrl",
  "paymentEvidenceName",
  "paymentNotes",
] as const;
const CLINICAL = ["bloodGroup", "rhesus", "genotype", "allergies", "xRayNumber", "caseFileData"] as const;
const OVERDUE = ["overdue"] as const;

/** The patient fields a role may receive. */
export function patientFieldsFor(role: Role | string | null | undefined): readonly string[] {
  const fields: string[] = [];
  if (!allows(role, "patients.search")) return fields; // patients and unknown roles get nothing
  fields.push(...IDENTITY);
  if (allows(role, "billing.cover")) fields.push(...COVER);
  if (allows(role, "billing.balance")) fields.push(...BALANCE);
  else if (allows(role, "billing.cover")) fields.push(...OVERDUE);
  if (allows(role, "billing.history")) fields.push(...MONEY);
  if (allows(role, "clinical.read")) fields.push(...CLINICAL);
  return fields;
}

function pick<T extends object>(row: T, fields: readonly string[]): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in row) out[f] = (row as Record<string, unknown>)[f];
  return out as Partial<T>;
}

/** One patient, stripped to what `role` may see. */
export function patientSummary<T extends object>(role: Role | string | null | undefined, row: T): Partial<T> {
  return pick(row, patientFieldsFor(role));
}

export function patientSummaries<T extends object>(role: Role | string | null | undefined, rows: T[]): Partial<T>[] {
  const fields = patientFieldsFor(role);
  return rows.map((r) => pick(r, fields));
}

/** The patient detail endpoint: the record plus the lists around it, each gated. */
export function patientDetailFor<P extends object>(
  role: Role | string | null | undefined,
  detail: { patient: P; records: unknown[]; receipts: unknown[]; payments: unknown[]; vitals: unknown[]; labHistory?: unknown[] },
) {
  return {
    patient: patientSummary(role, detail.patient),
    ...(allows(role, "lab.requests") ? { labHistory: detail.labHistory ?? [] } : {}),
    ...(allows(role, "clinical.read") ? { records: detail.records, vitals: detail.vitals } : {}),
    ...(allows(role, "billing.history") ? { receipts: detail.receipts, payments: detail.payments } : {}),
  };
}

// ---------------------------------------------------------------------------
// Money state per account: the balance (for those who may see it) and the
// doctor's overdue flag. Overdue = the account owes money and nothing has been
// paid into it for OVERDUE_DAYS (counting from when it opened).
// ---------------------------------------------------------------------------

export const OVERDUE_DAYS = 30;

export async function accountsOverdue(client: Client, accountIds: string[]): Promise<Set<string>> {
  if (!accountIds.length) return new Set();
  const rows = await client
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
        inArray(accounts.id, accountIds),
        sql`(SELECT coalesce(sum(${accountEntries.amountKobo}), 0) FROM ${accountEntries}
             WHERE ${accountEntries.accountId} = ${accounts.id} AND ${accountEntries.voidedAt} IS NULL) > 0`,
        sql`coalesce((SELECT max(${accountEntries.postedAt}) FROM ${accountEntries}
             WHERE ${accountEntries.accountId} = ${accounts.id} AND ${accountEntries.voidedAt} IS NULL
               AND ${accountEntries.kind} IN ('deposit', 'payment')), ${accounts.openedAt})
             < now() - make_interval(days => ${OVERDUE_DAYS})`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * Adds balanceKobo or overdue to each row (by its accountId), only where the
 * role may see it, so the serialiser has something to keep. Rows for roles
 * with neither come back unchanged.
 */
export async function withAccountMoney<T extends { accountId: string }>(
  client: Client,
  role: Role | string | null | undefined,
  rows: T[],
): Promise<(T & { balanceKobo?: number; overdue?: boolean })[]> {
  const ids = [...new Set(rows.map((r) => r.accountId))];
  if (allows(role, "billing.balance")) {
    const balances = await accountBalancesKobo(client, ids);
    return rows.map((r) => ({ ...r, balanceKobo: balances.get(r.accountId) ?? 0 }));
  }
  if (allows(role, "billing.cover")) {
    const overdue = await accountsOverdue(client, ids);
    return rows.map((r) => ({ ...r, overdue: overdue.has(r.accountId) }));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Prescriptions as the pharmacy sees them: the drugs, the doses, and the
// patient's allergies. Never the medical report, never lab results, never the
// rest of the form.
// ---------------------------------------------------------------------------

export type DispensaryItem = {
  key: string;
  inventoryItemId: string | null;
  drugName: string;
  strength: string;
  dose: string;
  route: string;
  frequency: string;
  duration: string;
  quantity: string;
};

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** A prescription form's data, as the pharmacy may see it: the items' drug and dose fields, and the patient's allergies. */
export function prescriptionForDispensary(data: unknown, patient: { allergies?: string | null }): { items: DispensaryItem[]; allergies: string; pharmacyNotes: string } {
  const raw = (data ?? {}) as { items?: unknown; pharmacyNotes?: unknown };
  const items = Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [];
  return {
    items: items.map((i, n) => ({
      key: str(i.id) || String(n),
      inventoryItemId: str(i.inventoryItemId) || null,
      drugName: str(i.drugName),
      strength: str(i.strength),
      dose: str(i.dose),
      route: str(i.route),
      frequency: str(i.frequency),
      duration: str(i.duration),
      quantity: str(i.quantity),
    })),
    allergies: (patient.allergies ?? "").trim(),
    // Step 62: the doctor's one line for the pharmacy.
    pharmacyNotes: str(raw.pharmacyNotes).trim(),
  };
}

// ---------------------------------------------------------------------------
// Accounts. A doctor gets the cover type and an overdue boolean. No amounts.
// ---------------------------------------------------------------------------

export type DoctorAccountView = {
  id: string;
  hospitalNo: string;
  displayName: string;
  holderName: string | null;
  arrangement: string;
  scheme: string | null;
  overdue: boolean;
  registrationPaid: boolean;
  members: { id: string; name: string; isHolder: boolean }[];
};

export async function accountForDoctor(
  client: Client,
  account: { id: string; hospitalNo: string; displayName: string; holderName: string | null; arrangement: string; scheme: string | null; registrationPaid: boolean },
  members: { id: string; name: string; isHolder: boolean }[],
): Promise<DoctorAccountView> {
  const overdue = (await accountsOverdue(client, [account.id])).has(account.id);
  return {
    id: account.id,
    hospitalNo: account.hospitalNo,
    displayName: account.displayName,
    holderName: account.holderName,
    arrangement: account.arrangement,
    scheme: account.scheme,
    overdue,
    registrationPaid: account.registrationPaid,
    members: members.map((m) => ({ id: m.id, name: m.name, isHolder: m.isHolder })),
  };
}

