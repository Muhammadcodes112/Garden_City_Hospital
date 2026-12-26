import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { db } from "@/db";
import { allows, requireCan } from "@/lib/authz";
import { billingQuery, billingSummary, listBillingAccounts, parseBillingFilter, type BillingFilter } from "@/lib/billing-list";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { ARRANGEMENT_LABELS } from "@/lib/payment-arrangement";
import { cn } from "@/lib/utils";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { BillingSearch } from "@/components/billing/billing-search";

export const metadata: Metadata = { title: "Billing | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const COVERS = ["billing", "nhis", "kachma", "corporate", "cash"] as const;
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:text-muted-foreground";
const PANEL = "rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card";
/** docs/UI.md rule 8: a zero is grey and lighter, so it reads as absence. */
const ZERO = "font-normal text-[#767E7A] dark:text-muted-foreground";

type ChipGroup<K extends keyof BillingFilter> = { key: K; label: string; options: [BillingFilter[K], string][] };

const GROUPS = [
  { key: "cover", label: "Cover", options: [["all", "All"], ...COVERS.map((c) => [c, ARRANGEMENT_LABELS[c]] as [BillingFilter["cover"], string])] },
  { key: "status", label: "Status", options: [["all", "All"], ["owing", "Owing"], ["settled", "Settled"], ["credit", "In credit"]] },
  { key: "age", label: "Oldest debt", options: [["any", "Any"], ["30", "30+ days"], ["60", "60+ days"], ["90", "90+ days"]] },
  { key: "activity", label: "Activity", options: [["any", "Any"], ["month", "This month"], ["3months", "Last 3 months"], ["dormant", "Dormant 6 months+"]] },
] as const satisfies readonly ChipGroup<keyof BillingFilter>[];

/**
 * Billing (Step 38): one page for every account the hospital carries a
 * balance on, whoever settles it. The cashier and a super admin use it;
 * reception reads it. Rows open the account ledger. Laid out to docs/UI.md.
 */
export default async function BillingPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { role } = await requireCan("billing.accounts");
  const filter = parseBillingFilter(await props.searchParams);
  const [list, summary] = await Promise.all([
    listBillingAccounts(db, filter),
    allows(role, "billing.summary") ? billingSummary(db) : null,
  ]);

  const figures = summary
    ? ([
        ["Total owed", summary.totalOwedKobo, "Every account that owes, added up. Matches the Money page's receivables."],
        ["Owed by patients", summary.patientsOwedKobo, "Billing and Cash accounts: chased by phone."],
        ["Owed by schemes", summary.schemesOwedKobo, "NHIS, KACHMA and Corporate accounts: chased by a claim."],
        ["Accounts in credit", summary.creditKobo, "Money the hospital holds for these accounts."],
      ] as const)
    : null;
  const nothingOwed = summary && summary.totalOwedKobo === 0 && summary.creditKobo === 0;

  return (
    <div className="mx-auto max-w-7xl space-y-4 text-[#141917] dark:text-foreground">
      {/* Rule 1: one row, title left, the control right. Rule 2: one line under the title. */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Billing</h1>
          <p className="truncate text-sm text-[#4A524E] dark:text-muted-foreground">Every account with a balance, whoever settles it.</p>
        </div>
        <a
          href={`/api/billing/export${billingQuery(filter)}`}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] border border-[#E3E6E4] bg-white px-3 text-sm font-medium hover:bg-[#F7F8F7] dark:border-border dark:bg-card dark:hover:bg-muted"
        >
          <Download className="h-4 w-4" aria-hidden /> Export to Excel
        </a>
      </div>

      {summary && figures ? (
        nothingOwed ? (
          // Rule 7: never a grid of zeros; one line instead.
          <p className={cn(PANEL, "px-4 py-3 text-sm text-[#4A524E] dark:text-muted-foreground")}>No account owes the hospital, and none is in credit.</p>
        ) : (
          <section className={cn(PANEL, "grid grid-cols-2 lg:grid-cols-4")} aria-label="Summary">
            {figures.map(([title, kobo, help], i) => (
              <div
                key={title}
                className={cn(
                  "min-w-0 px-4 py-3 [&:nth-child(n+3)]:border-t lg:[&:nth-child(n+3)]:border-t-0",
                  i % 2 === 1 && "border-l",
                  i === 2 && "lg:border-l",
                  "border-[#EEF0EF] dark:border-border",
                )}
              >
                <p className={cn(LABEL, "cursor-help")} title={help}>{title}</p>
                <p className={cn("truncate text-[24px] leading-tight tabular-nums", kobo === 0 ? ZERO : "font-semibold")}>{formatMoney(kobo)}</p>
                {title === "Accounts in credit" && summary.creditAccounts > 0 ? (
                  <p className="text-[11px] text-[#767E7A] dark:text-muted-foreground">
                    {summary.creditAccounts} account{summary.creditAccounts === 1 ? "" : "s"}
                  </p>
                ) : null}
              </div>
            ))}
          </section>
        )
      ) : null}

      <div className={cn(PANEL, "min-w-0 space-y-2.5 p-[14px]")}>
        <BillingSearch initial={filter.q} />
        <div className="flex flex-col gap-1.5">
          {GROUPS.map((g) => (
            // Rule 13: chips scroll sideways rather than wrap.
            <div key={g.key} className="scrollbar-none flex items-center gap-1.5 overflow-x-auto">
              <span className={cn(LABEL, "w-24 shrink-0")}>{g.label}</span>
              {g.options.map(([value, text]) => {
                const on = filter[g.key] === value;
                return (
                  <Link
                    key={value}
                    href={`/billing${billingQuery(filter, { [g.key]: value } as Partial<BillingFilter>)}`}
                    scroll={false}
                    aria-current={on ? "true" : undefined}
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold",
                      on
                        ? "border-[#086639] bg-[#086639] text-white"
                        : "border-[#E3E6E4] bg-white text-[#4A524E] hover:bg-[#F7F8F7] hover:text-[#141917] dark:border-border dark:bg-card dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground",
                    )}
                  >
                    {text}
                  </Link>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* The line management screenshots: always the rows below, nothing else. */}
      <p className="text-sm font-semibold tabular-nums" data-testid="billing-count">
        {list.count} account{list.count === 1 ? "" : "s"} · {formatMoney(list.owedKobo)} owed
        {list.creditKobo > 0 ? <span className="font-normal text-[#4A524E] dark:text-muted-foreground"> · {formatMoney(list.creditKobo)} in credit</span> : null}
      </p>

      <div className={cn(PANEL, "overflow-hidden")}>
        {list.rows.length === 0 ? (
          <p className="px-4 py-3 text-sm text-[#4A524E] dark:text-muted-foreground">No account matches these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            {/* Rule 4: a table, 44px rows, 13px text, 9px cell padding. */}
            <table className="w-full min-w-[820px] text-left text-[13px]">
              <thead className="border-b border-[#E3E6E4] bg-[#F7F8F7] dark:border-border dark:bg-muted/50">
                <tr className={LABEL}>
                  <th className="px-[9px] py-2 pl-4">Hospital no</th>
                  <th className="px-[9px] py-2">Account name</th>
                  <th className="px-[9px] py-2">Cover</th>
                  <th className="px-[9px] py-2 text-right">Members</th>
                  <th className="px-[9px] py-2">Last activity</th>
                  <th className="px-[9px] py-2 pr-4 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {list.rows.map((r) => {
                  const href = `/accounts/${r.id}`;
                  const cell = "block py-[9px] leading-[26px]";
                  return (
                    <tr key={r.id} className="h-11 hover:bg-[#F7F8F7] dark:hover:bg-muted/50" data-account={r.hospitalNo}>
                      <td className="whitespace-nowrap px-[9px] pl-4 font-mono text-xs">
                        <Link href={href} className={cn(cell, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>{r.hospitalNo}</Link>
                      </td>
                      <td className="max-w-[340px] px-[9px]">
                        <Link href={href} tabIndex={-1} className={cn(cell, "truncate font-semibold")}>
                          {r.displayName}
                          {r.holderName && r.holderName !== r.displayName ? <span className="font-normal text-[#4A524E] dark:text-muted-foreground"> · {r.holderName}</span> : null}
                        </Link>
                      </td>
                      <td className="px-[9px]">
                        <Link href={href} tabIndex={-1} className={cn(cell, "flex items-center")}><SchemeChip arrangement={r.cover} /></Link>
                      </td>
                      <td className="px-[9px] text-right tabular-nums">
                        <Link href={href} tabIndex={-1} className={cell}>{r.members}</Link>
                      </td>
                      <td className="whitespace-nowrap px-[9px] text-[#4A524E] dark:text-muted-foreground">
                        <Link href={href} tabIndex={-1} className={cell}>{formatDate(r.lastActivity)}</Link>
                      </td>
                      <td
                        className={cn(
                          "whitespace-nowrap px-[9px] pr-4 text-right tabular-nums",
                          r.balanceKobo > 0 ? "font-semibold text-[#B12121] dark:text-rose-400" : r.balanceKobo < 0 ? "font-medium text-[#086639] dark:text-emerald-400" : ZERO,
                        )}
                      >
                        <Link href={href} tabIndex={-1} className={cell}>{formatMoney(r.balanceKobo)}</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
