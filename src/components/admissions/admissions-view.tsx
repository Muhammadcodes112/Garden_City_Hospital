"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, BedDouble, Loader2, Printer, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/date";
import { formatKobo } from "@/lib/money";
import { WARDS } from "@/lib/validators/patient";
import {
  admitPatientAction,
  approveBillAction,
  dischargeAction,
  prepareBillAction,
  searchPatientsToAdmit,
  type AdmissionsPageData,
  type AdmitCandidate,
} from "@/lib/actions/admissions";
import type { AdmissionBoardRow as AdmissionRow } from "@/lib/actions/admissions";

const field = "mt-1 h-10 text-sm";
const select = "mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

function daysIn(from: string, to = today()): number {
  return Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));
}

export const BILL_STATUS: Record<NonNullable<AdmissionRow["bill"]>["status"], string> = {
  draft: "Draft",
  awaiting_approval: "Awaiting approval",
  approved: "Approved",
  settled: "Settled",
};

export function openBill(billId: string) {
  window.open(`/api/discharge-bills/${billId}?print=1`, "_blank", "noopener");
}

export function AdmissionsView({ data }: { data: AdmissionsPageData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [admitOpen, setAdmitOpen] = useState(false);
  const [prepareFor, setPrepareFor] = useState<AdmissionRow | null>(null);
  const role = data.viewer.role;
  const { canAdmit, canBill, canOpenAccount } = data.viewer;

  function run(action: () => Promise<{ success: true } | { success: false; error: string }>, ok: string) {
    start(async () => {
      const res = await action();
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(ok);
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Wards</p>
          <h1 className="text-2xl font-black tracking-tight text-foreground">Admissions</h1>
          <p className="text-sm text-muted-foreground">
            Charges posted while a patient is in are tied to the stay, and the discharge bill is prepared from them.
            {data.approvalRequired ? " Discharge waits for management to approve the bill." : " Bills are approved as they are prepared (approval gate off)."}
          </p>
        </div>
        {canAdmit ? (
          <Button type="button" className="gap-1.5" onClick={() => setAdmitOpen(true)}>
            <BedDouble className="h-4 w-4" /> Admit a patient
          </Button>
        ) : null}
      </div>

      <section className="rounded-xl border border-border bg-card p-3">
        <h2 className="px-1 pb-2 text-sm font-bold text-foreground">In now ({data.current.length})</h2>
        {data.current.length === 0 ? (
          <p className="px-1 py-6 text-center text-sm text-muted-foreground">No one is admitted.</p>
        ) : (
          <ul className="divide-y divide-border">
            {data.current.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-3">
                <div className="min-w-[220px] flex-1">
                  <p className="text-sm font-bold text-foreground">{a.patientName}</p>
                  <p className="text-xs text-muted-foreground">
                    {canOpenAccount ? (
                      <Link href={`/accounts/${a.accountId}`} className="font-mono underline-offset-2 hover:underline">
                        {a.fileNo}
                      </Link>
                    ) : (
                      <span className="font-mono">{a.fileNo}</span>
                    )}{" "}
                    · {a.ward}
                    {a.bed ? `, bed ${a.bed}` : ""} · in since {formatDate(a.admittedAt)} ({daysIn(a.admittedAt)} day{daysIn(a.admittedAt) === 1 ? "" : "s"}){a.liveTotalKobo !== null ? ` · charges so far ${formatKobo(a.liveTotalKobo)}` : ""}
                  </p>
                  {a.bill ? (
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-foreground">Bill Nº {a.bill.billNo}</span>
                      <span
                        className={cn(
                          "rounded px-1.5 py-px font-bold",
                          a.bill.status === "approved" ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
                        )}
                      >
                        {BILL_STATUS[a.bill.status]}
                      </span>
                      {a.bill.balanceKobo !== null ? <span className="text-muted-foreground">balance {formatKobo(a.bill.balanceKobo)}</span> : null}
                      {a.bill.stale ? (
                        <span className="flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-400">
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Charges changed since this bill: prepare a revised bill
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {canBill && a.bill ? (
                    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => openBill(a.bill!.id)}>
                      <Printer className="h-3.5 w-3.5" /> Print bill
                    </Button>
                  ) : null}
                  {canBill && (!a.bill || a.bill.stale || a.bill.status !== "settled") ? (
                    <Button type="button" variant={a.bill && !a.bill.stale ? "ghost" : "outline"} size="sm" disabled={pending} onClick={() => setPrepareFor(a)}>
                      {a.bill ? "Prepare revised bill" : "Prepare bill"}
                    </Button>
                  ) : null}
                  {role === "super_admin" && a.bill?.status === "awaiting_approval" && !a.bill.stale ? (
                    <Button type="button" size="sm" disabled={pending} onClick={() => run(() => approveBillAction(a.bill!.id), `Bill ${a.bill!.billNo} approved`)}>
                      Approve (MGT)
                    </Button>
                  ) : null}
                  {role === "cashier" && a.bill?.status === "approved" && !a.bill.stale ? (
                    <Button asChild size="sm">
                      <Link href={`/cashier?settleBill=${a.bill.id}`}>Settle at the desk</Link>
                    </Button>
                  ) : null}
                  {canAdmit && a.bill ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      title="Discharge with the balance left on the account, to be settled later"
                      onClick={() => run(() => dischargeAction(a.id), `${a.patientName} discharged`)}
                    >
                      Discharge
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.recent.length ? (
        <section className="rounded-xl border border-border bg-card p-3">
          <h2 className="px-1 pb-2 text-sm font-bold text-foreground">Recently discharged</h2>
          <ul className="divide-y divide-border text-sm">
            {data.recent.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 py-2">
                <span className="min-w-[180px] flex-1 font-semibold text-foreground">{a.patientName}</span>
                <span className="text-xs text-muted-foreground">
                  {a.ward} · {formatDate(a.admittedAt)} – {formatDate(a.dischargedAt)}
                  {a.bill ? ` · bill Nº ${a.bill.billNo}, ${BILL_STATUS[a.bill.status].toLowerCase()}` : ""}
                </span>
                {canBill && a.bill ? (
                  <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => openBill(a.bill!.id)}>
                    <Printer className="h-3.5 w-3.5" /> Bill
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <AdmitDialog open={admitOpen} onClose={() => setAdmitOpen(false)} onDone={() => router.refresh()} />
      <PrepareDialog
        admission={prepareFor}
        onClose={() => setPrepareFor(null)}
        onPrepared={(billId) => {
          setPrepareFor(null);
          router.refresh();
          openBill(billId);
        }}
      />
    </div>
  );
}

function AdmitDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AdmitCandidate[]>([]);
  const [picked, setPicked] = useState<AdmitCandidate | null>(null);
  const [ward, setWard] = useState<string>(WARDS[0]);
  const [bed, setBed] = useState("");
  const [date, setDate] = useState(today());
  const [pending, start] = useTransition();

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const t = setTimeout(() => {
      searchPatientsToAdmit(q)
        .then((rows) => !cancelled && setResults(rows))
        .catch((err) => console.error("Search failed:", err));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  function close() {
    setQuery("");
    setResults([]);
    setPicked(null);
    setBed("");
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Admit a patient</DialogTitle>
          <DialogDescription>Everything charged to them from now until discharge goes on this stay&apos;s bill.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!picked) return;
            start(async () => {
              const res = await admitPatientAction({ patientId: picked.id, ward, bed, admittedAt: date });
              if (!res.success) {
                toast.error(res.error);
                return;
              }
              toast.success(`${picked.name} admitted to ${ward}`);
              close();
              onDone();
            });
          }}
        >
          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <span>
                <span className="font-semibold">{picked.name}</span> <span className="font-mono text-xs text-muted-foreground">{picked.hospitalNumber}</span>
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(null)}>
                Change
              </Button>
            </div>
          ) : (
            <div className="relative">
              <Label htmlFor="ad-q">Patient</Label>
              <Search className="pointer-events-none absolute left-3 top-[34px] h-4 w-4 text-muted-foreground" />
              <Input id="ad-q" className={cn(field, "pl-9")} placeholder="Name or hospital number" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus autoComplete="off" />
              {query.trim().length >= 2 && results.length ? (
                <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
                  {results.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="w-full px-3 py-2 text-left hover:bg-muted" onClick={() => setPicked(r)}>
                        <span className="block text-sm font-semibold">{r.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          <span className="font-mono">{r.hospitalNumber}</span> · {r.age || "—"} · {r.sex || "—"} · {r.status || "—"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label htmlFor="ad-ward">Ward</Label>
              <select id="ad-ward" className={select} value={ward} onChange={(e) => setWard(e.target.value)}>
                {WARDS.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="ad-bed">Bed</Label>
              <Input id="ad-bed" className={field} value={bed} onChange={(e) => setBed(e.target.value)} placeholder="Optional" />
            </div>
          </div>
          <div>
            <Label htmlFor="ad-date">Date of admission</Label>
            <Input id="ad-date" type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!picked || pending} className="gap-1.5">
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Admit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Also used at the Cashier desk (Step 41), where the cashier now prepares the bill. */
export function PrepareDialog({ admission, onClose, onPrepared }: { admission: AdmissionRow | null; onClose: () => void; onPrepared: (billId: string) => void }) {
  const [date, setDate] = useState(today());
  const [pending, start] = useTransition();
  const revised = Boolean(admission?.bill);
  return (
    <Dialog open={Boolean(admission)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{revised ? "Prepare a revised bill" : "Prepare the discharge bill"}</DialogTitle>
          <DialogDescription>
            {admission ? `${admission.patientName}, ${admission.ward}. ` : ""}
            The bill freezes the stay&apos;s charges and deposits as they are now{admission?.liveTotalKobo != null ? ` (${formatKobo(admission.liveTotalKobo)} charged)` : ""}.
            {revised ? ` It supersedes bill Nº ${admission?.bill?.billNo}.` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!admission) return;
            start(async () => {
              const res = await prepareBillAction(admission.id, date);
              if (!res.success) {
                toast.error(res.error);
                return;
              }
              toast.success(`Bill ${res.billNo} prepared`);
              onPrepared(res.billId);
            });
          }}
        >
          <div>
            <Label htmlFor="pb-date">Date of discharge</Label>
            <Input id="pb-date" type="date" className={field} value={date} min={admission?.admittedAt} onChange={(e) => setDate(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending} className="gap-1.5">
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} Prepare and print
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
