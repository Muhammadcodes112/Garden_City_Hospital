"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, FileDown, FileSpreadsheet, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatAmount, parseNairaToKobo } from "@/lib/money";
import { PERIOD_PRESETS, PRESET_LABELS, percentChange } from "@/lib/finance-period";
import { EXPENSE_CATEGORIES, EXPENSE_LABELS, type ExpenseCategory } from "@/lib/finance-labels";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS, type PaymentMode } from "@/lib/validators/cashier";
import { recordExpenseAction, voidExpenseAction } from "@/lib/actions/finance";
import type { FinanceReport, Row } from "@/lib/finance";

// The three chart colours, as specified. They pass the palette checks on a light surface
// only, so the chart panels stay light in dark mode too.
const GREEN = "#086639";
const BLUE = "#1A5FA8";
const ORANGE = "#C2600C";

/** Money in IBM Plex Sans with tabular figures (the page's font variable is set by the route). */
const MONEY = "font-[family-name:var(--font-plex)] tabular-nums [font-feature-settings:'tnum']";

/** ₦1,234.00; negatives in brackets: (₦1,234.00). */
function naira(kobo: number): string {
  return kobo < 0 ? `(₦${formatAmount(-kobo)})` : `₦${formatAmount(kobo)}`;
}

function Change({ now, before }: { now: number; before: number }) {
  const p = percentChange(now, before);
  return (
    <span className="text-xs text-muted-foreground">
      previous <span className={MONEY}>{naira(before)}</span>
      {" · "}
      {p === null ? "new" : `${p >= 0 ? "+" : "−"}${Math.abs(p).toFixed(1)}%`}
    </span>
  );
}

export function FinanceView({ current, previous }: { current: FinanceReport; previous: FinanceReport }) {
  const router = useRouter();
  const r = current;
  const h = r.headline;
  const [custom, setCustom] = useState({ from: r.period.from, to: r.period.to });
  const [expenseOpen, setExpenseOpen] = useState(false);
  const query = r.period.preset === "custom" ? `period=custom&from=${r.period.from}&to=${r.period.to}` : `period=${r.period.preset}`;
  const prevOf = (rows: Row[], key: string) => rows.find((x) => x.key === key)?.kobo ?? 0;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Management · super admin only · every view is logged</span>
          <h1 className="text-2xl font-black tracking-tight text-foreground">Money in and out</h1>
          <p className="text-sm text-muted-foreground">
            {r.period.label} · compared with {previous.period.label}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-1.5">
            <a href={`/api/finance/export?${query}`}>
              <FileSpreadsheet className="h-4 w-4" /> Excel
            </a>
          </Button>
          <Button asChild variant="outline" className="gap-1.5">
            <a href={`/api/finance/summary?${query}`} target="_blank" rel="noopener">
              <FileDown className="h-4 w-4" /> Board summary (PDF)
            </a>
          </Button>
        </div>
      </div>

      {/* Period filter */}
      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border bg-card p-2">
        {PERIOD_PRESETS.filter((p) => p !== "custom").map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => router.push(`/finance?period=${p}`)}
            aria-pressed={r.period.preset === p}
            className={cn(
              "h-9 rounded-md border px-3 text-sm font-semibold",
              r.period.preset === p ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {PRESET_LABELS[p]}
          </button>
        ))}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(`/finance?period=custom&from=${custom.from}&to=${custom.to}`);
          }}
        >
          <label className="text-xs font-semibold text-muted-foreground">
            From
            <Input type="date" className="h-9 w-[150px]" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
          </label>
          <label className="text-xs font-semibold text-muted-foreground">
            To
            <Input type="date" className="h-9 w-[150px]" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </label>
          <Button type="submit" variant={r.period.preset === "custom" ? "default" : "outline"} className="h-9" disabled={!custom.from || !custom.to || custom.from > custom.to}>
            Custom range
          </Button>
        </form>
      </div>

      {/* The four figures */}
      <section className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(
          [
            ["Cash received", "Money that actually arrived (receipts)", h.cashKobo, previous.headline.cashKobo],
            ["Revenue earned", "Services rendered, paid or not", h.revenueKobo, previous.headline.revenueKobo],
            ["Expenses", "Money paid out", h.expensesKobo, previous.headline.expensesKobo],
            ["Net", "Cash received − expenses", h.netKobo, previous.headline.netKobo],
          ] as const
        ).map(([title, hint, now, before]) => (
          <div key={title} className="rounded-xl border border-border bg-card p-4">
            <p className="text-sm font-bold text-foreground">{title}</p>
            <p className="text-[11px] text-muted-foreground">{hint}</p>
            <p className={cn(MONEY, "mt-1 text-3xl font-bold leading-tight", now < 0 && "text-rose-700 dark:text-rose-400")}>{naira(now)}</p>
            <Change now={now} before={before} />
          </div>
        ))}
      </section>
      <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
        <b>Cash received and revenue earned are different numbers.</b> Revenue is earned when a service is given; cash is what has been paid. A payment onto an account is
        cash, never revenue again: the charge it settles was the revenue. What has been earned but not yet paid is owed to the hospital, below.
      </p>

      {/* Receivables */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-bold">Owed to the hospital, as at {r.receivables.asOf}</h2>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {(
            [
              ["Current", r.receivables.currentKobo],
              ["30–59 days", r.receivables.d30Kobo],
              ["60–89 days", r.receivables.d60Kobo],
              ["90+ days", r.receivables.d90Kobo],
              ["Total", r.receivables.totalKobo],
            ] as const
          ).map(([label, kobo]) => (
            <div key={label} className={cn("rounded-lg bg-muted/50 p-2.5", label === "Total" && "bg-foreground text-background")}>
              <p className="text-[11px] font-bold uppercase tracking-wide opacity-70">{label}</p>
              <p className={cn(MONEY, "text-lg font-bold")}>{naira(kobo)}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Charts: always on a light surface (the specified colours fail on the dark one) */}
      <section className="grid gap-3 lg:grid-cols-2">
        <ChartCard title={`Cash received per ${r.series.granularity}`}>
          <Lines series={[{ name: "Cash received", color: GREEN, values: r.series.points.map((p) => p.cashKobo) }]} labels={r.series.points.map((p) => p.label)} />
        </ChartCard>
        <ChartCard title="Revenue earned by category">
          <Bars rows={r.revenueByCategory} color={BLUE} />
        </ChartCard>
        <ChartCard title={`Cash in and expenses per ${r.series.granularity}`} className="lg:col-span-2">
          <Lines
            series={[
              { name: "Cash received", color: GREEN, values: r.series.points.map((p) => p.cashKobo) },
              { name: "Expenses", color: ORANGE, values: r.series.points.map((p) => p.expensesKobo) },
            ]}
            labels={r.series.points.map((p) => p.label)}
          />
        </ChartCard>
      </section>

      {/* Drug margin */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-bold">Drug margin</h2>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Drug revenue" kobo={r.drugMargin.revenueKobo} />
          <Figure label="Cost of drugs dispensed" kobo={r.drugMargin.costKobo} />
          <Figure label="Gross margin" kobo={r.drugMargin.marginKobo} />
          <div className="rounded-lg bg-muted/50 p-2.5">
            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Margin %</p>
            <p className={cn(MONEY, "text-lg font-bold")}>{r.drugMargin.marginPct === null ? "—" : `${r.drugMargin.marginPct.toFixed(1)}%`}</p>
          </div>
        </div>
        {r.drugMargin.unattributedRevenueKobo > 0 || r.drugMargin.unbatchedUnits > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {r.drugMargin.unattributedRevenueKobo > 0 ? `${naira(r.drugMargin.unattributedRevenueKobo)} of drug revenue isn't tied to one drug (older sales, the generic "Drugs" item). ` : ""}
            {r.drugMargin.unbatchedUnits > 0 ? `${r.drugMargin.unbatchedUnits} unit(s) were dispensed with no batch in stock, so their cost is unknown.` : ""}
          </p>
        ) : null}
        <Table
          className="mt-3"
          head={["Top drugs by margin", "Revenue", "Cost", "Margin"]}
          rows={r.drugMargin.top.map((d) => [d.name, naira(d.revenueKobo), naira(d.costKobo), naira(d.marginKobo)])}
          empty="No drugs sold or dispensed in this period."
        />
      </section>

      {/* Money in */}
      <h2 className="pt-2 text-lg font-bold">Money in</h2>
      <section className="grid gap-3 lg:grid-cols-2">
        <Panel title="Cash received by method">
          <Table head={["Method", "Receipts", "Amount"]} rows={r.cashByMethod.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.cashKobo} />
          <p className="mt-2 flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Voided receipts: {r.voided.count}, <span className={MONEY}>{naira(r.voided.kobo)}</span>
            <span className="font-normal">(not counted above)</span>
          </p>
        </Panel>
        <Panel title="Cash received by what it paid for">
          <Table head={["Category", "Lines", "Amount"]} rows={r.cashByCategory.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.cashKobo} />
        </Panel>
        <Panel title="Revenue earned by category">
          <Table
            head={["Category", "Amount", "Previous"]}
            rows={r.revenueByCategory.map((x) => [x.label, naira(x.kobo), naira(prevOf(previous.revenueByCategory, x.key))])}
            total={h.revenueKobo}
          />
        </Panel>
        <Panel title="Registration folders (revenue)">
          <Table head={["Folder", "Sold", "Amount"]} rows={r.folders.map((x) => [x.label, String(x.count), naira(x.kobo)])} empty="No folders sold." />
        </Panel>
        <Panel title="Cash received by payment arrangement">
          <Table head={["Arrangement", "Receipts", "Amount"]} rows={r.cashByArrangement.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.cashKobo} />
        </Panel>
        <Panel title="By cashier">
          <Table head={["Cashier", "Receipts", "Amount", "Average"]} rows={r.byCashier.map((x) => [x.label, String(x.count), naira(x.kobo), naira(x.averageKobo)])} empty="No receipts." />
        </Panel>
        <Panel title="Consultation revenue by doctor">
          <Table head={["Doctor", "Consultations", "Amount"]} rows={r.consultationByDoctor.map((x) => [x.label, String(x.count), naira(x.kobo)])} empty="No consultations." />
        </Panel>
      </section>

      {/* Money out */}
      <div className="flex items-end justify-between pt-2">
        <h2 className="text-lg font-bold">Money out</h2>
        <Button type="button" className="gap-1.5" onClick={() => setExpenseOpen(true)}>
          <Plus className="h-4 w-4" /> Record an expense
        </Button>
      </div>
      <section className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Panel title="Expenses by category">
          <Table head={["Category", "Entries", "Amount"]} rows={r.expensesByCategory.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.expensesKobo} empty="No expenses." />
        </Panel>
        <Panel title="Expenses in the period">
          <ExpenseList expenses={r.expenseList} />
        </Panel>
      </section>

      <ExpenseDialog open={expenseOpen} onClose={() => setExpenseOpen(false)} />
    </div>
  );
}

function Figure({ label, kobo }: { label: string; kobo: number }) {
  return (
    <div className="rounded-lg bg-muted/50 p-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn(MONEY, "text-lg font-bold", kobo < 0 && "text-rose-700 dark:text-rose-400")}>{naira(kobo)}</p>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card p-3">
      <h3 className="pb-1 text-sm font-bold">{title}</h3>
      {children}
    </div>
  );
}

function Table({ head, rows, total, empty = "Nothing in this period.", className }: { head: string[]; rows: string[][]; total?: number; empty?: string; className?: string }) {
  if (rows.length === 0) return <p className={cn("py-3 text-sm text-muted-foreground", className)}>{empty}</p>;
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            {head.map((x, i) => (
              <th key={x} className={cn("py-1.5 pr-2 font-bold", i > 0 && "text-right")}>
                {x}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j} className={cn("py-1.5 pr-2", j > 0 && cn(MONEY, "text-right"))}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
          {total !== undefined ? (
            <tr className="border-t-2 border-foreground font-bold">
              <td className="py-1.5 pr-2">Total</td>
              {head.slice(1, -1).map((x) => (
                <td key={x} />
              ))}
              <td className={cn(MONEY, "py-1.5 pr-2 text-right")}>{naira(total)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Charts: plain SVG, one y-axis each, hover titles on every mark
// ---------------------------------------------------------------------------

function ChartCard({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <figure className={cn("min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-slate-900", className)}>
      <figcaption className="pb-2 text-sm font-bold">{title}</figcaption>
      {children}
    </figure>
  );
}

/** A round axis top: 1, 2 or 5 × a power of ten, in naira. */
function niceMax(kobo: number): number {
  const naira = Math.max(1, kobo / 100);
  const p = 10 ** Math.floor(Math.log10(naira));
  const step = [1, 2, 5, 10].find((m) => m * p >= naira)!;
  return step * p * 100;
}

function short(kobo: number): string {
  const v = kobo / 100;
  return v >= 1e6 ? `₦${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}m` : v >= 1e3 ? `₦${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}k` : `₦${v.toFixed(0)}`;
}

function Lines({ series, labels }: { series: { name: string; color: string; values: number[] }[]; labels: string[] }) {
  const W = 640;
  const H = 220;
  const pad = { l: 48, r: 92, t: 8, b: 24 };
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const n = labels.length;
  const x = (i: number) => pad.l + (n <= 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (n - 1));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const xTicks = n <= 1 ? [0] : [0, Math.floor((n - 1) / 2), n - 1];
  return (
    <div>
      {series.length > 1 ? (
        <div className="mb-1 flex gap-4 text-xs text-slate-700">
          {series.map((s) => (
            <span key={s.name} className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded" style={{ background: s.color }} aria-hidden /> {s.name}
            </span>
          ))}
        </div>
      ) : null}
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={series.map((s) => s.name).join(" and ")}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e2e8f0" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#64748b">
              {short(t)}
            </text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="11" fill="#64748b">
            {labels[i]}
          </text>
        ))}
        {series.map((s) => (
          <g key={s.name}>
            <polyline fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {s.values.map((v, i) => (
              <circle key={i} cx={x(i)} cy={y(v)} r={n > 40 ? 2 : 4} fill={s.color} stroke="#fff" strokeWidth="2">
                <title>{`${labels[i]} · ${s.name}: ${naira(v)}`}</title>
              </circle>
            ))}
            {/* Direct label at the line's end: identity never by colour alone. */}
            <text x={x(n - 1) + 8} y={y(s.values[n - 1] ?? 0) + 4} fontSize="11" fill="#0f172a">
              {s.name}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function Bars({ rows, color }: { rows: Row[]; color: string }) {
  if (rows.length === 0) return <p className="py-8 text-center text-sm text-slate-500">No revenue in this period.</p>;
  const max = Math.max(...rows.map((r) => r.kobo), 1);
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[130px_minmax(0,1fr)_auto] items-center gap-2 text-xs" title={`${r.label}: ${naira(r.kobo)}`}>
          <span className="truncate text-slate-700">{r.label}</span>
          <span className="h-3.5 rounded-r" style={{ width: `${Math.max(1, (r.kobo / max) * 100)}%`, background: color }} aria-hidden />
          <span className={cn(MONEY, "text-slate-900")}>{naira(r.kobo)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

function ExpenseList({ expenses }: { expenses: FinanceReport["expenseList"] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [voiding, setVoiding] = useState<{ id: string; reason: string } | null>(null);
  if (expenses.length === 0) return <p className="py-3 text-sm text-muted-foreground">No expenses in this period.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="py-1.5 pr-2">Date</th>
            <th className="py-1.5 pr-2">Category</th>
            <th className="py-1.5 pr-2">Description</th>
            <th className="py-1.5 pr-2 text-right">Amount</th>
            <th />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {expenses.map((e) => (
            <tr key={e.id} className={cn("align-top", e.voided && "text-muted-foreground")}>
              <td className="whitespace-nowrap py-1.5 pr-2 text-xs">{e.date}</td>
              <td className="py-1.5 pr-2 text-xs">{EXPENSE_LABELS[e.category]}</td>
              <td className="py-1.5 pr-2">
                <span className={cn(e.voided && "line-through")}>{e.description}</span>
                <span className="block text-[11px] text-muted-foreground">{[e.payee, e.method ? PAYMENT_MODE_LABELS[e.method] : null, e.reference, e.fromStock ? "from a stock delivery" : null].filter(Boolean).join(" · ")}</span>
                {e.voided ? <span className="block text-xs font-semibold text-rose-700">Voided: {e.voidReason}</span> : null}
              </td>
              <td className={cn(MONEY, "py-1.5 pr-2 text-right", e.voided && "line-through")}>{naira(e.kobo)}</td>
              <td className="py-1.5 text-right">
                {e.voided ? null : voiding?.id === e.id ? (
                  <span className="flex gap-1">
                    <Input className="h-8 w-40 text-xs" placeholder="Reason" value={voiding.reason} onChange={(ev) => setVoiding({ id: e.id, reason: ev.target.value })} autoFocus />
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      className="h-8"
                      disabled={pending || voiding.reason.trim().length < 3}
                      onClick={() =>
                        start(async () => {
                          const res = await voidExpenseAction(e.id, voiding.reason);
                          if (!res.success) return void toast.error(res.error);
                          setVoiding(null);
                          router.refresh();
                        })
                      }
                    >
                      Void
                    </Button>
                  </span>
                ) : (
                  <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-rose-700" onClick={() => setVoiding({ id: e.id, reason: "" })}>
                    Void
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExpenseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const blank = () => ({
    expenseDate: new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" }),
    category: "diesel" as ExpenseCategory,
    description: "",
    amount: "",
    payee: "",
    paymentMethod: "" as PaymentMode | "",
    reference: "",
  });
  const [f, setF] = useState(blank);
  const kobo = parseNairaToKobo(f.amount);
  const select = "mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setF(blank()) : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Record an expense</DialogTitle>
          <DialogDescription>Kept for good: a mistake is voided with a reason, never edited. Drug purchases come in automatically when the pharmacy receives stock.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await recordExpenseAction({
                expenseDate: f.expenseDate,
                category: f.category,
                description: f.description,
                amountKobo: kobo ?? 0,
                payee: f.payee,
                paymentMethod: f.paymentMethod || null,
                reference: f.reference,
              });
              if (!res.success) return void toast.error(res.error);
              toast.success("Expense recorded");
              onClose();
              router.refresh();
            });
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="ex-date">Date</Label>
              <Input id="ex-date" type="date" className="mt-1" value={f.expenseDate} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="ex-cat">Category</Label>
              <select id="ex-cat" className={select} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as ExpenseCategory })}>
                {EXPENSE_CATEGORIES.filter((c) => c !== "drug_purchase").map((c) => (
                  <option key={c} value={c}>
                    {EXPENSE_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="ex-desc">Description</Label>
            <Input id="ex-desc" className="mt-1" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. 200 litres of diesel for the generator" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="ex-amt">Amount (₦)</Label>
              <Input id="ex-amt" inputMode="decimal" className={cn("mt-1", MONEY)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="ex-method">Paid by</Label>
              <select id="ex-method" className={select} value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value as PaymentMode | "" })}>
                <option value="">—</option>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="ex-payee">Payee</Label>
              <Input id="ex-payee" className="mt-1" value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="ex-ref">Reference</Label>
              <Input id="ex-ref" className="mt-1" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !f.description.trim() || !kobo}>
              Record {kobo ? naira(kobo) : ""}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
