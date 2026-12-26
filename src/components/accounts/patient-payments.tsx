"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, Wallet } from "lucide-react";
import { getPatientPayments, type PatientPayments } from "@/lib/actions/accounts";
import { AccountPaymentsTable } from "@/components/accounts/account-payments";
import { BalanceFigure } from "@/components/accounts/account-view";

/**
 * The patient record's Payments tab (Step 31): receipts the cashier attributed
 * to this member. The balance belongs to the account, so a dependant is shown
 * none of their own: only whose account it is and where to see it.
 */
export function PatientPaymentsPanel({ patientId }: { patientId: string }) {
  const [data, setData] = useState<{ for: string; value: PatientPayments | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPatientPayments(patientId)
      .then((value) => !cancelled && setData({ for: patientId, value }))
      .catch((err) => console.error("Payments failed:", err));
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  if (data?.for !== patientId) {
    return (
      <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payments…
      </p>
    );
  }
  const d = data.value;
  if (!d) return <p className="py-10 text-center text-sm text-muted-foreground">No account found for this patient.</p>;
  const a = d.account;

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-foreground">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
        <Wallet className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1">
          {a.isHolder ? (
            <>This patient holds account <b className="font-mono">{a.hospitalNo}</b> ({a.displayName}). The balance belongs to the account, shared by all its members.</>
          ) : (
            <>
              The balance belongs to account <b className="font-mono">{a.hospitalNo}</b>, sponsored by <b>{a.sponsorName}</b>. This patient has no balance of their own.
            </>
          )}{" "}
          <Link href={`/accounts/${a.id}`} className="font-semibold text-brand-green underline-offset-2 hover:underline">
            Open the account
          </Link>
        </p>
        {a.isHolder ? (
          <span className="text-xs text-muted-foreground">
            Account balance <BalanceFigure kobo={a.balanceKobo} className="text-base" />
          </span>
        ) : null}
      </div>
      <h3 className="text-sm font-bold">Payments attributed to this patient</h3>
      <AccountPaymentsTable accountId={a.id} payments={d.payments} showMember={false} canReprint={d.canReprint} emptyText="No payments have been attributed to this patient." />
    </div>
  );
}
