"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Banknote, FileText, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { cn } from "@/lib/utils";
import { formatKobo } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { FOLDER_SWATCH } from "@/lib/folder-colours";
import { ACCOUNT_TYPE_LABELS, ENTRY_CATEGORIES, ENTRY_CATEGORY_LABELS, ENTRY_KIND_LABELS, type EntryCategory } from "@/lib/account-labels";
import {
  changeArrangement,
  makeAccountHolder,
  moveMemberToAccount,
  postAccountEntry,
  postOpeningBalance,
  voidAccountEntry,
  type AccountPageData,
} from "@/lib/actions/accounts";
import type { LedgerRow } from "@/lib/accounts";
import { AccountPaymentsTable } from "@/components/accounts/account-payments";
import {
  ARRANGEMENT_HINTS,
  ARRANGEMENT_LABELS,
  PAYMENT_ARRANGEMENTS,
  hasPatientPortion,
  type PaymentArrangement,
} from "@/lib/payment-arrangement";

const MONEY = "font-sans tabular-nums [font-feature-settings:'tnum']";
const field = "mt-1 h-10 text-sm";
const select = "mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

/** Owing in red, in credit in green: what the account owes the hospital, in words too. */
export function BalanceFigure({ kobo, className }: { kobo: number; className?: string }) {
  const tone = kobo > 0 ? "text-rose-700 dark:text-rose-400" : kobo < 0 ? "text-emerald-700 dark:text-emerald-400" : "text-foreground";
  const words = kobo > 0 ? "owing" : kobo < 0 ? "in credit" : "settled";
  return (
    <span className={cn(MONEY, "font-black", tone, className)}>
      {formatKobo(Math.abs(kobo))} <span className="text-[0.45em] font-bold uppercase tracking-wide">{words}</span>
    </span>
  );
}

type Dialogs =
  | { kind: "post" }
  | { kind: "bf" }
  | { kind: "void"; row: LedgerRow }
  | { kind: "move"; patientId: string; name: string }
  | { kind: "holder"; patientId: string; name: string }
  | { kind: "arrangement" }
  | null;

export function AccountView({ data, filter }: { data: AccountPageData; filter: { member: string; from: string; to: string } }) {
  const router = useRouter();
  const { account, members, ledger, payments, viewer } = data;
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [tab, setTab] = useState<"ledger" | "payments">("ledger");
  const [pending, start] = useTransition();
  const isSuper = viewer.role === "super_admin";
  const isStaff = viewer.role !== "cashier";
  // Step 42: reception reads the ledger and payments. Nothing that moves money is shown, and the server refuses it anyway.
  const canWrite = viewer.canWrite;
  const filtered = Boolean(filter.member || filter.from || filter.to);
  const hasOpening = ledger.some((r) => r.kind === "balance_bf" && !r.voidedAt);

  function go(next: Partial<typeof filter>) {
    const q = new URLSearchParams(Object.entries({ ...filter, ...next }).filter(([, v]) => v) as [string, string][]);
    router.push(`/accounts/${account.id}${q.size ? `?${q}` : ""}`);
  }

  function run(action: () => Promise<{ success: true } | { success: false; error: string }>, ok: string) {
    start(async () => {
      const res = await action();
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(ok);
      setDialog(null);
      router.refresh();
    });
  }

  /** The Statement of Account (Step 30) for the dates filtered here; every member's rows, whatever member is selected. Step 63: in the document viewer. */
  function openStatement() {
    const q = new URLSearchParams({ ...(filter.from ? { from: filter.from } : {}), ...(filter.to ? { to: filter.to } : {}) });
    window.open(`/documents/statement/${account.id}?${q}`, "_blank", "noopener");
  }

  const canVoid = (r: LedgerRow) =>
    canWrite && !r.voidedAt && !r.receiptId && (isSuper || r.postedBy === viewer.id);
  const memberName = members.find((m) => m.id === filter.member)?.name;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* Header */}
      <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-xl font-black tracking-tight text-foreground sm:text-2xl">{account.displayName}</h1>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="rounded border border-border bg-muted px-1.5 py-px font-mono text-sm font-bold text-foreground">{account.hospitalNo}</span>
              <span className="rounded border border-border px-1.5 py-px font-bold uppercase text-muted-foreground">{ACCOUNT_TYPE_LABELS[account.type]}</span>
              {account.folderName ? (
                <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-px font-semibold text-muted-foreground">
                  {account.folderColour ? <span className={cn("h-3 w-3 rounded-sm border", FOLDER_SWATCH[account.folderColour])} aria-hidden /> : null}
                  {account.folderName}
                </span>
              ) : null}
              <SchemeChip arrangement={account.arrangement} />
              {hasPatientPortion(account.arrangement) ? (
                <span className="text-muted-foreground">
                  {account.allowBillingBalance ? "Patient portion may stay on the account" : "Patient portion paid at the desk"}
                </span>
              ) : null}
              {account.status === "closed" ? <span className="rounded bg-muted px-1.5 py-px font-bold uppercase">Closed</span> : null}
            </div>
            <p className="text-sm text-muted-foreground">
              Sponsor: <span className="font-semibold text-foreground">{account.holderName}</span>
              {account.holderPhone ? <> · {account.holderPhone}</> : null}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Account balance</p>
            <BalanceFigure kobo={account.balanceKobo} className="text-3xl sm:text-4xl" />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 print:hidden">
          {canWrite ? (
            <Button type="button" className="gap-1.5" onClick={() => setDialog({ kind: "post" })} disabled={account.status !== "open"}>
              <Plus className="h-4 w-4" /> Post a charge
            </Button>
          ) : null}
          {!canWrite ? null : viewer.role === "cashier" ? (
            <Button asChild variant="outline" className="gap-1.5">
              <Link href={`/cashier?account=${account.id}`}>
                <Banknote className="h-4 w-4" /> Take payment
              </Link>
            </Button>
          ) : (
            <Button type="button" variant="outline" className="gap-1.5" disabled title="Payments are taken at the cashier's billing desk, which issues the receipt">
              <Banknote className="h-4 w-4" /> Take payment (at the cashier desk)
            </Button>
          )}
          {isStaff ? (
            <Button type="button" variant="outline" onClick={() => setDialog({ kind: "arrangement" })}>
              Payment arrangement…
            </Button>
          ) : null}
          {isSuper && canWrite && !hasOpening ? (
            <Button type="button" variant="outline" onClick={() => setDialog({ kind: "bf" })}>
              Opening balance
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="gap-1.5" onClick={openStatement}>
            <FileText className="h-4 w-4" /> Statement{filter.from || filter.to ? " (these dates)" : ""}
          </Button>
        </div>
      </section>

      <div className="grid gap-4 2xl:grid-cols-[280px_minmax(0,1fr)]">
        {/* Members */}
        <section className="self-start rounded-xl border border-border bg-card p-3">
          <h2 className="px-1 pb-2 text-sm font-bold text-foreground">Members</h2>
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-1">
            {account.holderPatientId === null ? (
              <li className="rounded-lg border border-dashed border-border px-3 py-2">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  {account.holderName} <span className="rounded bg-brand-green px-1 text-[10px] font-bold uppercase text-white">Sponsor</span>
                </p>
                <p className="text-xs text-muted-foreground">Not a patient here</p>
              </li>
            ) : null}
            {members.map((m) => {
              const active = filter.member === m.id;
              return (
                <li key={m.id} className={cn("rounded-lg border", active ? "border-brand-green bg-emerald-50 dark:bg-emerald-950/40" : "border-transparent")}>
                  <button
                    type="button"
                    onClick={() => go({ member: active ? "" : m.id })}
                    aria-pressed={active}
                    className="w-full rounded-lg px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                      {m.label ? <span className="font-mono text-xs text-muted-foreground">{m.label}</span> : null}
                      <span className="truncate">{m.name || "Unnamed"}</span>
                      {m.isHolder ? <span className="rounded bg-brand-green px-1 text-[10px] font-bold uppercase text-white">Sponsor</span> : null}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {m.age ? `${m.age} yrs` : "Age —"} · last visit {m.lastVisit ? formatDate(m.lastVisit) : "—"}
                    </span>
                  </button>
                  {isStaff || isSuper ? (
                    <div className="flex flex-wrap gap-x-3 px-3 pb-2 text-xs print:hidden">
                      {isStaff ? (
                        <Link href={`/patients?open=${m.id}`} className="font-semibold text-brand-green underline-offset-2 hover:underline">
                          Patient record
                        </Link>
                      ) : null}
                      {isSuper && !m.isHolder ? (
                        <>
                          <button type="button" className="font-semibold text-muted-foreground hover:text-foreground" onClick={() => setDialog({ kind: "holder", patientId: m.id, name: m.name })}>
                            Make sponsor
                          </button>
                          <button type="button" className="font-semibold text-muted-foreground hover:text-foreground" onClick={() => setDialog({ kind: "move", patientId: m.id, name: m.name })}>
                            Move…
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>

        {/* Ledger and payments */}
        <section className="min-w-0 rounded-xl border border-border bg-card p-3">
          <div className="mb-3 inline-grid grid-cols-2 gap-1 rounded-md bg-muted p-1 print:hidden" role="tablist" aria-label="Account view">
            {(["ledger", "payments"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn("h-8 rounded px-4 text-sm font-bold", tab === t ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
              >
                {t === "ledger" ? "Ledger" : `Payments (${payments.length})`}
              </button>
            ))}
          </div>
          {tab === "payments" ? (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3">
                <h2 className="text-sm font-bold text-foreground">Every receipt taken against this account</h2>
                <p className="text-sm text-muted-foreground">
                  Now: <BalanceFigure kobo={account.balanceKobo} className="text-lg" />
                </p>
              </div>
              <AccountPaymentsTable accountId={account.id} payments={payments} canReprint={canWrite} />
            </>
          ) : (
          <>
          <div className="flex flex-wrap items-end gap-2 pb-3 print:hidden">
            <h2 className="mr-auto text-sm font-bold text-foreground">
              Ledger{memberName ? <span className="font-normal text-muted-foreground"> · {memberName}&apos;s charges</span> : null}
            </h2>
            <label className="text-xs font-semibold text-muted-foreground">
              From
              <Input type="date" className="h-9 w-[150px] text-sm" value={filter.from} onChange={(e) => go({ from: e.target.value })} />
            </label>
            <label className="text-xs font-semibold text-muted-foreground">
              To
              <Input type="date" className="h-9 w-[150px] text-sm" value={filter.to} onChange={(e) => go({ to: e.target.value })} />
            </label>
            {filtered ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => router.push(`/accounts/${account.id}`)}>
                Clear filters
              </Button>
            ) : null}
          </div>
          {filtered ? (
            <p className="pb-2 text-xs text-muted-foreground">
              Filtered view. The balance column and the figure above are always the whole account&apos;s: members owe nothing individually.
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="py-1.5 pr-2 font-bold">Date</th>
                  <th className="py-1.5 pr-2 font-bold">Member</th>
                  <th className="py-1.5 pr-2 font-bold">Description</th>
                  <th className="py-1.5 pr-2 font-bold">Category</th>
                  <th className="py-1.5 pr-2 text-right font-bold">Charge</th>
                  <th className="py-1.5 pr-2 text-right font-bold">Credit</th>
                  <th className="py-1.5 pr-2 text-right font-bold">Balance</th>
                  <th className="py-1.5 print:hidden" aria-label="Actions" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ledger.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-muted-foreground">
                      {filtered ? "Nothing matches these filters." : "No entries yet."}
                    </td>
                  </tr>
                ) : (
                  ledger.map((r) => {
                    const voided = Boolean(r.voidedAt);
                    return (
                      <tr key={r.id} className={cn("align-top", voided && "text-muted-foreground")}>
                        <td className="whitespace-nowrap py-1.5 pr-2">{formatDate(r.entryDate)}</td>
                        <td className="py-1.5 pr-2 font-mono text-xs">{r.memberLabel ?? "—"}</td>
                        <td className="py-1.5 pr-2">
                          <span className={cn(voided && "line-through")}>
                            {r.kind !== "charge" ? <span className="font-semibold">{ENTRY_KIND_LABELS[r.kind]}: </span> : null}
                            {r.description}
                          </span>
                          {voided ? <span className="block text-xs font-semibold text-rose-700 dark:text-rose-400">Voided: {r.voidReason}</span> : null}
                        </td>
                        <td className="py-1.5 pr-2 text-xs">{ENTRY_CATEGORY_LABELS[r.category]}</td>
                        <td className={cn(MONEY, "py-1.5 pr-2 text-right", voided && "line-through")}>{r.amountKobo > 0 ? formatKobo(r.amountKobo) : ""}</td>
                        <td className={cn(MONEY, "py-1.5 pr-2 text-right", voided && "line-through")}>{r.amountKobo < 0 ? formatKobo(-r.amountKobo) : ""}</td>
                        <td className={cn(MONEY, "py-1.5 pr-2 text-right font-semibold")}>{voided ? "—" : formatKobo(r.runningKobo)}</td>
                        <td className="py-1.5 text-right print:hidden">
                          {canVoid(r) ? (
                            <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-rose-700" onClick={() => setDialog({ kind: "void", row: r })}>
                              Void
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </>
          )}
        </section>
      </div>

      <ArrangementDialog
        open={dialog?.kind === "arrangement"}
        onClose={() => setDialog(null)}
        pending={pending}
        current={{ arrangement: account.arrangement, allowBillingBalance: account.allowBillingBalance }}
        balanceKobo={account.balanceKobo}
        billingLocked={data.billingRequiresApproval && !isSuper}
        onSubmit={(input) =>
          start(async () => {
            const res = await changeArrangement(account.id, input);
            if (!res.success) {
              toast.error(res.error);
              return;
            }
            toast.success(`Now ${ARRANGEMENT_LABELS[input.arrangement]}`);
            if (res.warning) toast.warning(res.warning);
            setDialog(null);
            router.refresh();
          })
        }
      />

      <PostEntryDialog
        open={dialog?.kind === "post"}
        onClose={() => setDialog(null)}
        members={members}
        defaultMember={filter.member}
        pending={pending}
        onSubmit={(input) => run(() => postAccountEntry(account.id, input), "Posted to the account")}
      />
      <OpeningBalanceDialog
        open={dialog?.kind === "bf"}
        onClose={() => setDialog(null)}
        pending={pending}
        onSubmit={(input) => run(() => postOpeningBalance(account.id, input), "Opening balance posted")}
      />
      <ReasonDialog
        open={dialog?.kind === "void"}
        onClose={() => setDialog(null)}
        pending={pending}
        title="Void this entry"
        description={dialog?.kind === "void" ? `${dialog.row.description}, ${formatKobo(Math.abs(dialog.row.amountKobo))}. It stays on the ledger, struck through, with your reason.` : ""}
        confirm="Void entry"
        onSubmit={(reason) => dialog?.kind === "void" && run(() => voidAccountEntry(account.id, dialog.row.id, reason), "Entry voided")}
      />
      <ReasonDialog
        open={dialog?.kind === "holder"}
        onClose={() => setDialog(null)}
        pending={pending}
        title={dialog?.kind === "holder" ? `Make ${dialog.name} the sponsor` : ""}
        description="Their name prints on the bill. Logged with your reason."
        confirm="Make sponsor"
        onSubmit={(reason) => dialog?.kind === "holder" && run(() => makeAccountHolder(account.id, dialog.patientId, reason), "Sponsor changed")}
      />
      <ReasonDialog
        open={dialog?.kind === "move"}
        onClose={() => setDialog(null)}
        pending={pending}
        title={dialog?.kind === "move" ? `Move ${dialog.name} to another account` : ""}
        description="Their past charges stay on this account. Logged with your reason."
        confirm="Move"
        withHospitalNo
        onSubmit={(reason, hospitalNo) =>
          dialog?.kind === "move" && run(() => moveMemberToAccount(account.id, dialog.patientId, hospitalNo ?? "", reason), "Patient moved")
        }
      />
    </div>
  );
}

function PostEntryDialog({
  open,
  onClose,
  members,
  defaultMember,
  pending,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  members: AccountPageData["members"];
  defaultMember: string;
  pending: boolean;
  onSubmit: (input: Parameters<typeof postAccountEntry>[1]) => void;
}) {
  const blank = () => ({
    patientId: defaultMember || members.find((m) => m.isHolder)?.id || "",
    entryDate: today(),
    kind: "charge" as "charge" | "adjustment",
    direction: "debit" as "debit" | "credit",
    category: "consultation" as EntryCategory,
    description: "",
    amount: "",
  });
  const [f, setF] = useState(blank);
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setF(blank()) : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Post to the account</DialogTitle>
          <DialogDescription>A charge is owed, not paid: no receipt, no cash. Money is taken at the cashier desk.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit({ ...f, patientId: f.patientId || null, category: f.kind === "adjustment" ? "other" : f.category });
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pe-kind">Type</Label>
              <select id="pe-kind" className={select} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as "charge" | "adjustment" })}>
                <option value="charge">Charge</option>
                <option value="adjustment">Adjustment</option>
              </select>
            </div>
            {f.kind === "adjustment" ? (
              <div>
                <Label htmlFor="pe-dir">Direction</Label>
                <select id="pe-dir" className={select} value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value as "debit" | "credit" })}>
                  <option value="credit">Credit (lowers what is owed)</option>
                  <option value="debit">Debit (raises what is owed)</option>
                </select>
              </div>
            ) : (
              <div>
                <Label htmlFor="pe-cat">Category</Label>
                <select id="pe-cat" className={select} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as EntryCategory })}>
                  {ENTRY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {ENTRY_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pe-member">For</Label>
              <select id="pe-member" className={select} value={f.patientId} onChange={(e) => setF({ ...f, patientId: e.target.value })}>
                <option value="">The account (no member)</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label ? `${m.label} · ` : ""}
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="pe-date">Date of service</Label>
              <Input id="pe-date" type="date" className={field} value={f.entryDate} onChange={(e) => setF({ ...f, entryDate: e.target.value })} />
            </div>
          </div>
          <div>
            <Label htmlFor="pe-desc">Description</Label>
            <Input id="pe-desc" className={field} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Ward fee, 3 nights" />
          </div>
          <div>
            <Label htmlFor="pe-amount">Amount (₦)</Label>
            <Input id="pe-amount" className={cn(field, MONEY)} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !f.description.trim() || !f.amount.trim()} className="gap-1.5">
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Post
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OpeningBalanceDialog({
  open,
  onClose,
  pending,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  pending: boolean;
  onSubmit: (input: { entryDate: string; amount: string; inCredit: boolean }) => void;
}) {
  const [f, setF] = useState({ entryDate: today(), amount: "", inCredit: false });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Opening balance</DialogTitle>
          <DialogDescription>The figure this account carried on paper, so it starts there rather than at zero. One per account; logged.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(f);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="bf-date">As at</Label>
              <Input id="bf-date" type="date" className={field} value={f.entryDate} onChange={(e) => setF({ ...f, entryDate: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="bf-amount">Amount (₦)</Label>
              <Input id="bf-amount" className={cn(field, MONEY)} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.inCredit} onChange={(e) => setF({ ...f, inCredit: e.target.checked })} />
            The account was in credit (the hospital owed them)
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !f.amount.trim()}>
              Post opening balance
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReasonDialog({
  open,
  onClose,
  pending,
  title,
  description,
  confirm,
  withHospitalNo,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  pending: boolean;
  title: string;
  description: string;
  confirm: string;
  withHospitalNo?: boolean;
  onSubmit: (reason: string, hospitalNo?: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [hospitalNo, setHospitalNo] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setReason("");
        setHospitalNo("");
        onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(reason, hospitalNo);
          }}
        >
          {withHospitalNo ? (
            <div>
              <Label htmlFor="rd-no">To hospital number</Label>
              <Input id="rd-no" className={cn(field, "font-mono")} value={hospitalNo} onChange={(e) => setHospitalNo(e.target.value)} />
            </div>
          ) : null}
          <div>
            <Label htmlFor="rd-reason">Reason (required)</Label>
            <Input id="rd-reason" className={field} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || reason.trim().length < 3 || (withHospitalNo && !hospitalNo.trim())}>
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ArrangementDialog({
  open,
  onClose,
  pending,
  current,
  balanceKobo,
  billingLocked,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  pending: boolean;
  current: { arrangement: PaymentArrangement; allowBillingBalance: boolean };
  balanceKobo: number;
  /** "Billing requires approval" is on and the viewer isn't a super admin. */
  billingLocked: boolean;
  onSubmit: (input: { arrangement: PaymentArrangement; allowBillingBalance: boolean; reason: string }) => void;
}) {
  const [f, setF] = useState({ ...current, reason: "" });
  const leavingBilling = current.arrangement === "billing" && f.arrangement !== "billing" && balanceKobo > 0;
  const unchanged = f.arrangement === current.arrangement && f.allowBillingBalance === current.allowBillingBalance;
  const lockBilling = billingLocked && current.arrangement !== "billing";
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setF({ ...current, reason: "" }) : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Payment arrangement</DialogTitle>
          <DialogDescription>Every member of the account pays this way unless their own record says otherwise. The change is logged with your reason.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(f);
          }}
        >
          <div>
            <Label htmlFor="ar-arr">Arrangement</Label>
            <select id="ar-arr" className={select} value={f.arrangement} onChange={(e) => setF({ ...f, arrangement: e.target.value as PaymentArrangement })}>
              {PAYMENT_ARRANGEMENTS.map((a) => (
                <option key={a} value={a} disabled={a === "billing" && lockBilling}>
                  {ARRANGEMENT_LABELS[a]}
                  {a === "billing" && lockBilling ? " (super admin only)" : ""}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">{ARRANGEMENT_HINTS[f.arrangement]}</p>
          </div>
          {hasPatientPortion(f.arrangement) ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.allowBillingBalance} onChange={(e) => setF({ ...f, allowBillingBalance: e.target.checked })} />
              What the scheme doesn&apos;t cover may stay on the account
            </label>
          ) : null}
          {leavingBilling ? (
            <p role="status" className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
              {formatKobo(balanceKobo)} is still outstanding. Changing the arrangement doesn&apos;t clear it: it stays on the account until it is paid.
            </p>
          ) : null}
          <div>
            <Label htmlFor="ar-reason">Reason (required)</Label>
            <Input id="ar-reason" className={field} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Employer has agreed to settle monthly" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || unchanged || f.reason.trim().length < 3}>
              {leavingBilling ? "Change anyway" : "Change arrangement"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
