import Link from "next/link";
import { AlertTriangle, Users, Wallet } from "lucide-react";
import type { AccountBalanceView } from "@/lib/actions/accounts";
import type { DoctorAccountView } from "@/lib/patient-summary";
import { ARRANGEMENT_LABELS, type PaymentArrangement } from "@/lib/payment-arrangement";
import { ACCOUNT_TYPE_LABELS } from "@/lib/account-labels";
import { BalanceFigure } from "@/components/accounts/account-view";
import { AwaitingPaymentChip } from "@/components/accounts/awaiting-payment-chip";

/**
 * The account page for a role that may not see the ledger (Step 37).
 *   cover:   a doctor. Who pays, and whether the account is overdue. No amount.
 *   balance: reception. The balance figure, read-only, so they can send the
 *            patient to the cashier. They cannot post a charge or take money.
 */
export function AccountSummaryView(props: { view: "cover"; account: DoctorAccountView } | ({ view: "balance" } & AccountBalanceView)) {
  const a = props.account;
  const members = props.view === "cover" ? props.account.members : props.members;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-sm font-bold text-muted-foreground">{a.hospitalNo}</p>
            <h1 className="text-2xl font-black tracking-tight text-foreground">{a.displayName}</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {props.view === "balance" ? `${ACCOUNT_TYPE_LABELS[props.account.type]} account · ` : ""}
              Held by {a.holderName || "—"}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5 text-right">
            <span className="rounded-md bg-muted px-2 py-1 text-xs font-bold uppercase tracking-wide text-foreground">
              {ARRANGEMENT_LABELS[a.arrangement as PaymentArrangement] ?? a.arrangement}
            </span>
            {!a.registrationPaid ? <AwaitingPaymentChip /> : null}
            {props.view === "cover" && props.account.overdue ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-rose-800 dark:text-rose-300">
                <AlertTriangle className="h-3 w-3" aria-hidden /> Overdue
              </span>
            ) : null}
          </div>
        </div>
        {props.view === "balance" ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
            <span className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <Wallet className="h-4 w-4" aria-hidden /> Account balance
            </span>
            <BalanceFigure kobo={props.account.balanceKobo} className="text-xl" />
            <p className="w-full text-xs text-muted-foreground">Payments and charges are taken at the cashier desk.</p>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-bold text-foreground">
          <Users className="h-4 w-4" aria-hidden /> Members ({members.length})
        </h2>
        <ul className="divide-y divide-border text-sm">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 py-2">
              <Link href={`/patients?open=${m.id}`} className="font-semibold text-foreground underline-offset-2 hover:underline">
                {m.name}
              </Link>
              {m.isHolder ? <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Holder</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
