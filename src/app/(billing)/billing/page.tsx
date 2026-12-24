import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { db } from "@/db";
import { allows, requireCan } from "@/lib/authz";
import { billingQuery, billingSummary, listBillingAccounts, parseBillingFilter, type BillingFilter } from "@/lib/billing-list";
import { formatKobo } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { ARRANGEMENT_LABELS } from "@/lib/payment-arrangement";
import { cn } from "@/lib/utils";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { BillingSearch } from "@/components/billing/billing-search";

export const metadata: Metadata = { title: "Billing | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const COVERS = ["billing", "nhis", "kachma", "corporate", "cash"] as const;
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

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
 * reception reads it. Rows open the account ledger.
 */
export default async function BillingPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { role } = await requireCan("billing.accounts");
  const filter = parseBillingFilter(await props.searchParams);
  const [list, summary] = await Promise.all([
    listBillingAccounts(db, filter),
    allows(role, "billing.summary") ? billingSummary(db) : null,
  ]);

  return (
    <div className="mx-auto max-w-7xl space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-foreground">Billing</h1>
          <p className="text-sm text-muted-foreground">Every account with a balance, whoever settles it.</p>
        </div>
        <a
          href={`/api/billing/export${billingQuery(filter)}`}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-muted"
        >
          <Download className="h-4 w-4" aria-hidden /> Export to Excel
        </a>
      </div>

      {summary ? (
        <section className="grid grid-cols-2 rounded-[10px] border border-[#E3E6E4] bg-card lg:grid-cols-4 dark:border-border" aria-label="Summary">
          {(
            [
              ["Total owed", summary.totalOwedKobo, null],
              ["Owed by patients", summary.patientsOwedKobo, "Billing + Cash: chased by phone"],
              ["Owed by schemes", summary.schemesOwedKobo, "NHIS + KACHMA + Corporate: chased by a claim"],
              ["Accounts in credit", summary.creditKobo, `${summary.creditAccounts} account${summary.creditAccounts === 1 ? "" : "s"}: the hospital owes them`],
            ] as const
          ).map(([title, kobo, note], i) => (
            <div
              key={title}
              className={cn(
                "min-w-0 px-4 py-3 [&:nth-child(n+3)]:border-t lg:[&:nth-child(n+3)]:border-t-0",
                i % 2 === 1 && "border-l",
                i === 2 && "lg:border-l",
                "border-[#EEF0EF] dark:border-border",
              )}
            >
              <p className={LABEL}>{title}</p>
              <p className={cn("truncate font-mono text-[24px] leading-tight tabular-nums", kobo === 0 ? "text-muted-foreground/70" : "font-semibold text-foreground")}>
                {formatKobo(kobo)}
              </p>
              {note ? <p className="truncate text-[11px] text-muted-foreground">{note}</p> : null}
            </div>
          ))}
        </section>
      ) : null}

      <div className="space-y-2 rounded-[10px] border border-border bg-card p-3">
        <BillingSearch initial={filter.q} />
        <div className="flex flex-col gap-1.5">
          {GROUPS.map((g) => (
            <div key={g.key} className="flex flex-wrap items-center gap-1.5">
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
                      "rounded-full border px-2.5 py-0.5 text-xs font-semibold",
                      on ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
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
      <p className="text-sm font-semibold text-foreground" data-testid="billing-count">
        {list.count} account{list.count === 1 ? "" : "s"} · {formatKobo(list.owedKobo)} owed
        {list.creditKobo > 0 ? <span className="font-normal text-muted-foreground"> · {formatKobo(list.creditKobo)} in credit</span> : null}
      </p>

      <div className="overflow-hidden rounded-[10px] border border-border bg-card">
        {list.rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No account matches.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="border-b border-border bg-muted/50">
                <tr className={LABEL}>
                  <th className="px-3 py-2">Hospital no</th>
                  <th className="px-3 py-2">Account name</th>
                  <th className="px-3 py-2">Cover</th>
                  <th className="px-3 py-2 text-right">Members</th>
                  <th className="px-3 py-2">Last activity</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.rows.map((r) => {
                  const href = `/accounts/${r.id}`;
                  return (
                    <tr key={r.id} className="h-11 hover:bg-muted/50" data-account={r.hospitalNo}>
                      <td className="whitespace-nowrap px-3 font-mono text-xs">
                        <Link href={href} className="block py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{r.hospitalNo}</Link>
                      </td>
                      <td className="max-w-[320px] truncate px-3">
                        <Link href={href} tabIndex={-1} className="block truncate py-3 font-semibold text-foreground">
                          {r.displayName}
                          {r.holderName && r.holderName !== r.displayName ? <span className="font-normal text-muted-foreground"> · {r.holderName}</span> : null}
                        </Link>
                      </td>
                      <td className="px-3">
                        <Link href={href} tabIndex={-1} className="flex py-3"><SchemeChip arrangement={r.cover} /></Link>
                      </td>
                      <td className="px-3 text-right tabular-nums">
                        <Link href={href} tabIndex={-1} className="block py-3">{r.members}</Link>
                      </td>
                      <td className="whitespace-nowrap px-3 text-muted-foreground">
                        <Link href={href} tabIndex={-1} className="block py-3">{formatDate(r.lastActivity)}</Link>
                      </td>
                      <td
                        className={cn(
                          "whitespace-nowrap px-3 text-right font-mono tabular-nums",
                          r.balanceKobo > 0 ? "font-semibold text-rose-700 dark:text-rose-400" : r.balanceKobo < 0 ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground",
                        )}
                      >
                        <Link href={href} tabIndex={-1} className="block py-3">
                          {r.balanceKobo < 0 ? `${formatKobo(-r.balanceKobo)} CR` : formatKobo(r.balanceKobo)}
                        </Link>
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
