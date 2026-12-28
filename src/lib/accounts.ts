import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { allows } from "@/lib/permissions";
import { db } from "@/db";
import { accountEntries, accounts, admissions, billingSettings, cashierShifts, formAutopostSettings, inventoryItems, patients, receipts, services, user } from "@/db/schema";
import { logEvent, type ActorRole } from "@/lib/activity";
import { CASHIER_VOID_WINDOW_HOURS, isWithinCashierVoidWindow } from "@/lib/cashier-policy";
import { formatKobo, MAX_PRICE_KOBO } from "@/lib/money";
import { ALL_LAB_TESTS } from "@/lib/lab-tests/catalog";
import {
  ENTRY_KIND_LABELS,
  type AccountType,
  type EntryCategory,
  type EntryKind,
} from "@/lib/account-labels";
import type { PatientScheme } from "@/lib/patient-scheme";
import { ARRANGEMENT_LABELS, accountSchemeFor, type PaymentArrangement } from "@/lib/payment-arrangement";
import { formatReceiptNo, type PaymentMode } from "@/lib/validators/cashier";

/**
 * Sponsor accounts and the account ledger (Step 29).
 *
 * A ledger entry is money OWED (a charge) or credited, never money received
 * at the desk: that is a receipt. The two meet only on a deposit/payment
 * entry, which carries the receipt that took the cash. Nothing here ever adds
 * ledger amounts to receipt amounts, and the balance is never stored:
 * it is SUM(amount_kobo) over the account's entries that aren't voided.
 *
 * Every function takes the client to run on: the cashier area passes its
 * restricted cashier_app connection (or its transaction), clinical code the
 * main connection.
 */

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Client = Db | Tx;

export type LedgerActor = { id: string; name: string; role: ActorRole };
export type LedgerResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

const fail = (status: 400 | 403 | 404 | 409, error: string) => ({ ok: false, status, error }) as const;

function actorFields(a: LedgerActor) {
  return { actorId: a.id, actorLabel: a.name, actorRoleAtTime: a.role };
}

/** Today in Lagos as YYYY-MM-DD: the default clinical date of an entry. */
export function lagosToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

/** "Sani Dauda" -> "SD": the default statement label. */
export function initialsLabel(firstNames: string, surname: string): string | null {
  const s = `${firstNames} ${surname}`
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return s || null;
}

/** Runs `fn` in a transaction: a new one on a connection, a savepoint inside one. */
function inTx<T>(client: Client, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return client.transaction(fn);
}

// ---------------------------------------------------------------------------
// Balance
// ---------------------------------------------------------------------------

const liveAmount = sql<number>`coalesce(sum(${accountEntries.amountKobo}) filter (where ${accountEntries.voidedAt} is null), 0)::bigint`;

/** Positive = the account owes the hospital; negative = in credit. */
export async function accountBalanceKobo(client: Client, accountId: string): Promise<number> {
  const [row] = await client.select({ balance: liveAmount }).from(accountEntries).where(eq(accountEntries.accountId, accountId));
  return Number(row?.balance ?? 0);
}

export async function accountBalancesKobo(client: Client, accountIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(accountIds.map((id) => [id, 0]));
  if (accountIds.length === 0) return out;
  const rows = await client
    .select({ accountId: accountEntries.accountId, balance: liveAmount })
    .from(accountEntries)
    .where(inArray(accountEntries.accountId, accountIds))
    .groupBy(accountEntries.accountId);
  for (const r of rows) out.set(r.accountId, Number(r.balance));
  return out;
}

// ---------------------------------------------------------------------------
// Posting: the ONE write path for ledger entries (desk, clinical forms, account page)
// ---------------------------------------------------------------------------

export type EntryInput = {
  patientId?: string | null;
  entryDate?: string;
  kind: EntryKind;
  category: EntryCategory;
  description: string;
  amountKobo: number;
  receiptId?: string | null;
  formRecordId?: string | null;
  /** Step 34: the pharmacy drug charged for. */
  drugId?: string | null;
  /** Normally left out: an entry for a member with an open stay is tagged with it automatically. */
  admissionId?: string | null;
};

export type PostSource = "desk" | "deposit" | "form" | "account_page";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Sign per kind, matching the DB check: charges owed (+), deposits/payments in (−). */
function signError(e: EntryInput): string | null {
  if (!Number.isSafeInteger(e.amountKobo) || e.amountKobo === 0) return "An entry needs a non-zero amount";
  if (Math.abs(e.amountKobo) > MAX_PRICE_KOBO) return `An entry can't exceed ${formatKobo(MAX_PRICE_KOBO)}`;
  if (e.kind === "charge" && e.amountKobo < 0) return "A charge is a positive amount";
  if ((e.kind === "deposit" || e.kind === "payment") && e.amountKobo > 0) return "A deposit or payment is a negative amount";
  if ((e.kind === "deposit" || e.kind === "payment") !== Boolean(e.receiptId)) {
    return e.receiptId ? "Only a deposit or payment carries a receipt" : "A deposit or payment is taken at the cashier desk, with a receipt";
  }
  return null;
}

/**
 * Posts entries to one account, in one transaction, with an activity event
 * per entry. Rules: the account is open; a member named on an entry belongs
 * to it; opening balances (balance_bf) are super-admin only and one per account.
 */
export async function postEntries(
  client: Client,
  actor: LedgerActor,
  accountId: string,
  entries: EntryInput[],
  source: PostSource,
): Promise<LedgerResult<{ entryIds: string[] }>> {
  if (entries.length === 0) return fail(400, "Nothing to post");
  const [account] = await client
    .select({ id: accounts.id, hospitalNo: accounts.hospitalNo, displayName: accounts.displayName, status: accounts.status })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account) return fail(404, "Account not found");
  if (account.status !== "open") return fail(409, `Account ${account.hospitalNo} is closed`);

  for (const e of entries) {
    const err = signError(e);
    if (err) return fail(400, err);
    if (!e.description.trim()) return fail(400, "Describe what the entry is for");
    if (e.entryDate && !DATE_ONLY.test(e.entryDate)) return fail(400, "The entry date must be a date");
    if (e.kind === "balance_bf" && actor.role !== "super_admin") return fail(403, "Only a super admin posts an opening balance");
  }
  const memberIds = [...new Set(entries.map((e) => e.patientId).filter((id): id is string => Boolean(id)))];
  if (memberIds.length) {
    const members = await client
      .select({ id: patients.id })
      .from(patients)
      .where(and(inArray(patients.id, memberIds), eq(patients.accountId, accountId)));
    if (members.length !== memberIds.length) return fail(400, `That person isn't a member of account ${account.hospitalNo}`);
  }
  if (entries.some((e) => e.kind === "balance_bf")) {
    const [existing] = await client
      .select({ id: accountEntries.id })
      .from(accountEntries)
      .where(and(eq(accountEntries.accountId, accountId), eq(accountEntries.kind, "balance_bf"), isNull(accountEntries.voidedAt)));
    if (existing || entries.filter((e) => e.kind === "balance_bf").length > 1) {
      return fail(409, `Account ${account.hospitalNo} already has an opening balance. Void it first to post a different one.`);
    }
  }

  // Step 30: entries posted while a member is admitted belong to that stay, so the discharge
  // bill knows them. An entry for the account itself goes to its stay when only one is open.
  const openStays = await client
    .select({ id: admissions.id, patientId: admissions.patientId })
    .from(admissions)
    .where(and(eq(admissions.accountId, accountId), ne(admissions.status, "discharged")));
  const stayFor = (e: EntryInput): string | null => {
    if (e.admissionId !== undefined) return e.admissionId;
    if (e.kind === "balance_bf") return null;
    if (e.patientId) return openStays.find((s) => s.patientId === e.patientId)?.id ?? null;
    return openStays.length === 1 ? openStays[0]!.id : null;
  };

  const today = lagosToday();
  const entryIds = await inTx(client, async (tx) => {
    // One writer per account at a time, so a payment's Previous Balance can't miss a concurrent entry.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${accountId}))`);
    let running = entries.some((e) => e.receiptId) ? await accountBalanceKobo(tx, accountId) : 0;
    const before = entries.map((e) => {
      const b = running;
      running += e.amountKobo;
      return e.receiptId ? b : null;
    });
    const rows = await tx
      .insert(accountEntries)
      .values(
        entries.map((e, i) => ({
          accountId,
          patientId: e.patientId ?? null,
          entryDate: e.entryDate || today,
          kind: e.kind,
          category: e.category,
          description: e.description.trim(),
          amountKobo: e.amountKobo,
          receiptId: e.receiptId ?? null,
          formRecordId: e.formRecordId ?? null,
          drugId: e.drugId ?? null,
          admissionId: stayFor(e),
          balanceBeforeKobo: before[i],
          postedBy: actor.id,
        })),
      )
      .returning({ id: accountEntries.id });
    for (const [i, e] of entries.entries()) {
      const opening = e.kind === "balance_bf";
      await logEvent({
        tx,
        category: "billing",
        action: opening ? "account.balance_bf" : "account.entry_posted",
        summary: opening
          ? `${actor.name} set the opening balance of account ${account.hospitalNo} (${account.displayName}) to ${formatKobo(e.amountKobo)} as at ${e.entryDate || today}`
          : `${actor.name} posted ${ENTRY_KIND_LABELS[e.kind].toLowerCase()} ${formatKobo(Math.abs(e.amountKobo))} to account ${account.hospitalNo} (${account.displayName}): ${e.description.trim()}`,
        ...actorFields(actor),
        targetType: "account_entry",
        targetId: rows[i]!.id,
        metadata: {
          accountId,
          hospitalNo: account.hospitalNo,
          kind: e.kind,
          category: e.category,
          amountKobo: e.amountKobo,
          patientId: e.patientId ?? null,
          entryDate: e.entryDate || today,
          receiptId: e.receiptId ?? null,
          formRecordId: e.formRecordId ?? null,
          source,
        },
      });
    }
    return rows.map((r) => r.id);
  });
  return { ok: true, value: { entryIds } };
}

/**
 * Voids an entry with a reason; the row stays visible, struck through. A
 * deposit/payment is voided only by voiding its receipt (the cash and the
 * credit go together). The poster may void their own entry within the
 * cashier void window; a super admin any entry, logged as privileged.
 */
export async function voidEntry(client: Client, actor: LedgerActor, entryId: string, reason: string): Promise<LedgerResult<{ voided: true }>> {
  const trimmed = reason.trim();
  if (trimmed.length < 3) return fail(400, "A void needs a typed reason");
  if (!/^[0-9a-f-]{36}$/i.test(entryId)) return fail(404, "Entry not found");
  const [e] = await client
    .select({
      id: accountEntries.id,
      accountId: accountEntries.accountId,
      hospitalNo: accounts.hospitalNo,
      kind: accountEntries.kind,
      description: accountEntries.description,
      amountKobo: accountEntries.amountKobo,
      receiptId: accountEntries.receiptId,
      postedBy: accountEntries.postedBy,
      postedAt: accountEntries.postedAt,
      voidedAt: accountEntries.voidedAt,
    })
    .from(accountEntries)
    .innerJoin(accounts, eq(accountEntries.accountId, accounts.id))
    .where(eq(accountEntries.id, entryId));
  if (!e) return fail(404, "Entry not found");
  if (e.voidedAt) return fail(409, "This entry is already voided");
  if (e.receiptId) return fail(409, "This was paid at the desk: void its receipt instead, which voids this entry with it");
  const privileged = actor.role === "super_admin";
  if (!privileged) {
    if (e.postedBy !== actor.id) return fail(403, "You can only void entries you posted. Ask a super admin.");
    if (!isWithinCashierVoidWindow(e.postedAt)) {
      return fail(403, `Entries older than ${CASHIER_VOID_WINDOW_HOURS} hours can only be voided by a super admin.`);
    }
  }

  await inTx(client, async (tx) => {
    await tx
      .update(accountEntries)
      .set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: trimmed })
      .where(and(eq(accountEntries.id, entryId), isNull(accountEntries.voidedAt)));
    await logEvent({
      tx,
      category: "billing",
      action: privileged ? "account.entry_voided_privileged" : "account.entry_voided",
      summary: `${actor.name}${privileged ? " (super admin, privileged)" : ""} voided ${ENTRY_KIND_LABELS[e.kind].toLowerCase()} ${formatKobo(Math.abs(e.amountKobo))} on account ${e.hospitalNo} (${e.description}): ${trimmed}`,
      ...actorFields(actor),
      targetType: "account_entry",
      targetId: entryId,
      metadata: { accountId: e.accountId, hospitalNo: e.hospitalNo, kind: e.kind, amountKobo: e.amountKobo, reason: trimmed, privileged, postedBy: e.postedBy },
    });
  });
  return { ok: true, value: { voided: true } };
}

/** A voided receipt takes its deposit/payment entry with it, in the receipt's transaction. */
export async function voidEntriesForReceipt(tx: Tx, actor: LedgerActor, receiptId: string, receiptNo: string, reason: string): Promise<void> {
  const voided = await tx
    .update(accountEntries)
    .set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: `Receipt ${receiptNo} voided: ${reason}` })
    .where(and(eq(accountEntries.receiptId, receiptId), isNull(accountEntries.voidedAt)))
    .returning({ id: accountEntries.id, accountId: accountEntries.accountId, amountKobo: accountEntries.amountKobo });
  for (const v of voided) {
    await logEvent({
      tx,
      category: "billing",
      action: "account.entry_voided",
      summary: `${actor.name} voided receipt ${receiptNo}, which removed its ${formatKobo(Math.abs(v.amountKobo))} credit from the account`,
      ...actorFields(actor),
      targetType: "account_entry",
      targetId: v.id,
      metadata: { accountId: v.accountId, receiptId, amountKobo: v.amountKobo, reason },
    });
  }
}

// ---------------------------------------------------------------------------
// Accounts & members
// ---------------------------------------------------------------------------

export type NewAccountInput = {
  type: AccountType;
  hospitalNo: string;
  displayName?: string | null;
  folderServiceId?: string | null;
  /** Step 31. Left out: Cash. accounts.scheme follows from it. */
  arrangement?: PaymentArrangement;
  allowBillingBalance?: boolean;
  /** Corporate or absent sponsor only: the name the bill prints. Otherwise the registered patient holds it. */
  holderName?: string | null;
  holderPhone?: string | null;
};

type PatientValues = Omit<typeof patients.$inferInsert, "id" | "accountId" | "hospitalNumber">;

/**
 * Registers a patient: on a new account (they hold it, unless a company or
 * absent sponsor is named), or as a member of an existing open account. The
 * patient's hospital number is always the account's (DB trigger).
 */
export async function registerPatient(
  tx: Tx,
  actor: LedgerActor,
  values: PatientValues,
  choice: { mode: "new"; account: NewAccountInput } | { mode: "existing"; accountId: string },
  /** Step 54: the id a PC made for a patient it created offline, so every retry names the same one. */
  givenPatientId?: string,
): Promise<LedgerResult<{ patientId: string; accountId: string; hospitalNo: string }>> {
  const patientId = givenPatientId ?? crypto.randomUUID();
  const label = values.label?.trim() || initialsLabel(values.firstNames, values.surname);
  let account: { id: string; hospitalNo: string; displayName: string };

  if (choice.mode === "existing") {
    const [a] = await tx
      .select({ id: accounts.id, hospitalNo: accounts.hospitalNo, displayName: accounts.displayName, status: accounts.status })
      .from(accounts)
      .where(eq(accounts.id, choice.accountId));
    if (!a) return fail(404, "That account no longer exists");
    if (a.status !== "open") return fail(409, `Account ${a.hospitalNo} is closed`);
    account = a;
  } else {
    const n = choice.account;
    const hospitalNo = n.hospitalNo.trim();
    if (!hospitalNo) return fail(400, "The account needs a hospital number");
    const sponsorOnly = Boolean(n.holderName?.trim());
    if (n.type === "corporate" && !sponsorOnly) return fail(400, "Enter the company that holds this account");
    const holderFullName = `${values.firstNames} ${values.surname}`.trim().toUpperCase();
    const displayName =
      n.displayName?.trim().toUpperCase() ||
      (sponsorOnly ? n.holderName!.trim().toUpperCase() : n.type === "family" ? `${holderFullName} FAMILY` : holderFullName) ||
      hospitalNo;
    const [a] = await tx
      .insert(accounts)
      .values({
        hospitalNo,
        displayName,
        type: n.type,
        holderPatientId: sponsorOnly ? null : patientId,
        holderName: sponsorOnly ? n.holderName!.trim() : null,
        holderPhone: n.holderPhone?.trim() || (sponsorOnly ? null : values.phone || null),
        folderServiceId: n.folderServiceId || null,
        scheme: accountSchemeFor(n.arrangement ?? "cash"),
        paymentArrangement: n.arrangement ?? "cash",
        allowBillingBalance: n.allowBillingBalance ?? true,
      })
      .returning({ id: accounts.id, hospitalNo: accounts.hospitalNo, displayName: accounts.displayName });
    account = a!;
    await logEvent({
      tx,
      category: "billing",
      action: "account.opened",
      summary: `${actor.name} opened ${n.type} account ${hospitalNo} (${displayName})`,
      ...actorFields(actor),
      targetType: "account",
      targetId: account.id,
      metadata: { hospitalNo, type: n.type, holderPatientId: sponsorOnly ? null : patientId, holderName: n.holderName ?? null, arrangement: n.arrangement ?? "cash" },
    });
  }

  await tx.insert(patients).values({ ...values, id: patientId, label, accountId: account.id, hospitalNumber: account.hospitalNo });
  if (choice.mode === "existing") {
    await logEvent({
      tx,
      category: "billing",
      action: "account.member_added",
      summary: `${actor.name} added ${values.firstNames} ${values.surname} to account ${account.hospitalNo} (${account.displayName})`,
      ...actorFields(actor),
      targetType: "patient",
      targetId: patientId,
      metadata: { accountId: account.id, hospitalNo: account.hospitalNo },
    });
  }
  return { ok: true, value: { patientId, accountId: account.id, hospitalNo: account.hospitalNo } };
}

/**
 * Super admin: moves a member to another account. Past charges stay on the
 * old account (entries belong to the account). A holder must hand the flag
 * to another member first.
 */
export async function moveMember(
  actor: LedgerActor,
  patientId: string,
  toHospitalNo: string,
  reason: string,
  client: Client = db,
): Promise<LedgerResult<{ accountId: string }>> {
  if (actor.role !== "super_admin") return fail(403, "Only a super admin moves a patient between accounts");
  const why = reason.trim();
  if (why.length < 3) return fail(400, "Give a reason for the move");
  const [p] = await client
    .select({ id: patients.id, name: sql<string>`${patients.firstNames} || ' ' || ${patients.surname}`, accountId: patients.accountId, from: accounts.hospitalNo, holder: accounts.holderPatientId })
    .from(patients)
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .where(eq(patients.id, patientId));
  if (!p) return fail(404, "Patient not found");
  if (p.holder === p.id) return fail(409, `${p.name} holds account ${p.from}. Transfer the holder flag to another member first.`);
  const [to] = await client.select({ id: accounts.id, status: accounts.status }).from(accounts).where(eq(accounts.hospitalNo, toHospitalNo.trim()));
  if (!to) return fail(404, `No account with hospital number ${toHospitalNo.trim()}`);
  if (to.id === p.accountId) return fail(400, "They are already on that account");
  if (to.status !== "open") return fail(409, "That account is closed");

  await client.transaction(async (tx) => {
    await tx.update(patients).set({ accountId: to.id, updatedAt: new Date() }).where(eq(patients.id, patientId));
    await logEvent({
      tx,
      category: "billing",
      action: "account.member_moved",
      summary: `${actor.name} moved ${p.name} from account ${p.from} to ${toHospitalNo.trim()}: ${why}`,
      ...actorFields(actor),
      targetType: "patient",
      targetId: patientId,
      metadata: { fromAccountId: p.accountId, toAccountId: to.id, reason: why },
    });
  });
  return { ok: true, value: { accountId: to.id } };
}

/** Super admin: makes another member the holder (the name the bill prints). */
export async function transferHolder(
  actor: LedgerActor,
  accountId: string,
  patientId: string,
  reason: string,
  client: Client = db,
): Promise<LedgerResult<{ ok: true }>> {
  if (actor.role !== "super_admin") return fail(403, "Only a super admin transfers the holder flag");
  const why = reason.trim();
  if (why.length < 3) return fail(400, "Give a reason");
  const [a] = await client.select({ hospitalNo: accounts.hospitalNo, holder: accounts.holderPatientId, holderName: accounts.holderName }).from(accounts).where(eq(accounts.id, accountId));
  if (!a) return fail(404, "Account not found");
  const [p] = await client
    .select({ name: sql<string>`${patients.firstNames} || ' ' || ${patients.surname}` })
    .from(patients)
    .where(and(eq(patients.id, patientId), eq(patients.accountId, accountId)));
  if (!p) return fail(400, "That person isn't a member of this account");
  if (a.holder === patientId) return fail(400, "They already hold this account");

  await client.transaction(async (tx) => {
    await tx.update(accounts).set({ holderPatientId: patientId, holderName: null }).where(eq(accounts.id, accountId));
    await logEvent({
      tx,
      category: "billing",
      action: "account.holder_transferred",
      summary: `${actor.name} made ${p.name} the holder of account ${a.hospitalNo}: ${why}`,
      ...actorFields(actor),
      targetType: "account",
      targetId: accountId,
      metadata: { fromPatientId: a.holder, fromHolderName: a.holderName, toPatientId: patientId, reason: why },
    });
  });
  return { ok: true, value: { ok: true } };
}

/**
 * Deleting a patient who holds an account is blocked while anyone else is on
 * it. A holder alone on an account with no ledger history goes with their
 * account. Returns the accounts to delete alongside, or the reason it's blocked.
 */
export async function holderDeletionCheck(tx: Tx, patientIds: string[]): Promise<{ blocked: string } | { accountIds: string[] }> {
  if (patientIds.length === 0) return { accountIds: [] };
  const held = await tx
    .select({ id: accounts.id, hospitalNo: accounts.hospitalNo, holder: accounts.holderPatientId })
    .from(accounts)
    .where(inArray(accounts.holderPatientId, patientIds));
  const accountIds: string[] = [];
  for (const a of held) {
    const [others] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(patients)
      .where(and(eq(patients.accountId, a.id), ne(patients.id, a.holder!)));
    if ((others?.n ?? 0) > 0 && !(await allMembersIn(tx, a.id, patientIds))) {
      return { blocked: `This patient holds account ${a.hospitalNo}, which has other members. Transfer the holder flag to another member first.` };
    }
    const [entries] = await tx.select({ n: sql<number>`count(*)::int` }).from(accountEntries).where(eq(accountEntries.accountId, a.id));
    if ((entries?.n ?? 0) > 0) {
      return { blocked: `Account ${a.hospitalNo} has ledger entries, which are never deleted. Transfer the holder flag instead of deleting.` };
    }
    accountIds.push(a.id);
  }
  return { accountIds };
}

async function allMembersIn(tx: Tx, accountId: string, patientIds: string[]): Promise<boolean> {
  const members = await tx.select({ id: patients.id }).from(patients).where(eq(patients.accountId, accountId));
  return members.every((m) => patientIds.includes(m.id));
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type AccountMember = {
  id: string;
  name: string;
  label: string | null;
  age: string;
  lastVisit: string;
  isHolder: boolean;
};

export type LedgerRow = {
  id: string;
  entryDate: string;
  patientId: string | null;
  memberLabel: string | null;
  kind: EntryKind;
  category: EntryCategory;
  description: string;
  amountKobo: number;
  /** Account balance after this row; voided rows don't move it. */
  runningKobo: number;
  receiptId: string | null;
  postedByName: string;
  postedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  postedBy: string;
};

export type AccountSummary = {
  id: string;
  hospitalNo: string;
  displayName: string;
  type: AccountType;
  status: "open" | "closed";
  holderPatientId: string | null;
  holderName: string;
  holderPhone: string | null;
  scheme: PatientScheme | null;
  arrangement: PaymentArrangement;
  allowBillingBalance: boolean;
  folderName: string | null;
  folderColour: string | null;
  balanceKobo: number;
};

/** Account header, members (holder first) and balance. */
export async function getAccountSummary(client: Client, accountId: string): Promise<{ account: AccountSummary; members: AccountMember[] } | null> {
  const [a] = await client
    .select({
      id: accounts.id,
      hospitalNo: accounts.hospitalNo,
      displayName: accounts.displayName,
      type: accounts.type,
      status: accounts.status,
      holderPatientId: accounts.holderPatientId,
      holderName: accounts.holderName,
      holderPhone: accounts.holderPhone,
      scheme: accounts.scheme,
      arrangement: accounts.paymentArrangement,
      allowBillingBalance: accounts.allowBillingBalance,
      folderName: services.name,
      folderColour: services.folderColour,
    })
    .from(accounts)
    .leftJoin(services, eq(accounts.folderServiceId, services.id))
    .where(eq(accounts.id, accountId));
  if (!a) return null;
  const memberRows = await client
    .select({
      id: patients.id,
      firstNames: patients.firstNames,
      surname: patients.surname,
      label: patients.label,
      age: patients.age,
      lastVisit: patients.lastVisit,
    })
    .from(patients)
    .where(eq(patients.accountId, accountId))
    .orderBy(asc(patients.surname), asc(patients.firstNames));
  const members = memberRows
    .map((m) => ({
      id: m.id,
      name: `${m.firstNames} ${m.surname}`.trim(),
      label: m.label,
      age: m.age ?? "",
      lastVisit: m.lastVisit ?? "",
      isHolder: m.id === a.holderPatientId,
    }))
    .sort((x, y) => Number(y.isHolder) - Number(x.isHolder));
  const holder = members.find((m) => m.isHolder);
  return {
    account: {
      ...a,
      holderName: holder?.name ?? a.holderName ?? "",
      balanceKobo: await accountBalanceKobo(client, accountId),
    },
    members,
  };
}

/**
 * The ledger, oldest first, with the ACCOUNT running balance on every row
 * (computed over all entries, so a member or date filter never changes what
 * the account owes). Filters only choose which rows are shown.
 */
export async function getLedger(
  client: Client,
  accountId: string,
  filter: { patientId?: string | null; from?: string | null; to?: string | null } = {},
): Promise<LedgerRow[]> {
  const rows = await client
    .select({
      id: accountEntries.id,
      entryDate: accountEntries.entryDate,
      patientId: accountEntries.patientId,
      memberLabel: sql<string | null>`coalesce(${patients.label}, ${patients.firstNames} || ' ' || ${patients.surname})`,
      kind: accountEntries.kind,
      category: accountEntries.category,
      description: accountEntries.description,
      amountKobo: accountEntries.amountKobo,
      receiptId: accountEntries.receiptId,
      postedBy: accountEntries.postedBy,
      postedByName: user.name,
      postedAt: accountEntries.postedAt,
      voidedAt: accountEntries.voidedAt,
      voidReason: accountEntries.voidReason,
    })
    .from(accountEntries)
    .leftJoin(patients, eq(accountEntries.patientId, patients.id))
    .innerJoin(user, eq(accountEntries.postedBy, user.id))
    .where(eq(accountEntries.accountId, accountId))
    .orderBy(asc(accountEntries.entryDate), asc(accountEntries.postedAt));
  let running = 0;
  const all = rows.map((r) => {
    if (!r.voidedAt) running += r.amountKobo;
    return {
      ...r,
      runningKobo: running,
      postedAt: r.postedAt.toISOString(),
      voidedAt: r.voidedAt ? r.voidedAt.toISOString() : null,
    };
  });
  return all.filter(
    (r) =>
      (!filter.patientId || r.patientId === filter.patientId) &&
      (!filter.from || r.entryDate >= filter.from) &&
      (!filter.to || r.entryDate <= filter.to),
  );
}

// ---------------------------------------------------------------------------
// Clinical forms: post a completed lab request / prescription (setting per form type, default off)
// ---------------------------------------------------------------------------

export async function isAutopostEnabled(client: Client, formType: "lab" | "prescription"): Promise<boolean> {
  const [row] = await client.select({ enabled: formAutopostSettings.enabled }).from(formAutopostSettings).where(eq(formAutopostSettings.formType, formType));
  return row?.enabled ?? false;
}

/**
 * Prices a completed form from the price list and posts it as charges to the
 * patient's account, inside the completion's transaction. Lab tests are
 * matched to price-list services by name; prescription drugs by the catalogue
 * drug chosen, × quantity. Anything without a price is left off and reported
 * in the activity log, never posted at ₦0. A form already posted is skipped.
 * Never blocks the completion: a refused post is logged instead.
 */
export async function autopostCompletedForm(
  tx: Tx,
  actor: LedgerActor,
  form: { recordId: string; type: "lab" | "prescription"; patientId: string; data: unknown },
): Promise<{ posted: number; unpriced: string[] }> {
  if (!(await isAutopostEnabled(tx, form.type))) return { posted: 0, unpriced: [] };
  const [already] = await tx
    .select({ id: accountEntries.id })
    .from(accountEntries)
    .where(and(eq(accountEntries.formRecordId, form.recordId), isNull(accountEntries.voidedAt)));
  if (already) return { posted: 0, unpriced: [] };
  const [p] = await tx.select({ accountId: patients.accountId }).from(patients).where(eq(patients.id, form.patientId));
  if (!p) return { posted: 0, unpriced: [] };

  const lines: EntryInput[] = [];
  const unpriced: string[] = [];
  if (form.type === "lab") {
    const ids = (form.data as { testsSelected?: string[] }).testsSelected ?? [];
    const labels = ids.map((id) => ALL_LAB_TESTS.find((t) => t.id === id)?.label ?? id);
    const priced = labels.length
      ? await tx
          .select({ name: services.name, priceKobo: services.priceKobo })
          .from(services)
          .where(and(eq(services.active, true), inArray(sql`lower(${services.name})`, labels.map((l) => l.toLowerCase()))))
      : [];
    const byName = new Map(priced.map((s) => [s.name.toLowerCase(), s.priceKobo]));
    for (const label of labels) {
      const price = byName.get(label.toLowerCase()) ?? 0;
      if (price > 0) lines.push({ kind: "charge", category: "lab", description: label, amountKobo: price });
      else unpriced.push(label);
    }
  } else {
    const items = (form.data as { items?: { inventoryItemId?: string; drugName?: string; quantity?: string }[] }).items ?? [];
    const ids = [...new Set(items.map((i) => i.inventoryItemId).filter((id): id is string => Boolean(id)))];
    const drugs = ids.length
      ? await tx.select({ id: inventoryItems.id, name: inventoryItems.name, unitPrice: inventoryItems.unitPrice }).from(inventoryItems).where(inArray(inventoryItems.id, ids))
      : [];
    const byId = new Map(drugs.map((d) => [d.id, d]));
    for (const item of items) {
      const drug = item.inventoryItemId ? byId.get(item.inventoryItemId) : undefined;
      const qty = Math.max(1, parseInt(item.quantity ?? "", 10) || 1);
      if (drug && drug.unitPrice > 0) {
        lines.push({ kind: "charge", category: "drugs", drugId: drug.id, description: qty > 1 ? `${drug.name} ×${qty}` : drug.name, amountKobo: drug.unitPrice * 100 * qty });
      } else if (item.drugName?.trim()) {
        unpriced.push(item.drugName.trim());
      }
    }
  }

  if (lines.length > 0) {
    const res = await postEntries(
      tx,
      actor,
      p.accountId,
      lines.map((l) => ({ ...l, patientId: form.patientId, formRecordId: form.recordId })),
      "form",
    );
    // Billing never blocks clinical work: a refusal (e.g. a closed account) is logged, and the form completes.
    if (!res.ok) {
      await logEvent({
        tx,
        category: "billing",
        action: "account.autopost_failed",
        summary: `${actor.name} completed a ${form.type === "lab" ? "lab request" : "prescription"}, but its charges could not be posted: ${res.error}`,
        ...actorFields(actor),
        targetType: "form_record",
        targetId: form.recordId,
        metadata: { patientId: form.patientId, accountId: p.accountId, error: res.error },
      });
      return { posted: 0, unpriced };
    }
  }
  if (unpriced.length > 0) {
    await logEvent({
      tx,
      category: "billing",
      action: "account.autopost_unpriced",
      summary: `${actor.name} completed a ${form.type === "lab" ? "lab request" : "prescription"}; ${unpriced.length} item(s) have no price and were not posted: ${unpriced.join(", ")}`,
      ...actorFields(actor),
      targetType: "form_record",
      targetId: form.recordId,
      metadata: { unpriced, patientId: form.patientId, accountId: p.accountId },
    });
  }
  return { posted: lines.length, unpriced };
}

// ---------------------------------------------------------------------------
// Step 31: what is unpaid, payments on an account, finding an account, its arrangement
// ---------------------------------------------------------------------------

export type UnpaidCharge = LedgerRow & { outstandingKobo: number };

/**
 * The charges behind a balance. Credits (deposits, payments, credit
 * adjustments) settle the oldest debits first; what is left of each debit is
 * outstanding. The outstanding amounts add up to the balance whenever it is
 * owing. `rows` are the whole ledger, oldest first (getLedger's order).
 */
export function unpaidCharges(rows: LedgerRow[]): UnpaidCharge[] {
  const live = rows.filter((r) => !r.voidedAt);
  let credit = -live.reduce((s, r) => s + Math.min(0, r.amountKobo), 0);
  const out: UnpaidCharge[] = [];
  for (const r of live) {
    if (r.amountKobo <= 0) continue;
    const settled = Math.min(credit, r.amountKobo);
    credit -= settled;
    if (r.amountKobo > settled) out.push({ ...r, outstandingKobo: r.amountKobo - settled });
  }
  return out;
}

/** The debits a deposit/payment settled, oldest first, on the same first-in-first-out rule. */
export function chargesSettledBy(
  rows: LedgerRow[],
  entryId: string,
): { description: string; entryDate: string; memberLabel: string | null; settledKobo: number }[] {
  const at = rows.findIndex((r) => r.id === entryId);
  if (at < 0) return [];
  const pay = rows[at]!;
  const earlier = rows.slice(0, at).filter((r) => !r.voidedAt);
  let skip = -earlier.reduce((s, r) => s + Math.min(0, r.amountKobo), 0);
  let left = -pay.amountKobo;
  const out = [];
  for (const r of earlier) {
    if (r.amountKobo <= 0 || left <= 0) continue;
    const skipped = Math.min(skip, r.amountKobo);
    skip -= skipped;
    const settled = Math.min(left, r.amountKobo - skipped);
    if (settled <= 0) continue;
    left -= settled;
    out.push({ description: r.description, entryDate: r.entryDate, memberLabel: r.memberLabel, settledKobo: settled });
  }
  return out;
}

export type AccountPayment = {
  entryId: string;
  receiptId: string;
  receiptNo: string;
  issuedAt: string;
  kind: "deposit" | "payment";
  patientId: string | null;
  memberLabel: string | null;
  /** Money received, as a positive amount. */
  amountKobo: number;
  paymentMode: PaymentMode;
  cashierName: string;
  /** The account's balance after this payment; null once voided (a void never moved it). */
  runningKobo: number | null;
  voided: boolean;
  voidReason: string | null;
};

/** Every receipt taken against an account, most recent first, voided ones included. */
export async function getAccountPayments(client: Client, accountId: string, opts: { patientId?: string } = {}): Promise<AccountPayment[]> {
  const rows = await client
    .select({
      entryId: accountEntries.id,
      receiptId: receipts.id,
      receiptNo: receipts.receiptNo,
      issuedAt: receipts.issuedAt,
      kind: accountEntries.kind,
      patientId: accountEntries.patientId,
      memberLabel: sql<string | null>`coalesce(${patients.label}, ${patients.firstNames} || ' ' || ${patients.surname})`,
      amountKobo: accountEntries.amountKobo,
      paymentMode: receipts.paymentMode,
      cashierName: sql<string>`coalesce(${cashierShifts.cashierName}, ${user.name})`,
      status: receipts.status,
      voidReason: receipts.voidReason,
    })
    .from(accountEntries)
    .innerJoin(receipts, eq(accountEntries.receiptId, receipts.id))
    .innerJoin(cashierShifts, eq(receipts.shiftId, cashierShifts.id))
    .innerJoin(user, eq(receipts.issuedBy, user.id))
    .leftJoin(patients, eq(accountEntries.patientId, patients.id))
    .where(
      and(
        eq(accountEntries.accountId, accountId),
        isNotNull(accountEntries.receiptId),
        opts.patientId ? eq(accountEntries.patientId, opts.patientId) : undefined,
      ),
    )
    .orderBy(desc(receipts.issuedAt));
  if (rows.length === 0) return [];
  const running = new Map((await getLedger(client, accountId)).map((r) => [r.id, r.voidedAt ? null : r.runningKobo]));
  return rows.map((r) => ({
    entryId: r.entryId,
    receiptId: r.receiptId,
    receiptNo: formatReceiptNo(r.receiptNo),
    issuedAt: r.issuedAt.toISOString(),
    kind: r.kind === "deposit" ? "deposit" : "payment",
    patientId: r.patientId,
    memberLabel: r.memberLabel,
    amountKobo: -r.amountKobo,
    paymentMode: r.paymentMode,
    cashierName: r.cashierName,
    runningKobo: running.get(r.entryId) ?? null,
    voided: r.status === "voided",
    voidReason: r.voidReason,
  }));
}

export type AccountSearchResult = {
  id: string;
  hospitalNo: string;
  displayName: string;
  arrangement: PaymentArrangement;
  status: "open" | "closed";
  members: { id: string; name: string; isHolder: boolean }[];
  balanceKobo: number;
};

/**
 * The billing desk's lookup: a name or a hospital number. A dependant's name
 * finds the account they are on, so the cashier never needs the sponsor's name.
 */
export async function searchAccounts(client: Client, query: string): Promise<AccountSearchResult[]> {
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (words.length === 0) return [];
  const [byMember, byAccount] = await Promise.all([
    client
      .selectDistinct({ id: patients.accountId })
      .from(patients)
      .where(and(...words.map((w) => or(ilike(patients.surname, `%${w}%`), ilike(patients.firstNames, `%${w}%`), ilike(patients.hospitalNumber, `%${w}%`)))))
      .limit(20),
    client
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(...words.map((w) => or(ilike(accounts.displayName, `%${w}%`), ilike(accounts.hospitalNo, `%${w}%`), ilike(accounts.holderName, `%${w}%`)))))
      .limit(20),
  ]);
  const ids = [...new Set([...byMember, ...byAccount].map((r) => r.id))].slice(0, 12);
  if (ids.length === 0) return [];
  const [rows, memberRows, balances] = await Promise.all([
    client
      .select({
        id: accounts.id,
        hospitalNo: accounts.hospitalNo,
        displayName: accounts.displayName,
        arrangement: accounts.paymentArrangement,
        status: accounts.status,
        holderPatientId: accounts.holderPatientId,
      })
      .from(accounts)
      .where(inArray(accounts.id, ids)),
    client
      .select({ id: patients.id, accountId: patients.accountId, firstNames: patients.firstNames, surname: patients.surname })
      .from(patients)
      .where(inArray(patients.accountId, ids))
      .orderBy(asc(patients.surname), asc(patients.firstNames)),
    accountBalancesKobo(client, ids),
  ]);
  return rows
    .map((a) => ({
      id: a.id,
      hospitalNo: a.hospitalNo,
      displayName: a.displayName,
      arrangement: a.arrangement,
      status: a.status,
      members: memberRows
        .filter((m) => m.accountId === a.id)
        .map((m) => ({ id: m.id, name: `${m.firstNames} ${m.surname}`.trim(), isHolder: m.id === a.holderPatientId }))
        .sort((x, y) => Number(y.isHolder) - Number(x.isHolder)),
      balanceKobo: balances.get(a.id) ?? 0,
    }))
    .sort((x, y) => y.balanceKobo - x.balanceKobo || x.displayName.localeCompare(y.displayName));
}

export type BillingSettings = { billingRequiresApproval: boolean; itemisePaymentReceipt: boolean };

export async function getBillingSettings(client: Client): Promise<BillingSettings> {
  const [row] = await client
    .select({ billingRequiresApproval: billingSettings.billingRequiresApproval, itemisePaymentReceipt: billingSettings.itemisePaymentReceipt })
    .from(billingSettings)
    .where(eq(billingSettings.id, "default"));
  return row ?? { billingRequiresApproval: false, itemisePaymentReceipt: false };
}

/** With "Billing requires approval" on, only a super admin puts an account or a patient on Billing. */
export async function billingApprovalError(client: Client, actor: { role: string }, arrangement: PaymentArrangement | null | undefined): Promise<string | null> {
  if (arrangement !== "billing" || actor.role === "super_admin") return null;
  return (await getBillingSettings(client)).billingRequiresApproval ? "Only a super admin can put a patient on Billing (Billing requires approval is on)" : null;
}

/**
 * Admin action: an account's arrangement changes, with a logged reason.
 * Leaving Billing with a balance outstanding is allowed (the balance stays on
 * the ledger either way); the warning goes in the log and back to the caller.
 */
export async function changeAccountArrangement(
  client: Client,
  actor: LedgerActor,
  accountId: string,
  input: { arrangement: PaymentArrangement; allowBillingBalance: boolean; reason: string },
): Promise<LedgerResult<{ warning: string | null }>> {
  if (!allows(actor.role, "billing.arrangement")) return fail(403, "Reception, the cashier or a super admin changes an account's payment arrangement");
  const why = input.reason.trim();
  if (why.length < 3) return fail(400, "Give a reason for the change");
  const blocked = await billingApprovalError(client, actor, input.arrangement);
  if (blocked) return fail(403, blocked);
  const [a] = await client
    .select({ hospitalNo: accounts.hospitalNo, displayName: accounts.displayName, arrangement: accounts.paymentArrangement, allow: accounts.allowBillingBalance })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!a) return fail(404, "Account not found");
  if (a.arrangement === input.arrangement && a.allow === input.allowBillingBalance) return fail(400, "Nothing changed");
  const balance = await accountBalanceKobo(client, accountId);
  const warning =
    a.arrangement === "billing" && input.arrangement !== "billing" && balance > 0
      ? `${formatKobo(balance)} is still outstanding from Billing. It stays on the account until it is paid.`
      : null;

  await inTx(client, async (tx) => {
    await tx
      .update(accounts)
      .set({ paymentArrangement: input.arrangement, scheme: accountSchemeFor(input.arrangement), allowBillingBalance: input.allowBillingBalance })
      .where(eq(accounts.id, accountId));
    await logEvent({
      tx,
      category: "billing",
      action: "account.arrangement_changed",
      summary: `${actor.name} changed account ${a.hospitalNo} (${a.displayName}) from ${ARRANGEMENT_LABELS[a.arrangement]} to ${ARRANGEMENT_LABELS[input.arrangement]}: ${why}${warning ? ` (${warning})` : ""}`,
      ...actorFields(actor),
      targetType: "account",
      targetId: accountId,
      metadata: { from: a.arrangement, to: input.arrangement, allowBillingBalance: input.allowBillingBalance, reason: why, balanceKobo: balance, warning },
    });
  });
  return { ok: true, value: { warning } };
}
