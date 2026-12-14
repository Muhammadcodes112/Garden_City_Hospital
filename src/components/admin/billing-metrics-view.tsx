import Link from "next/link";
import { getBillingMetrics, type AgedAccount } from "@/lib/actions/billing-metrics";
import { formatKobo } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { ARRANGEMENT_LABELS } from "@/lib/payment-arrangement";

const th = "py-2 pr-3 text-[10px] font-bold uppercase tracking-wider text-muted-foreground";
const num = "py-1.5 pr-3 text-right font-mono";

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-bold text-foreground">{title}</h2>
      {subtitle ? <p className="mb-3 text-xs text-muted-foreground">{subtitle}</p> : <div className="mb-3" />}
      {children}
    </section>
  );
}

const BUCKETS = [
  { label: "Over 90 days", test: (d: number) => d >= 90 },
  { label: "Over 60 days", test: (d: number) => d >= 60 && d < 90 },
  { label: "Over 30 days", test: (d: number) => d >= 30 && d < 60 },
] as const;

function AccountName({ a }: { a: { id: string; hospitalNo: string; displayName: string } }) {
  return (
    <Link href={`/accounts/${a.id}`} className="font-semibold text-foreground underline-offset-2 hover:underline">
      <span className="font-mono text-xs text-muted-foreground">{a.hospitalNo}</span> {a.displayName}
    </Link>
  );
}

/** Step 31: what accounts owe the hospital, how old it is, and what the hospital owes back. */
export async function BillingMetricsView() {
  const m = await getBillingMetrics();
  const shown = m.byArrangement.filter((r) => r.arrangement !== "cash" || r.outstandingKobo > 0);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h2 className="text-lg font-bold text-foreground">Billing · accounts</h2>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Outstanding, by arrangement" subtitle={`Every account that owes, from its ledger. Total ${formatKobo(m.totalOutstandingKobo)}.`}>
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className={th}>Arrangement</th>
                <th className={`${th} text-right`}>Accounts</th>
                <th className={`${th} text-right`}>Outstanding</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((r) => (
                <tr key={r.arrangement}>
                  <td className="py-1.5 pr-3">{ARRANGEMENT_LABELS[r.arrangement]}</td>
                  <td className={num}>{r.accounts}</td>
                  <td className={`${num} font-semibold`}>{formatKobo(r.outstandingKobo)}</td>
                </tr>
              ))}
              <tr className="font-bold">
                <td className="py-1.5 pr-3">Total</td>
                <td className={num}>{shown.reduce((s, r) => s + r.accounts, 0)}</td>
                <td className={num}>{formatKobo(m.totalOutstandingKobo)}</td>
              </tr>
            </tbody>
          </table>
        </Section>

        <Section title="Accounts in credit" subtitle="Money the hospital owes back: paid in beyond what was charged.">
          {m.inCredit.length === 0 ? (
            <p className="text-sm text-muted-foreground">No account is in credit.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-border">
                {m.inCredit.map((a) => (
                  <tr key={a.id}>
                    <td className="py-1.5 pr-3">
                      <AccountName a={a} />
                    </td>
                    <td className="py-1.5 pr-3 text-xs text-muted-foreground">{ARRANGEMENT_LABELS[a.arrangement]}</td>
                    <td className={`${num} font-semibold text-emerald-700 dark:text-emerald-400`}>{formatKobo(a.creditKobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      </div>

      <Section title="Ageing: owed for 30 days or more, oldest first" subtitle="Aged from the oldest charge payments haven't yet covered (payments settle the oldest charges first).">
        {m.aged.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing has been owed for 30 days or more.</p>
        ) : (
          <div className="space-y-4">
            {BUCKETS.map((b) => {
              const rows: AgedAccount[] = m.aged.filter((a) => b.test(a.days));
              if (rows.length === 0) return null;
              return (
                <div key={b.label}>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {b.label} · {rows.length} account{rows.length === 1 ? "" : "s"} · {formatKobo(rows.reduce((s, a) => s + a.balanceKobo, 0))}
                  </h3>
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr>
                        <th className={th}>Account</th>
                        <th className={th}>Arrangement</th>
                        <th className={th}>Oldest unpaid</th>
                        <th className={`${th} text-right`}>Days</th>
                        <th className={`${th} text-right`}>Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {rows.map((a) => (
                        <tr key={a.id}>
                          <td className="py-1.5 pr-3">
                            <AccountName a={a} />
                          </td>
                          <td className="py-1.5 pr-3 text-xs">{ARRANGEMENT_LABELS[a.arrangement]}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(a.oldestUnpaid)}</td>
                          <td className={num}>{a.days}</td>
                          <td className={`${num} font-semibold text-rose-700 dark:text-rose-400`}>{formatKobo(a.balanceKobo)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
