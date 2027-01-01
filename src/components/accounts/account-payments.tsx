"use client";

import { ExternalLink, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatKobo } from "@/lib/money";
import { recordAccountReceiptPrint } from "@/lib/actions/accounts";
import type { AccountPayment } from "@/lib/accounts";
import { PAYMENT_MODE_LABELS } from "@/lib/validators/cashier";

const MONEY = "font-sans tabular-nums [font-feature-settings:'tnum']";

function receiptUrl(accountId: string, receiptId: string): string {
  return `/api/accounts/${accountId}/receipts/${receiptId}`;
}

/**
 * Reprints a receipt taken against an account: the print is recorded (and
 * logged) first, then the same receipt number opens marked REPRINT. The window
 * opens synchronously in the click so popup blockers allow it.
 */
export async function reprintAccountReceipt(accountId: string, receiptId: string): Promise<void> {
  const win = window.open("", "_blank");
  try {
    const res = await recordAccountReceiptPrint(accountId, receiptId);
    if (!res.success) {
      win?.close();
      toast.error(res.error);
      return;
    }
    const url = `${receiptUrl(accountId, receiptId)}?print=${res.printId}`;
    if (win) win.location.href = url;
    else window.open(url, "_blank");
    if (res.copy > 1) toast.info(`Reprinting (copy ${res.copy}): same receipt number`);
  } catch (err) {
    win?.close();
    console.error("Reprint failed:", err);
    toast.error("Could not reprint the receipt");
  }
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });
}

/** Balance after a payment: owing in red, credit in green, in words too. */
function After({ kobo }: { kobo: number }) {
  if (kobo === 0) return <span className={MONEY}>Settled</span>;
  return (
    <span className={cn(MONEY, kobo > 0 ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400")}>
      {formatKobo(Math.abs(kobo))} {kobo > 0 ? "owing" : "in credit"}
    </span>
  );
}

/**
 * Receipts taken against an account (Step 31), most recent first. A voided
 * one keeps its number and shows VOIDED; it never moved the balance.
 */
export function AccountPaymentsTable({
  accountId,
  payments,
  showMember = true,
  emptyText = "No payments yet.",
  canReprint = true,
}: {
  accountId: string;
  payments: AccountPayment[];
  showMember?: boolean;
  emptyText?: string;
  /** Step 42: reception opens a receipt but does not reprint (a reprint is recorded against the cashier's record). */
  canReprint?: boolean;
}) {
  if (payments.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="py-1.5 pr-2 font-bold">Receipt</th>
            <th className="py-1.5 pr-2 font-bold">Date &amp; time</th>
            {showMember ? <th className="py-1.5 pr-2 font-bold">Member</th> : null}
            <th className="py-1.5 pr-2 text-right font-bold">Amount</th>
            <th className="py-1.5 pr-2 font-bold">Method</th>
            <th className="py-1.5 pr-2 font-bold">Cashier</th>
            <th className="py-1.5 pr-2 text-right font-bold">Balance after</th>
            <th className="py-1.5" aria-label="Actions" />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {payments.map((p) => (
            <tr key={p.receiptId} className={cn("align-top", p.voided && "text-muted-foreground")}>
              <td className="whitespace-nowrap py-1.5 pr-2">
                <span className="font-mono text-xs font-bold">Nº {p.receiptNo}</span>
                {p.voided ? (
                  <span className="ml-1.5 rounded bg-rose-600 px-1 py-px text-[10px] font-bold text-white" title={p.voidReason ?? undefined}>
                    VOIDED
                  </span>
                ) : null}
                {p.kind === "deposit" ? <span className="block text-[11px]">Deposit</span> : null}
              </td>
              <td className="whitespace-nowrap py-1.5 pr-2 text-xs">{when(p.issuedAt)}</td>
              {showMember ? <td className="py-1.5 pr-2 font-mono text-xs">{p.memberLabel ?? "—"}</td> : null}
              <td className={cn(MONEY, "py-1.5 pr-2 text-right font-semibold", p.voided && "line-through")}>{formatKobo(p.amountKobo)}</td>
              <td className="py-1.5 pr-2 text-xs">{PAYMENT_MODE_LABELS[p.paymentMode]}</td>
              <td className="py-1.5 pr-2 text-xs capitalize">{p.cashierName}</td>
              <td className="whitespace-nowrap py-1.5 pr-2 text-right text-xs font-semibold">{p.runningKobo === null ? "—" : <After kobo={p.runningKobo} />}</td>
              <td className="whitespace-nowrap py-1 text-right">
                <Button asChild variant="ghost" size="sm" className="h-8 px-2" title="Open the receipt">
                  <a href={`/documents/receipt/${p.receiptId}?account=${accountId}`} target="_blank" rel="noopener">
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span className="sr-only">Open receipt {p.receiptNo}</span>
                  </a>
                </Button>
                {canReprint ? (
                  <Button type="button" variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs" onClick={() => reprintAccountReceipt(accountId, p.receiptId)}>
                    <Printer className="h-3.5 w-3.5" /> Reprint
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
