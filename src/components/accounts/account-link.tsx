"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Wallet } from "lucide-react";
import { getPatientAccountLink, type PatientAccountLink } from "@/lib/actions/accounts";
import { BalanceFigure } from "@/components/accounts/account-view";
import { cn } from "@/lib/utils";
import { AwaitingPaymentChip } from "@/components/accounts/awaiting-payment-chip";
import { ARRANGEMENT_LABELS } from "@/lib/payment-arrangement";

/**
 * On a patient record: the hospital number, whose account it bills to, and
 * its balance, so anyone opening a child's record knows who pays (Step 29).
 * Step 37: what it shows depends on the viewer's role, decided on the server.
 */
export function AccountLink({ patientId, className }: { patientId: string; className?: string }) {
  const [link, setLink] = useState<{ for: string; value: PatientAccountLink | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPatientAccountLink(patientId)
      .then((value) => !cancelled && setLink({ for: patientId, value }))
      .catch((err) => console.error("Account link failed:", err));
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  const a = link?.for === patientId ? link.value : null;
  if (!a) return null;
  const body = (
    <>
      <Wallet className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-mono font-semibold text-foreground">{a.hospitalNo}</span>
          {!a.registrationPaid ? <AwaitingPaymentChip /> : null}
        </span>
        <span className="block truncate text-muted-foreground">
          {a.isHolder ? `Sponsor · ${a.displayName}` : `Billed to ${a.sponsorName}`}
        </span>
      </span>
      {/* Step 37: the server sends a balance only to reception and the cashier; a doctor gets the cover and an overdue flag. */}
      {a.balanceKobo !== null ? (
        <span className="shrink-0 text-right leading-tight">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{a.isHolder ? "Account balance" : `${a.sponsorName}'s account`}</span>
          <BalanceFigure kobo={a.balanceKobo} className="text-sm" />
        </span>
      ) : a.arrangement ? (
        <span className="flex shrink-0 flex-col items-end gap-1 text-right leading-tight">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{ARRANGEMENT_LABELS[a.arrangement]}</span>
          {a.overdue ? <span className="rounded bg-rose-500/15 px-1.5 py-px text-[10px] font-black uppercase tracking-wide text-rose-800 dark:text-rose-300">Overdue</span> : null}
        </span>
      ) : null}
    </>
  );
  const box = cn("flex items-center gap-2.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs", className);
  if (!a.canOpen) return <div className={box}>{body}</div>;
  return (
    <Link href={`/accounts/${a.accountId}`} className={cn(box, "hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
      {body}
    </Link>
  );
}
