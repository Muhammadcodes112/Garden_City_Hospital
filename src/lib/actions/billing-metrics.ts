"use server";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountEntries, accounts } from "@/db/schema";
import { requireSuperAdmin } from "@/lib/authz";
import { lagosToday } from "@/lib/accounts";
import { PAYMENT_ARRANGEMENTS, type PaymentArrangement } from "@/lib/payment-arrangement";

/**
 * Billing section of the Metrics page (Step 31, super admin): what accounts
 * owe, by arrangement; how long it has been owed; and what the hospital owes
 * back to accounts in credit. Balances come from the ledger, never stored.
 */

export type ArrangementTotal = { arrangement: PaymentArrangement; accounts: number; outstandingKobo: number };
export type AgedAccount = {
  id: string;
  hospitalNo: string;
  displayName: string;
  arrangement: PaymentArrangement;
  balanceKobo: number;
  /** The oldest charge not yet covered by payments (first in, first out). */
  oldestUnpaid: string;
  days: number;
};
export type CreditAccount = { id: string; hospitalNo: string; displayName: string; arrangement: PaymentArrangement; creditKobo: number };

export type BillingMetrics = {
  totalOutstandingKobo: number;
  byArrangement: ArrangementTotal[];
  /** Owing for 30 days or more, oldest first. */
  aged: AgedAccount[];
  inCredit: CreditAccount[];
};

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export async function getBillingMetrics(): Promise<BillingMetrics> {
  await requireSuperAdmin();
  const balances = await db
    .select({
      id: accounts.id,
      hospitalNo: accounts.hospitalNo,
      displayName: accounts.displayName,
      arrangement: accounts.paymentArrangement,
      balanceKobo: sql<number>`coalesce(sum(${accountEntries.amountKobo}) filter (where ${accountEntries.voidedAt} is null), 0)::bigint`,
    })
    .from(accounts)
    .innerJoin(accountEntries, eq(accountEntries.accountId, accounts.id))
    .groupBy(accounts.id);
  const rows = balances.map((b) => ({ ...b, balanceKobo: Number(b.balanceKobo) }));
  const owing = rows.filter((r) => r.balanceKobo > 0);

  const byArrangement = PAYMENT_ARRANGEMENTS.map((arrangement) => {
    const of = owing.filter((r) => r.arrangement === arrangement);
    return { arrangement, accounts: of.length, outstandingKobo: of.reduce((s, r) => s + r.balanceKobo, 0) };
  });

  // Age each owing account by its oldest unpaid charge: credits settle the oldest debits first.
  const entries = owing.length
    ? await db
        .select({ accountId: accountEntries.accountId, entryDate: accountEntries.entryDate, amountKobo: accountEntries.amountKobo })
        .from(accountEntries)
        .where(and(inArray(accountEntries.accountId, owing.map((r) => r.id)), isNull(accountEntries.voidedAt)))
        .orderBy(asc(accountEntries.entryDate), asc(accountEntries.postedAt))
    : [];
  const today = lagosToday();
  const aged: AgedAccount[] = [];
  for (const r of owing) {
    const mine = entries.filter((e) => e.accountId === r.id);
    let credit = -mine.reduce((s, e) => s + Math.min(0, e.amountKobo), 0);
    const oldest = mine.find((e) => {
      if (e.amountKobo <= 0) return false;
      const settled = Math.min(credit, e.amountKobo);
      credit -= settled;
      return e.amountKobo > settled;
    });
    if (!oldest) continue;
    const days = daysBetween(oldest.entryDate, today);
    if (days >= 30) aged.push({ ...r, oldestUnpaid: oldest.entryDate, days });
  }
  aged.sort((a, b) => b.days - a.days || b.balanceKobo - a.balanceKobo);

  return {
    totalOutstandingKobo: owing.reduce((s, r) => s + r.balanceKobo, 0),
    byArrangement,
    aged,
    inCredit: rows
      .filter((r) => r.balanceKobo < 0)
      .map((r) => ({ id: r.id, hospitalNo: r.hospitalNo, displayName: r.displayName, arrangement: r.arrangement, creditKobo: -r.balanceKobo }))
      .sort((a, b) => b.creditKobo - a.creditKobo),
  };
}
