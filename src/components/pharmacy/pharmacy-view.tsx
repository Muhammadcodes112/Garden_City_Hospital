"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowDown, ArrowUp, ClipboardList, Loader2, PackagePlus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/date";
import { formatKobo, parseNairaToKobo } from "@/lib/money";
import { DISPENSE_UNITS, unitLabel, type DispenseUnit } from "@/lib/stock-labels";
import {
  adjustStockAction,
  dispensePrescriptionAction,
  getDrugHistory,
  receiveStockAction,
  saveStockSettings,
  stockTakeAction,
  writeOffAction,
  type PharmacyPageData,
} from "@/lib/actions/pharmacy";
import type { DispenseAllocation, MovementView, StockRow } from "@/lib/stock";
import { useConnection } from "@/components/offline/connection-pill";
import { useStaffId } from "@/components/offline/offline-provider";
import { useOutbox } from "@/hooks/use-outbox";
import { queueDispense } from "@/lib/offline/store";

const MONEY = "font-sans tabular-nums [font-feature-settings:'tnum']";
const QTY = "font-mono tabular-nums";
const select = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
/** Step 54 F: said where a stock control is greyed out with no internet. */
const STOCK_NEEDS_INTERNET = "Needs the internet: stock counts are kept on the server.";

function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}
function daysUntil(day: string): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000);
}
const drugLabel = (r: { name: string; strength: string }) => [r.name, r.strength].filter(Boolean).join(" ");

type Filter = "stocked" | "low" | "expiring" | "out" | "negative" | "unstocked";
type SortKey = "name" | "onHand" | "expiry" | "value";

const FILTERS: { id: Filter; label: string; test: (r: StockRow) => boolean }[] = [
  { id: "stocked", label: "All stocked", test: (r) => r.isStocked },
  { id: "low", label: "Low stock", test: (r) => r.isStocked && r.onHand >= 0 && r.onHand <= r.reorderLevel },
  { id: "expiring", label: "Expiring ≤ 90 days", test: (r) => r.isStocked && r.nearestExpiry !== null && daysUntil(r.nearestExpiry) <= 90 },
  { id: "out", label: "Out of stock", test: (r) => r.isStocked && r.onHand === 0 },
  { id: "negative", label: "Negative", test: (r) => r.isStocked && r.onHand < 0 },
  { id: "unstocked", label: "Not stocked", test: (r) => !r.isStocked },
];

/** startTab, Step 55: the Prescriptions page's "Dispense" opens "dispense" (/pharmacy?tab=dispense). */
export function PharmacyView({ data, startTab = "stock" }: { data: PharmacyPageData; startTab?: "stock" | "dispense" }) {
  const router = useRouter();
  const { rows, alerts, queue, stockTakes, role } = data;
  const isSuper = role === "super_admin";
  const [tab, setTab] = useState<"stock" | "dispense" | "takes">(startTab);
  const [filter, setFilter] = useState<Filter>("stocked");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "name", asc: true });
  const [open, setOpen] = useState<null | { kind: "receive"; drugId?: string } | { kind: "take" } | { kind: "writeoff" } | { kind: "drug"; drugId: string }>(null);
  const offline = useConnection() === "offline";

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, rows.filter(f.test).length])) as Record<Filter, number>, [rows]);
  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => f.test(r) && (!q || drugLabel(r).toLowerCase().includes(q)));
    const dir = sort.asc ? 1 : -1;
    const val = (r: StockRow): number | string =>
      sort.key === "name" ? drugLabel(r).toLowerCase() : sort.key === "onHand" ? r.onHand : sort.key === "value" ? r.valueKobo ?? 0 : r.nearestExpiry ?? "9999-12-31";
    return [...list].sort((a, b) => (val(a) < val(b) ? -dir : val(a) > val(b) ? dir : 0));
  }, [rows, filter, query, sort]);

  function refresh() {
    setOpen(null);
    router.refresh();
  }

  const header = (key: SortKey, label: string, className = "") => (
    <th className={cn("py-2 pr-3 font-bold", className)}>
      <button type="button" className="inline-flex items-center gap-1 uppercase hover:text-foreground" onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }))}>
        {label}
        {sort.key === key ? sort.asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" /> : null}
      </button>
    </th>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-3">
      {/* Step 46: the heading and actions live in the app bar. "Find a drug" stays on the Stock tab it filters. */}
      <PageHeader
        title="Pharmacy stock"
        count={rows.length}
        actions={
          <>
            <Button type="button" size="sm" className="gap-1.5" onClick={() => setOpen({ kind: "receive" })} disabled={offline} title={offline ? STOCK_NEEDS_INTERNET : undefined}>
              <PackagePlus className="h-4 w-4" /> Receive stock
            </Button>
            <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setOpen({ kind: "take" })} disabled={offline} title={offline ? STOCK_NEEDS_INTERNET : undefined}>
              <ClipboardList className="h-4 w-4" /> Stock take
            </Button>
            {isSuper ? (
              <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setOpen({ kind: "writeoff" })} disabled={offline || alerts.expired.length === 0} title={offline ? STOCK_NEEDS_INTERNET : undefined}>
                <Trash2 className="h-4 w-4" /> Write off expired ({alerts.expired.length})
              </Button>
            ) : null}
          </>
        }
      />
      {/* Step 54 F: said in words, not only on hover: a disabled button shows no tooltip. */}
      {offline ? <p className="text-xs text-[#8A5A00] dark:text-amber-300">No internet: receiving stock, stock takes and write-offs wait for it, as stock counts are kept on the server. Dispensing still works.</p> : null}

      {/* Alerts */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Alert tone={alerts.negative.length ? "red" : "plain"} title={`${alerts.negative.length} negative`} onClick={() => setFilter("negative")}>
          {alerts.negative.length ? "Needs reconciliation: more was dispensed than the system holds." : "No negative balances."}
        </Alert>
        <Alert tone={alerts.low.length ? "amber" : "plain"} title={`${alerts.low.length} at or below reorder level`} onClick={() => setFilter("low")}>
          {alerts.low.slice(0, 3).map((l) => l.name).join(", ") || "Nothing to reorder."}
          {alerts.low.length > 3 ? ` +${alerts.low.length - 3} more` : ""}
        </Alert>
        <Alert tone={alerts.expiring[2]!.batches ? "amber" : "plain"} title="Expiring" onClick={() => setFilter("expiring")}>
          {alerts.expiring.map((e) => (
            <span key={e.days} className="block">
              ≤ {e.days} days: {e.batches} batch{e.batches === 1 ? "" : "es"}
              {e.valueKobo !== null ? <span className={MONEY}> · {formatKobo(e.valueKobo)} at risk</span> : null}
            </span>
          ))}
        </Alert>
        <Alert tone={alerts.expired.length ? "red" : "plain"} title={`${alerts.expired.length} expired batch${alerts.expired.length === 1 ? "" : "es"} on the shelf`}>
          {alerts.expired.length
            ? `${alerts.expired.reduce((s, b) => s + b.remaining, 0)} units${alerts.expired[0]!.valueKobo !== null ? `, ${formatKobo(alerts.expired.reduce((s, b) => s + (b.valueKobo ?? 0), 0))} at cost` : ""}. ${isSuper ? "Write them off." : "A super admin writes them off."}`
            : "None."}
        </Alert>
      </div>

      <div className="inline-grid grid-cols-3 gap-1 rounded-md bg-muted p-1" role="tablist">
        {(
          [
            ["stock", "Stock"],
            ["dispense", `To dispense (${queue.length})`],
            ["takes", "Stock takes"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn("h-8 rounded px-4 text-sm font-bold", tab === id ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "stock" ? (
        <section className="rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="h-9 pl-8 text-sm" placeholder="Find a drug" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a drug" />
            </div>
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                aria-pressed={filter === f.id}
                className={cn(
                  "h-9 rounded-md border px-2.5 text-xs font-semibold",
                  filter === f.id ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:text-foreground",
                  f.id === "negative" && counts.negative > 0 && filter !== f.id && "border-rose-400 text-rose-700 dark:text-rose-400",
                )}
              >
                {f.label} <span className="opacity-70">{counts[f.id]}</span>
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] tracking-wide text-muted-foreground">
                  {header("name", "Drug", "pl-3")}
                  <th className="py-2 pr-3 font-bold uppercase">Form</th>
                  {header("onHand", "On hand", "text-right")}
                  <th className="py-2 pr-3 text-right font-bold uppercase">Reorder at</th>
                  {header("expiry", "Nearest expiry")}
                  {header("value", "Value at cost", "text-right")}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted-foreground">
                      Nothing here.
                    </td>
                  </tr>
                ) : (
                  shown.map((r) => {
                    const days = r.nearestExpiry ? daysUntil(r.nearestExpiry) : null;
                    return (
                      <tr key={r.id} className="h-11 cursor-pointer hover:bg-muted/60" onClick={() => setOpen({ kind: "drug", drugId: r.id })}>
                        <td className="max-w-[320px] truncate py-1 pl-3 pr-3 font-semibold text-foreground">
                          {r.name} <span className="font-normal text-muted-foreground">{r.strength}</span>
                        </td>
                        <td className="py-1 pr-3 text-xs capitalize text-muted-foreground">{r.form.replace("_", " ")}</td>
                        <td className="py-1 pr-3 text-right">
                          {!r.isStocked ? (
                            <span className="text-xs text-muted-foreground">not stocked</span>
                          ) : r.onHand < 0 ? (
                            <span className="font-bold text-rose-700 dark:text-rose-400">
                              <span className={QTY}>{r.onHand}</span> <span className="text-[11px]">needs reconciliation</span>
                            </span>
                          ) : (
                            <span className={cn(QTY, "font-bold", r.onHand <= r.reorderLevel && "text-amber-700 dark:text-amber-400")}>
                              {r.onHand} <span className="font-sans text-[11px] font-normal text-muted-foreground">{unitLabel(r.dispenseUnit, r.onHand)}</span>
                            </span>
                          )}
                        </td>
                        <td className={cn(QTY, "py-1 pr-3 text-right text-muted-foreground")}>{r.isStocked ? r.reorderLevel : ""}</td>
                        <td className={cn("py-1 pr-3 text-xs", days !== null && days <= 30 ? "font-bold text-rose-700 dark:text-rose-400" : days !== null && days <= 90 ? "text-amber-700 dark:text-amber-400" : "")}>
                          {r.nearestExpiry ? `${formatDate(r.nearestExpiry)}${days !== null && days <= 90 ? ` (${days}d)` : ""}` : ""}
                        </td>
                        <td className={cn(MONEY, "py-1 pr-3 text-right")}>{r.valueKobo ? formatKobo(r.valueKobo) : ""}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : tab === "dispense" ? (
        <DispenseQueue queue={queue} onDone={() => router.refresh()} />
      ) : (
        <StockTakeHistory takes={stockTakes} />
      )}

      {open?.kind === "receive" ? <ReceiveDialog rows={rows} initialDrugId={open.drugId} onClose={() => setOpen(null)} onDone={refresh} /> : null}
      {open?.kind === "take" ? <StockTakeDialog rows={rows.filter((r) => r.isStocked)} onClose={() => setOpen(null)} onDone={refresh} /> : null}
      {open?.kind === "writeoff" ? <WriteOffDialog expired={alerts.expired} onClose={() => setOpen(null)} onDone={refresh} /> : null}
      {open?.kind === "drug" ? (
        <DrugDialog
          row={rows.find((r) => r.id === open.drugId)!}
          isSuper={isSuper}
          onReceive={() => setOpen({ kind: "receive", drugId: open.drugId })}
          onClose={() => setOpen(null)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}

function Alert({ tone, title, children, onClick }: { tone: "red" | "amber" | "plain"; title: string; children: React.ReactNode; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        "rounded-xl border p-3 text-left text-xs disabled:cursor-default",
        tone === "red" && "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200",
        tone === "amber" && "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200",
        tone === "plain" && "border-border bg-card text-muted-foreground",
      )}
    >
      <span className="mb-0.5 flex items-center gap-1.5 text-sm font-bold">
        {tone !== "plain" ? <AlertTriangle className="h-4 w-4" /> : null}
        {title}
      </span>
      {children}
    </button>
  );
}

function useRun() {
  const [pending, start] = useTransition();
  function run<T extends { success: boolean; error?: string }>(action: () => Promise<T>, ok: (res: T) => void) {
    start(async () => {
      const res = await action();
      if (!res.success) return void toast.error(res.error ?? "Something went wrong");
      ok(res);
    });
  }
  return { pending, run };
}

function ReceiveDialog({ rows, initialDrugId, onClose, onDone }: { rows: StockRow[]; initialDrugId?: string; onClose: () => void; onDone: () => void }) {
  const { pending, run } = useRun();
  const [drugId, setDrugId] = useState(initialDrugId ?? "");
  const [find, setFind] = useState("");
  const drug = rows.find((r) => r.id === drugId);
  const [unit, setUnit] = useState<DispenseUnit | "">(drug?.dispenseUnit ?? "");
  const [packSize, setPackSize] = useState(String(drug?.packSize ?? 1));
  const [f, setF] = useState({ batchNo: "", expiryDate: "", packs: "", unitCost: "", supplier: "", invoiceNo: "" });
  const packs = parseInt(f.packs, 10) || 0;
  const per = parseInt(packSize, 10) || 0;
  const units = packs * per;
  const cost = parseNairaToKobo(f.unitCost);
  const matches = find.trim() ? rows.filter((r) => drugLabel(r).toLowerCase().includes(find.trim().toLowerCase())).slice(0, 8) : [];

  function pick(r: StockRow) {
    setDrugId(r.id);
    setUnit(r.dispenseUnit ?? "");
    setPackSize(String(r.packSize));
    setFind("");
  }

  function submit() {
    if (!drug || !unit) return;
    run(
      async () => {
        // The drug's unit and pack size first, if they are new or changed.
        if (unit !== drug.dispenseUnit || per !== drug.packSize) {
          const s = await saveStockSettings(drug.id, { dispenseUnit: unit, packSize: per, reorderLevel: drug.reorderLevel, isStocked: drug.isStocked });
          if (!s.success) return s;
        }
        return receiveStockAction({
          drugId: drug.id,
          batchNo: f.batchNo,
          expiryDate: f.expiryDate,
          packs,
          unitCostKobo: cost ?? -1,
          supplier: f.supplier,
          invoiceNo: f.invoiceNo,
        });
      },
      (res) => {
        toast.success(`Received ${"units" in res ? res.units : units} ${unitLabel(unit, units)} of ${drugLabel(drug)}`);
        onDone();
      },
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Receive stock</DialogTitle>
          <DialogDescription>Quantity in PACKS; it is converted to the unit dispensed.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {drug ? (
            <p className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm font-semibold">
              {drugLabel(drug)}
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setDrugId("")}>
                change
              </button>
            </p>
          ) : (
            <div className="relative">
              <Input autoFocus placeholder="Find the drug" value={find} onChange={(e) => setFind(e.target.value)} />
              {matches.length ? (
                <ul className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover shadow-md">
                  {matches.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => pick(r)}>
                        {drugLabel(r)} {!r.isStocked ? <span className="text-xs text-muted-foreground">(not stocked yet)</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="rc-unit">Dispensed as</Label>
              <select id="rc-unit" className={select} value={unit} onChange={(e) => setUnit(e.target.value as DispenseUnit)}>
                <option value="">Choose…</option>
                {DISPENSE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="rc-pack">{unit ? `${unitLabel(unit, 2)} per pack` : "Units per pack"}</Label>
              <Input id="rc-pack" inputMode="numeric" className={QTY} value={packSize} onChange={(e) => setPackSize(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div>
              <Label htmlFor="rc-batch">Batch number</Label>
              <Input id="rc-batch" value={f.batchNo} onChange={(e) => setF({ ...f, batchNo: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="rc-exp">Expiry date</Label>
              <Input id="rc-exp" type="date" min={today()} value={f.expiryDate} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="rc-packs">Packs received</Label>
              <Input id="rc-packs" inputMode="numeric" className={QTY} value={f.packs} onChange={(e) => setF({ ...f, packs: e.target.value.replace(/\D/g, "") })} />
            </div>
            <div>
              <Label htmlFor="rc-cost">Cost per {unit || "unit"} (₦)</Label>
              <Input id="rc-cost" inputMode="decimal" className={MONEY} value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} />
            </div>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-sm" aria-live="polite">
            {packs} pack{packs === 1 ? "" : "s"} × {per} = <b className={QTY}>{units}</b> {unit ? unitLabel(unit, units) : "units"}
            {cost !== null && per > 0 ? <span className={MONEY}> · {formatKobo(cost * per)} per pack · {formatKobo(cost * units)} in all</span> : null}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="rc-sup">Supplier</Label>
              <Input id="rc-sup" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="rc-inv">Invoice number</Label>
              <Input id="rc-inv" value={f.invoiceNo} onChange={(e) => setF({ ...f, invoiceNo: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !drug || !unit || units <= 0 || cost === null || !f.batchNo.trim() || !f.expiryDate} className="gap-1.5">
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Receive {units > 0 ? `${units} ${unit ? unitLabel(unit, units) : ""}` : ""}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StockTakeDialog({ rows, onClose, onDone }: { rows: StockRow[]; onClose: () => void; onDone: () => void }) {
  const { pending, run } = useRun();
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [find, setFind] = useState("");
  // The expected figures are fixed as the count starts; the server refuses if stock moves meanwhile.
  const [expected] = useState(() => Object.fromEntries(rows.map((r) => [r.id, r.onHand])) as Record<string, number>);
  const entered = rows.filter((r) => counted[r.id]?.trim());
  const lines = entered.map((r) => ({ r, n: parseInt(counted[r.id]!, 10), variance: parseInt(counted[r.id]!, 10) - expected[r.id]! }));
  const missingReason = lines.some((l) => l.variance !== 0 && (reasons[l.r.id] ?? "").trim().length < 3);
  const visible = find.trim() ? rows.filter((r) => drugLabel(r).toLowerCase().includes(find.trim().toLowerCase())) : rows;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Stock take</DialogTitle>
          <DialogDescription>Type what is physically on the shelf. Each difference posts an adjustment with your reason, and the count is kept on record.</DialogDescription>
        </DialogHeader>
        <Input placeholder="Find a drug" value={find} onChange={(e) => setFind(e.target.value)} className="h-9" />
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-[11px] uppercase text-muted-foreground">
              <th className="py-1.5 pr-2">Drug</th>
              <th className="py-1.5 pr-2 text-right">Expected</th>
              <th className="py-1.5 pr-2 text-right">Counted</th>
              <th className="py-1.5 pr-2 text-right">Variance</th>
              <th className="py-1.5">Reason (for a difference)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {visible.map((r) => {
              const v = counted[r.id]?.trim() ? parseInt(counted[r.id]!, 10) - expected[r.id]! : null;
              return (
                <tr key={r.id} className="h-11">
                  <td className="pr-2">{drugLabel(r)}</td>
                  <td className={cn(QTY, "pr-2 text-right")}>{expected[r.id]}</td>
                  <td className="pr-2 text-right">
                    <Input
                      inputMode="numeric"
                      className={cn(QTY, "ml-auto h-9 w-24 text-right")}
                      value={counted[r.id] ?? ""}
                      onChange={(e) => setCounted({ ...counted, [r.id]: e.target.value.replace(/\D/g, "") })}
                      aria-label={`Counted ${drugLabel(r)}`}
                    />
                  </td>
                  <td className={cn(QTY, "pr-2 text-right font-bold", v !== null && v < 0 && "text-rose-700 dark:text-rose-400", v !== null && v > 0 && "text-emerald-700 dark:text-emerald-400")}>
                    {v === null ? "" : v > 0 ? `+${v}` : v}
                  </td>
                  <td>
                    {v ? (
                      <Input className="h-9" placeholder="e.g. broken bottle; miscount last week" value={reasons[r.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })} />
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Input placeholder="Note for the record (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || lines.length === 0 || missingReason}
            onClick={() =>
              run(
                () =>
                  stockTakeAction({
                    note,
                    counts: lines.map((l) => ({ drugId: l.r.id, expected: expected[l.r.id]!, counted: l.n, reason: reasons[l.r.id] })),
                  }),
                (res) => {
                  toast.success(`Stock take recorded: ${lines.length} drug(s) counted, ${"adjusted" in res ? res.adjusted : 0} adjusted`);
                  onDone();
                },
              )
            }
          >
            Confirm {lines.length} count{lines.length === 1 ? "" : "s"} ({lines.filter((l) => l.variance !== 0).length} difference{lines.filter((l) => l.variance !== 0).length === 1 ? "" : "s"})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WriteOffDialog({ expired, onClose, onDone }: { expired: PharmacyPageData["alerts"]["expired"]; onClose: () => void; onDone: () => void }) {
  const { pending, run } = useRun();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(expired.map((b) => b.batchId)));
  const chosen = expired.filter((b) => picked.has(b.batchId));
  const loss = chosen.reduce((s, b) => s + (b.valueKobo ?? 0), 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Write off expired stock</DialogTitle>
          <DialogDescription>What is left of each selected batch leaves stock as an expiry write-off, valued at what was paid.</DialogDescription>
        </DialogHeader>
        <ul className="max-h-[50dvh] divide-y divide-border overflow-y-auto rounded-md border border-border">
          {expired.map((b) => (
            <li key={b.batchId}>
              <label className="flex items-center gap-3 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={picked.has(b.batchId)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(b.batchId);
                    else next.delete(b.batchId);
                    setPicked(next);
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{b.name}</span>{" "}
                  <span className="text-xs text-muted-foreground">
                    batch {b.batchNo}, expired {formatDate(b.expiryDate)}
                  </span>
                </span>
                <span className={QTY}>{b.remaining}</span>
                <span className={cn(MONEY, "w-24 text-right")}>{formatKobo(b.valueKobo ?? 0)}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="rounded-md bg-rose-50 px-3 py-2 text-sm font-bold text-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
          Loss to write off: <span className={MONEY}>{formatKobo(loss)}</span> ({chosen.reduce((s, b) => s + b.remaining, 0)} units, {chosen.length} batch{chosen.length === 1 ? "" : "es"})
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending || chosen.length === 0}
            onClick={() =>
              run(
                () => writeOffAction(chosen.map((b) => b.batchId)),
                (res) => {
                  toast.success(`Written off: ${"lossKobo" in res ? formatKobo(res.lossKobo) : ""} at cost`);
                  onDone();
                },
              )
            }
          >
            Write off {formatKobo(loss)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DrugDialog({ row, isSuper, onReceive, onClose, onDone }: { row: StockRow; isSuper: boolean; onReceive: () => void; onClose: () => void; onDone: () => void }) {
  const { pending, run } = useRun();
  const offline = useConnection() === "offline";
  const offlineTitle = offline ? STOCK_NEEDS_INTERNET : undefined;
  const [history, setHistory] = useState<MovementView[] | null>(null);
  const [s, setS] = useState({ dispenseUnit: row.dispenseUnit ?? "", packSize: String(row.packSize), reorderLevel: String(row.reorderLevel), isStocked: row.isStocked });
  const [adj, setAdj] = useState({ kind: "adjustment" as "adjustment" | "damage", quantity: "", reason: "" });
  useEffect(() => {
    let cancelled = false;
    getDrugHistory(row.id)
      .then((h) => !cancelled && setHistory(h))
      .catch(() => !cancelled && setHistory([]));
    return () => {
      cancelled = true;
    };
  }, [row.id]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{drugLabel(row)}</DialogTitle>
          <DialogDescription>
            {row.isStocked ? (
              <>
                On hand <b className={QTY}>{row.onHand}</b> {unitLabel(row.dispenseUnit, row.onHand)}
                {row.onHand < 0 ? " — needs reconciliation" : ""}
                {row.valueKobo !== null ? <span className={MONEY}> · {formatKobo(row.valueKobo)} at cost</span> : null}
              </>
            ) : (
              "Not under stock control."
            )}
          </DialogDescription>
        </DialogHeader>

        <section className="space-y-2 rounded-lg border border-border p-3">
          <h3 className="text-sm font-bold">Stock settings</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <Label>Dispensed as</Label>
              <select className={select} value={s.dispenseUnit} onChange={(e) => setS({ ...s, dispenseUnit: e.target.value as DispenseUnit })}>
                <option value="">Choose…</option>
                {DISPENSE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>Per pack</Label>
              <Input inputMode="numeric" className={QTY} value={s.packSize} onChange={(e) => setS({ ...s, packSize: e.target.value.replace(/\D/g, "") })} />
            </div>
            <div>
              <Label>Reorder at</Label>
              <Input inputMode="numeric" className={QTY} value={s.reorderLevel} onChange={(e) => setS({ ...s, reorderLevel: e.target.value.replace(/\D/g, "") })} />
            </div>
            <label className="flex items-end gap-2 pb-2 text-sm">
              <input type="checkbox" checked={s.isStocked} onChange={(e) => setS({ ...s, isStocked: e.target.checked })} /> Stocked
            </label>
          </div>
          {offline ? <p className="text-xs text-[#8A5A00] dark:text-amber-300">{STOCK_NEEDS_INTERNET}</p> : null}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={pending || offline}
              title={offlineTitle}
              onClick={() =>
                run(
                  () =>
                    saveStockSettings(row.id, {
                      dispenseUnit: (s.dispenseUnit || null) as DispenseUnit | null,
                      packSize: parseInt(s.packSize, 10) || 0,
                      reorderLevel: parseInt(s.reorderLevel, 10) || 0,
                      isStocked: s.isStocked,
                    }),
                  () => {
                    toast.success("Saved");
                    onDone();
                  },
                )
              }
            >
              Save settings
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onReceive} disabled={offline} title={offlineTitle}>
              Receive stock
            </Button>
          </div>
        </section>

        {row.batches.length ? (
          <section>
            <h3 className="pb-1 text-sm font-bold">Batches in stock (dispensed soonest-expiry first)</h3>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                {row.batches.map((b) => (
                  <tr key={b.id} className="h-9">
                    <td className="font-mono text-xs">{b.batchNo}</td>
                    <td className="text-xs">expires {formatDate(b.expiryDate)}</td>
                    <td className={cn(QTY, "text-right")}>{b.remaining}</td>
                    <td className={cn(MONEY, "text-right text-xs text-muted-foreground")}>{b.unitCostKobo !== null ? `${formatKobo(b.unitCostKobo)} each` : ""}</td>
                    <td className="text-right text-xs text-muted-foreground">{b.supplier ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        {isSuper && row.isStocked ? (
          <section className="space-y-2 rounded-lg border border-border p-3">
            <h3 className="text-sm font-bold">Adjust (super admin)</h3>
            <div className="grid grid-cols-[140px_110px_1fr_auto] gap-2">
              <select className={select} value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value as "adjustment" | "damage" })}>
                <option value="adjustment">Adjustment</option>
                <option value="damage">Damage</option>
              </select>
              <Input placeholder={adj.kind === "damage" ? "-3" : "+5 or -3"} className={QTY} value={adj.quantity} onChange={(e) => setAdj({ ...adj, quantity: e.target.value.replace(/[^\d-+]/g, "") })} />
              <Input placeholder="Reason (required)" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
              <Button
                type="button"
                size="sm"
                className="h-10"
                disabled={pending || offline || !parseInt(adj.quantity, 10) || adj.reason.trim().length < 3}
                title={offlineTitle}
                onClick={() =>
                  run(
                    () => adjustStockAction({ drugId: row.id, kind: adj.kind, quantity: adj.kind === "damage" ? -Math.abs(parseInt(adj.quantity, 10)) : parseInt(adj.quantity, 10), reason: adj.reason }),
                    () => {
                      toast.success("Adjusted");
                      onDone();
                    },
                  )
                }
              >
                Post
              </Button>
            </div>
          </section>
        ) : null}

        <section>
          <h3 className="pb-1 text-sm font-bold">Movement history</h3>
          {history === null ? (
            <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </p>
          ) : history.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No movements yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase text-muted-foreground">
                  <th className="py-1 pr-2">When</th>
                  <th className="py-1 pr-2">What</th>
                  <th className="py-1 pr-2 text-right">Qty</th>
                  <th className="py-1 pr-2">Batch</th>
                  <th className="py-1 pr-2">Who</th>
                  <th className="py-1">For</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {history.map((m) => (
                  <tr key={m.id} className={cn("align-top", m.voided && "text-muted-foreground line-through")}>
                    <td className="whitespace-nowrap py-1 pr-2 text-xs">{new Date(m.movedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "short", timeStyle: "short" })}</td>
                    <td className="py-1 pr-2 text-xs">
                      {m.kindLabel}
                      {m.voided ? <span className="block no-underline">voided: {m.voidReason}</span> : m.reason ? <span className="block text-muted-foreground">{m.reason}</span> : null}
                    </td>
                    <td className={cn(QTY, "py-1 pr-2 text-right font-bold", m.quantity < 0 ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400")}>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td>
                    <td className="py-1 pr-2 font-mono text-xs">{m.batchNo ?? "—"}</td>
                    <td className="py-1 pr-2 text-xs">{m.movedByName}</td>
                    <td className="py-1 text-xs">
                      {m.patient ?? ""}
                      {m.receiptNo ? <span className="block">Receipt Nº {m.receiptNo}</span> : null}
                      {m.prescriptionId ? <span className="block">Prescription</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

function DispenseQueue({ queue, onDone }: { queue: PharmacyPageData["queue"]; onDone: () => void }) {
  const { pending, run } = useRun();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [used, setUsed] = useState<{ patient: string; allocations: DispenseAllocation[]; warnings: string[] } | null>(null);
  // Step 54 phase 5: handed over with no internet, on this PC until it goes online.
  const offline = useConnection() === "offline";
  const staffId = useStaffId();
  const onPc = (useOutbox(staffId) ?? []).filter((r) => r.type === "dispense");
  const waiting = queue.filter((rx) => !onPc.some((r) => r.record_id === rx.prescriptionId));

  async function dispenseOffline(rx: PharmacyPageData["queue"][number], lines: { drugId: string; name: string; quantity: number }[]) {
    if (!staffId) {
      toast.error("This PC can't save work offline for you. Wait for the internet, or write it down and enter it later.");
      return;
    }
    if (lines.length === 0) {
      toast.error("Enter the quantity handed over for at least one drug");
      return;
    }
    await queueDispense(staffId, rx.prescriptionId, { patientId: rx.patientId, patientName: rx.patientName, hospitalNo: rx.hospitalNo, dispensedAt: new Date().toISOString(), lines });
    toast.success(`Dispensed to ${rx.patientName}. Saved on this PC: it goes online by itself when the internet returns, and the stock is checked then.`, { duration: 10_000 });
  }

  if (waiting.length === 0 && onPc.length === 0 && !used) return <p className="rounded-xl border border-border bg-card py-10 text-center text-sm text-muted-foreground">No completed prescriptions waiting to be dispensed.</p>;
  return (
    <div className="space-y-3">
      {used ? (
        <section className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-900 dark:bg-emerald-950/40">
          <p className="font-bold">Dispensed to {used.patient}. Batches used:</p>
          <ul className="mt-1 space-y-0.5">
            {used.allocations.map((a, i) => (
              <li key={i}>
                <span className={QTY}>{a.quantity}</span> × {a.drugName} — {a.batchNo ? `batch ${a.batchNo}, expires ${formatDate(a.expiryDate)}` : <b className="text-rose-700">no batch in stock (count is now negative)</b>}
              </li>
            ))}
          </ul>
          {used.warnings.map((w) => (
            <p key={w} className="mt-1 font-semibold text-rose-700 dark:text-rose-400">
              {w}
            </p>
          ))}
        </section>
      ) : null}
      {onPc.length ? (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
          <p className="font-bold text-[#8A5A00] dark:text-amber-300">
            Dispensed with no internet, on this PC until it goes online ({onPc.length}). The stock is checked when each arrives.
          </p>
          <ul className="mt-1 space-y-0.5">
            {onPc.map((r) =>
              r.type === "dispense" ? (
                <li key={r.id}>
                  {r.payload.patientName} <span className="font-mono text-xs text-muted-foreground">{r.payload.hospitalNo}</span> ·{" "}
                  {r.payload.lines.map((l) => `${l.quantity} × ${l.name}`).join(", ")}
                  {r.last_error ? <span className="block text-xs text-muted-foreground">{r.last_error}</span> : null}
                </li>
              ) : null,
            )}
          </ul>
        </section>
      ) : null}
      {offline && waiting.length ? (
        <p className="text-xs text-[#8A5A00] dark:text-amber-300">No internet: this list is as it was when this PC last had it. Dispensing still works; the stock counts shown may be out of date.</p>
      ) : null}
      {waiting.map((rx) => (
        <section key={rx.prescriptionId} className="rounded-xl border border-border bg-card p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-bold">
              {rx.patientName} <span className="font-mono text-xs text-muted-foreground">{rx.hospitalNo}</span>
            </p>
            <p className="text-xs text-muted-foreground">completed {new Date(rx.completedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })}</p>
          </div>
          <p className={cn("mt-1 rounded-md px-2 py-1 text-xs font-semibold", rx.allergies ? "bg-rose-500/10 text-rose-800 dark:text-rose-300" : "text-muted-foreground")}>
            Allergies: {rx.allergies || "none recorded"}
          </p>
          {rx.pharmacyNotes ? <p className="mt-1 px-2 text-xs text-[#4A524E]">Note from the doctor: {rx.pharmacyNotes}</p> : null}
          <table className="mt-2 w-full text-sm">
            <tbody className="divide-y divide-border">
              {rx.items.map((i) => {
                const k = `${rx.prescriptionId}:${i.key}`;
                return (
                  <tr key={i.key} className="h-11">
                    <td>
                      {i.name}
                      {i.directions ? <span className="block text-xs text-muted-foreground">{i.directions}</span> : null}
                    </td>
                    <td className="text-xs text-muted-foreground">{i.prescribed ? `prescribed: ${i.prescribed}` : ""}</td>
                    <td className="text-right text-xs">{i.isStocked ? <span className={cn(QTY, (i.onHand ?? 0) <= 0 && "text-rose-700")}>{i.onHand} on hand</span> : <span className="text-muted-foreground">not stocked</span>}</td>
                    <td className="w-28 pl-2 text-right">
                      {i.drugId && i.isStocked ? (
                        <Input
                          inputMode="numeric"
                          className={cn(QTY, "ml-auto h-9 w-20 text-right")}
                          value={qty[k] ?? String(i.quantity || "")}
                          onChange={(e) => setQty({ ...qty, [k]: e.target.value.replace(/\D/g, "") })}
                          aria-label={`Quantity of ${i.name}`}
                        />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-2 flex justify-end">
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => {
                const quantities = rx.items
                  .filter((i) => i.drugId && i.isStocked)
                  .map((i) => ({ drugId: i.drugId!, name: i.name, quantity: parseInt(qty[`${rx.prescriptionId}:${i.key}`] ?? String(i.quantity), 10) || 0 }));
                if (offline) {
                  void dispenseOffline(rx, quantities.filter((q) => q.quantity > 0));
                  return;
                }
                run(
                  () => dispensePrescriptionAction(rx.prescriptionId, quantities),
                  (res) => {
                    if ("allocations" in res) setUsed({ patient: rx.patientName, allocations: res.allocations, warnings: res.warnings });
                    for (const w of "warnings" in res ? res.warnings : []) toast.warning(w, { duration: 12_000 });
                    toast.success(`Dispensed to ${rx.patientName}`);
                    onDone();
                  },
                );
              }}
            >
              Dispense
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

function StockTakeHistory({ takes }: { takes: PharmacyPageData["stockTakes"] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (takes.length === 0) return <p className="rounded-xl border border-border bg-card py-10 text-center text-sm text-muted-foreground">No stock takes yet.</p>;
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
      {takes.map((t) => {
        const off = t.lines.filter((l) => l.variance !== 0);
        return (
          <li key={t.id}>
            <button type="button" className="flex w-full flex-wrap items-baseline justify-between gap-2 px-3 py-2.5 text-left hover:bg-muted/50" onClick={() => setOpenId(openId === t.id ? null : t.id)} aria-expanded={openId === t.id}>
              <span className="text-sm font-semibold">
                {new Date(t.takenAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })} · {t.takenByName}
              </span>
              <span className="text-xs text-muted-foreground">
                {t.lines.length} counted · {off.length} difference{off.length === 1 ? "" : "s"} · net <span className={QTY}>{off.reduce((s, l) => s + l.variance, 0)}</span> units
              </span>
            </button>
            {openId === t.id ? (
              <div className="px-3 pb-3">
                {t.note ? <p className="pb-1 text-xs text-muted-foreground">Note: {t.note}</p> : null}
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground">
                      <th>Drug</th>
                      <th className="text-right">Expected</th>
                      <th className="text-right">Counted</th>
                      <th className="text-right">Variance</th>
                      <th className="pl-3">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.lines.map((l, i) => (
                      <tr key={i} className="h-8">
                        <td>{l.drugName}</td>
                        <td className={cn(QTY, "text-right")}>{l.expected}</td>
                        <td className={cn(QTY, "text-right")}>{l.counted}</td>
                        <td className={cn(QTY, "text-right font-bold", l.variance < 0 && "text-rose-700", l.variance > 0 && "text-emerald-700")}>{l.variance > 0 ? `+${l.variance}` : l.variance}</td>
                        <td className="pl-3 text-xs">{l.reason ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

