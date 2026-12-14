"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Wallet } from "lucide-react";
import { getPatientAccountLink, type PatientAccountLink } from "@/lib/actions/accounts";
import { BalanceFigure } from "@/components/accounts/account-view";
import { cn } from "@/lib/utils";

/**
 * On a patient record: the hospital number, whose account it bills to, and
 * its balance, so anyone opening a child's record knows who pays (Step 29).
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
  return (
    <Link
      href={`/accounts/${a.accountId}`}
      className={cn(
        "flex items-center gap-2.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <Wallet className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate font-mono font-semibold text-foreground">{a.hospitalNo}</span>
        <span className="block truncate text-muted-foreground">
          {a.isHolder ? `Sponsor · ${a.displayName}` : `Billed to ${a.sponsorName}`}
        </span>
      </span>
      <span className="shrink-0 text-right leading-tight">
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{a.isHolder ? "Account balance" : `${a.sponsorName}'s account`}</span>
        <BalanceFigure kobo={a.balanceKobo} className="text-sm" />
      </span>
    </Link>
  );
}
