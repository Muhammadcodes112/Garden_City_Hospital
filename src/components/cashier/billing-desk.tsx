"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Banknote, CreditCard, Loader2, Printer, Search, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/date";
import { formatKobo, parseNairaToKobo } from "@/lib/money";
import { ENTRY_CATEGORY_LABELS } from "@/lib/account-labels";
import { PAYMENT_MODE_LABELS, type PaymentMode } from "@/lib/validators/cashier";
import { getBillingAccount, recordAccountPayment, searchBillingAccounts, type BillingAccountView } from "@/lib/actions/cashier";
import type { AccountSearchResult } from "@/lib/accounts";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { useStaffId } from "@/components/offline/offline-provider";
import { deviceId } from "@/lib/offline/connectivity";
import { NoNumbersError, returnReceiptNumber, takeReceiptNumber } from "@/lib/offline/receipt-numbers";
import { AccountPaymentsTable } from "@/components/accounts/account-payments";

const MONEY = "font-sans tabular-nums [font-feature-settings:'tnum']";

/** The billing desk takes cash, transfer or POS (Step 31). */
const METHODS = [
  { mode: "cash", icon: Banknote },
  { mode: "transfer", icon: Smartphone },
  { mode: "pos", icon: CreditCard },
] as const satisfies readonly { mode: PaymentMode; icon: typeof Banknote }[];

/** Owing in red, in credit in green, settled plain: always in words too. */
function Balance({ kobo, className }: { kobo: number; className?: string }) {
  if (kobo === 0) return <span className={cn(MONEY, "font-black", className)}>₦0 settled</span>;
  return (
    <span className={cn(MONEY, "font-black", kobo > 0 ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400", className)}>
      {formatKobo(Math.abs(kobo))} {kobo > 0 ? "outstanding" : "in credit"}
    </span>
  );
}

export type PaymentIssued = { id: string; receiptNo: string; payer: string; totalKobo: number };

/**
 * The cashier's billing desk (Step 31): find an account by any member's name
 * or the hospital number, see what makes up its balance, and take a payment.
 * A deposit, a part payment, a full settlement and an overpayment are the same
 * operation with different numbers; anything over the balance stays as credit.
 */
export function BillingDesk({
  initialAccountId,
  onPaid,
}: {
  initialAccountId: string | null;
  /** The receipt was issued: the desk shows it, as for a sale. */
  onPaid: (receipt: PaymentIssued) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AccountSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [openId, setOpenId] = useState<string | null>(initialAccountId);
  const [view, setView] = useState<BillingAccountView | null>(null);
  const [busy, setBusy] = useState(false);
  const staffId = useStaffId();
  const [form, setForm] = useState({ amount: "", payer: "", member: "", mode: null as PaymentMode | null, ref: "" });

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const t = setTimeout(() => {
      setSearching(true);
      searchBillingAccounts(q)
        .then((rows) => !cancelled && setResults(rows))
        .catch((err) => console.error("Account search failed:", err))
        .finally(() => !cancelled && setSearching(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  /** Shows a freshly read account, with a blank payment made out to its sponsor. */
  function show(v: BillingAccountView | null) {
    if (!v) {
      toast.error("That account no longer exists");
      setOpenId(null);
      return;
    }
    setView(v);
    setForm({ amount: "", payer: v.account.holderName, member: "", mode: null, ref: "" });
  }

  async function load(accountId: string) {
    try {
      show(await getBillingAccount(accountId));
    } catch (err) {
      console.error("Account failed:", err);
      toast.error("Could not open the account");
    }
  }

  function open(accountId: string) {
    setOpenId(accountId);
    void load(accountId);
  }

  // Opened from an account page's "Take payment" or the sale desk's "Pay in".
  useEffect(() => {
    if (!initialAccountId) return;
    let cancelled = false;
    getBillingAccount(initialAccountId)
      .then((v) => !cancelled && show(v))
      .catch((err) => console.error("Account failed:", err));
    return () => {
      cancelled = true;
    };
  }, [initialAccountId]);

  const before = view?.account.balanceKobo ?? 0;
  const paid = parseNairaToKobo(form.amount);
  const validAmount = paid !== null && paid >= 100;
  const after = before - (validAmount ? paid! : 0);
  const canPay = Boolean(view) && validAmount && form.payer.trim().length > 0 && form.mode !== null && view?.account.status === "open";

  async function takePayment() {
    if (!view || !canPay || busy || !form.mode || !staffId) return;
    setBusy(true);
    // Step 54: the number comes from this PC's block, as for a sale (deposits themselves need the internet).
    let receiptNo: number;
    try {
      receiptNo = await takeReceiptNumber(staffId);
    } catch (err) {
      setBusy(false);
      toast.error(err instanceof NoNumbersError ? err.message : "Could not get a receipt number. Nothing was taken; try again.");
      return;
    }
    try {
      const res = await recordAccountPayment({
        receiptNo,
        deviceId: deviceId(),
        accountId: view.account.id,
        patientId: form.member || null,
        kind: "payment",
        amount: form.amount,
        payerName: form.payer.trim(),
        paymentMode: form.mode,
        tellerOrTransferRef: form.ref.trim() || undefined,
      });
      if (!res.success) {
        toast.error(res.error);
        void returnReceiptNumber(staffId, receiptNo, `Account payment refused: ${res.error}`);
        return;
      }
      onPaid({ id: res.receiptId, receiptNo: res.receiptNo, payer: form.payer.trim(), totalKobo: paid ?? 0 });
      await load(view.account.id);
    } catch (err) {
      console.error("Payment failed:", err);
      toast.error("Could not take the payment. Nothing was taken; try again.");
      // If it did reach the server, the number is a receipt now and the server keeps it.
      void returnReceiptNumber(staffId, receiptNo, "No answer while taking an account payment");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid h-full min-h-0 gap-2 sm:gap-3 min-[1080px]:grid-cols-[360px_minmax(0,1fr)]">
      {/* LOOKUP */}
      <section aria-label="Find an account" className="flex min-h-0 flex-col gap-2 rounded-xl border border-border bg-card p-2 shadow-2xs">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            autoFocus={!initialAccountId}
            className="h-[44px] pl-9 text-sm"
            placeholder="Any member's name, or the hospital number"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value.trim().length < 2) setResults(null);
            }}
            aria-label="Search accounts"
          />
          {searching ? <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" /> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {results === null ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">Type a name (a child&apos;s finds the family account) or a hospital number.</p>
          ) : results.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">No account matches.</p>
          ) : (
            <ul className="space-y-1.5">
              {results.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => open(a.id)}
                    aria-current={openId === a.id}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      openId === a.id ? "border-brand-green bg-emerald-50 dark:bg-emerald-950/40" : "border-border",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-sm font-bold">{a.displayName}</span>
                      <SchemeChip arrangement={a.arrangement} className="shrink-0" />
                    </span>
                    <span className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="font-mono text-muted-foreground">{a.hospitalNo}</span>
                      <Balance kobo={a.balanceKobo} className="text-xs" />
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">{a.members.map((m) => m.name).join(", ") || "No members"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* ACCOUNT */}
      <section aria-label="Account" className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-3 shadow-2xs">
        {!openId ? (
          <p className="m-auto max-w-xs text-center text-sm text-muted-foreground">Find an account to see what it owes and take a payment against it.</p>
        ) : !view || view.account.id !== openId ? (
          <p className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Opening the account…
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex flex-wrap items-center gap-1.5 text-lg font-black">
                  {view.account.displayName} <SchemeChip arrangement={view.account.arrangement} />
                </h2>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono font-semibold text-foreground">{view.account.hospitalNo}</span> · Sponsor {view.account.holderName} ·{" "}
                  {view.members.map((m) => m.name).join(", ")} ·{" "}
                  <Link href={`/accounts/${view.account.id}`} className="font-semibold underline underline-offset-2 hover:no-underline">
                    Full ledger
                  </Link>
                </p>
              </div>
              <div className="text-right">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Outstanding balance</p>
                <Balance kobo={view.account.balanceKobo} className="text-4xl" />
              </div>
            </div>

            <div className="grid gap-3 2xl:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-3">
                <div>
                  <h3 className="pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Unpaid charges</h3>
                  {view.unpaid.length === 0 ? (
                    <p className="rounded-lg bg-muted/50 px-3 py-3 text-sm text-muted-foreground">Nothing unpaid.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-sm">
                        <thead>
                          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                            <th className="py-1 pr-2 font-bold">Date</th>
                            <th className="py-1 pr-2 font-bold">Member</th>
                            <th className="py-1 pr-2 font-bold">Description</th>
                            <th className="py-1 pr-2 font-bold">Category</th>
                            <th className="py-1 text-right font-bold">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {view.unpaid.map((c) => (
                            <tr key={c.id} className="align-top">
                              <td className="whitespace-nowrap py-1 pr-2">{formatDate(c.entryDate)}</td>
                              <td className="py-1 pr-2 font-mono text-xs">{c.memberLabel ?? "—"}</td>
                              <td className="py-1 pr-2">{c.description}</td>
                              <td className="py-1 pr-2 text-xs">{ENTRY_CATEGORY_LABELS[c.category]}</td>
                              <td className={cn(MONEY, "py-1 text-right font-semibold")}>
                                {formatKobo(c.outstandingKobo)}
                                {c.outstandingKobo < c.amountKobo ? <span className="block text-[11px] font-normal text-muted-foreground">of {formatKobo(c.amountKobo)}</span> : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
                <div>
                  <h3 className="pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Payments made</h3>
                  <AccountPaymentsTable accountId={view.account.id} payments={view.payments} emptyText="No payments yet." />
                </div>
              </div>

              {/* TAKE PAYMENT */}
              <form
                className="space-y-2.5 self-start rounded-xl border border-border bg-muted/30 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void takePayment();
                }}
              >
                <h3 className="text-sm font-bold">Take payment</h3>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-muted-foreground">Amount</span>
                  <span className="relative block">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">₦</span>
                    <Input
                      className={cn(MONEY, "h-[52px] pl-7 text-xl font-bold")}
                      inputMode="decimal"
                      value={form.amount}
                      onChange={(e) => setForm({ ...form, amount: e.target.value })}
                      autoFocus={Boolean(initialAccountId)}
                      aria-describedby="pay-figures"
                    />
                  </span>
                </label>
                {/* What the patient standing there will ask: before, paid, after. */}
                <dl id="pay-figures" aria-live="polite" className="divide-y divide-border rounded-lg border border-border bg-background text-sm">
                  <div className="flex justify-between px-3 py-1.5">
                    <dt className="text-muted-foreground">Balance before</dt>
                    <dd className={cn(MONEY, "font-semibold")}>{before < 0 ? `${formatKobo(-before)} in credit` : formatKobo(before)}</dd>
                  </div>
                  <div className="flex justify-between px-3 py-1.5">
                    <dt className="text-muted-foreground">Amount paid</dt>
                    <dd className={cn(MONEY, "font-semibold")}>{validAmount ? formatKobo(paid!) : form.amount.trim() ? "Enter ₦1 or more" : "—"}</dd>
                  </div>
                  <div className="flex items-baseline justify-between px-3 py-2">
                    <dt className="font-bold">Balance after</dt>
                    <dd>
                      <Balance kobo={after} className="text-lg" />
                    </dd>
                  </div>
                </dl>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-muted-foreground">Received from</span>
                  <Input className="h-[44px]" value={form.payer} onChange={(e) => setForm({ ...form, payer: e.target.value })} />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-muted-foreground">For member (optional)</span>
                  <select
                    className="h-[44px] w-full rounded-md border border-input bg-background px-3 text-sm"
                    value={form.member}
                    onChange={(e) => setForm({ ...form, member: e.target.value })}
                  >
                    <option value="">The account</option>
                    {view.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Payment method">
                  {METHODS.map(({ mode, icon: Icon }) => (
                    <Button
                      key={mode}
                      type="button"
                      variant={form.mode === mode ? "default" : "outline"}
                      className="h-[48px] flex-col gap-0 px-1 text-sm font-bold"
                      onClick={() => setForm({ ...form, mode })}
                      aria-pressed={form.mode === mode}
                    >
                      <Icon className="h-4 w-4" aria-hidden />
                      {PAYMENT_MODE_LABELS[mode]}
                    </Button>
                  ))}
                </div>
                {form.mode && form.mode !== "cash" ? (
                  <Input className="h-[44px]" placeholder="Reference (optional)" value={form.ref} onChange={(e) => setForm({ ...form, ref: e.target.value })} />
                ) : null}
                {view.account.status !== "open" ? <p className="text-xs font-semibold text-rose-700">This account is closed.</p> : null}
                <Button type="submit" disabled={!canPay || busy} className="h-[52px] w-full gap-2 bg-brand-green text-base font-bold text-white hover:bg-emerald-700">
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />} Take payment
                </Button>
              </form>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
