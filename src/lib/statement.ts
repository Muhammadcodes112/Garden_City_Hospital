/**
 * The Statement of Account (Step 30), built from ledger entries. Pure and
 * client-safe, so the paper figures can be asserted exactly in a test.
 *
 * Layout, as on the hospital's paper statement:
 *   BALS BF            (opening balance: total only)
 *   one row per entry date and member: charges under their category column,
 *     deposits/payments under DEPOSIT, TOTAL = the row's charges
 *   SUB TOTAL          column sums; TOTAL = opening + all charges
 *   LESS DEPOSIT       (deposits), in the TOTAL column
 *   AMOUNT TO PAY      SUB TOTAL − deposits = the account balance at the end date
 */
import type { EntryCategory, EntryKind } from "@/lib/account-labels";

export type StatementColumn = { category: EntryCategory; label: string };

export type StatementEntry = {
  entryDate: string; // YYYY-MM-DD
  kind: EntryKind;
  category: EntryCategory;
  amountKobo: number;
  /** Null = posted to the account, not a member: shown under the sponsor's label. */
  patientId: string | null;
};

export type StatementMember = { id: string; label: string; isHolder: boolean };

export type StatementRow = {
  date: string;
  name: string;
  /** By column key (a category, or "other" for the automatic OTHER column). */
  amounts: Record<string, number>;
  depositKobo: number;
  /** Null when the row has no charges (a deposit-only row prints its TOTAL blank). */
  totalKobo: number | null;
};

export type Statement = {
  columns: { key: string; label: string }[];
  opening: { date: string; totalKobo: number } | null;
  rows: StatementRow[];
  subTotal: { amounts: Record<string, number>; totalKobo: number };
  lessDepositKobo: number;
  amountToPayKobo: number;
};

const OTHER_KEY = "__other";

export function buildStatement(input: {
  entries: StatementEntry[];
  columns: StatementColumn[];
  members: StatementMember[];
  /** The sponsor's label when the sponsor isn't a patient (a company). */
  holderName: string;
  from: string;
  to: string;
}): Statement {
  const { entries, from, to } = input;
  const labelOf = new Map(input.members.map((m) => [m.id, m.label]));
  const holderLabel = input.members.find((m) => m.isHolder)?.label ?? input.holderName;
  const columnKeys = new Set(input.columns.map((c) => c.category as string));

  // Opening: everything before the range, plus an opening balance (balance_bf) dated inside it.
  let openingKobo = 0;
  let openingDate = from;
  let hasOpening = false;
  const inRange: StatementEntry[] = [];
  for (const e of entries) {
    if (e.entryDate > to) continue;
    if (e.entryDate < from) {
      openingKobo += e.amountKobo;
      hasOpening = true;
    } else if (e.kind === "balance_bf") {
      openingKobo += e.amountKobo;
      openingDate = e.entryDate;
      hasOpening = true;
    } else {
      inRange.push(e);
    }
  }

  const needsOther = inRange.some((e) => (e.kind === "charge" || e.kind === "adjustment") && !columnKeys.has(e.category));
  const columns = [
    ...input.columns.map((c) => ({ key: c.category as string, label: c.label })),
    ...(needsOther ? [{ key: OTHER_KEY, label: "OTHER" }] : []),
  ];

  // One row per entry date and member; the sponsor's own rows and each dependant's stay apart.
  const rowsByKey = new Map<string, StatementRow & { holderFirst: number }>();
  for (const e of [...inRange].sort((a, b) => a.entryDate.localeCompare(b.entryDate))) {
    const name = (e.patientId && labelOf.get(e.patientId)) || holderLabel;
    const key = `${e.entryDate}|${name}`;
    let row = rowsByKey.get(key);
    if (!row) {
      const isHolderRow = name === holderLabel;
      row = { date: e.entryDate, name, amounts: {}, depositKobo: 0, totalKobo: null, holderFirst: isHolderRow ? 0 : 1 };
      rowsByKey.set(key, row);
    }
    if (e.kind === "deposit" || e.kind === "payment") {
      row.depositKobo += -e.amountKobo;
    } else {
      const col = columnKeys.has(e.category) ? e.category : OTHER_KEY;
      row.amounts[col] = (row.amounts[col] ?? 0) + e.amountKobo;
      row.totalKobo = (row.totalKobo ?? 0) + e.amountKobo;
    }
  }
  const rows = [...rowsByKey.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.holderFirst - b.holderFirst || a.name.localeCompare(b.name))
    .map((r): StatementRow => ({ date: r.date, name: r.name, amounts: r.amounts, depositKobo: r.depositKobo, totalKobo: r.totalKobo }));

  const subAmounts: Record<string, number> = {};
  let charges = 0;
  let deposits = 0;
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.amounts)) subAmounts[k] = (subAmounts[k] ?? 0) + v;
    charges += r.totalKobo ?? 0;
    deposits += r.depositKobo;
  }
  const subTotalKobo = openingKobo + charges;

  return {
    columns,
    opening: hasOpening && openingKobo !== 0 ? { date: openingDate, totalKobo: openingKobo } : null,
    rows,
    subTotal: { amounts: subAmounts, totalKobo: subTotalKobo },
    lessDepositKobo: deposits,
    amountToPayKobo: subTotalKobo - deposits,
  };
}

/** "2026-10-31" -> "31/10/26", as the paper statement prints dates. */
export function statementDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}/${m}/${y!.slice(2)}`;
}
