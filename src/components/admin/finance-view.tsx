"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileDown, FileSpreadsheet, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatAmount, parseNairaToKobo } from "@/lib/money";
import { PERIOD_PRESETS, percentChange, type PeriodPreset } from "@/lib/finance-period";
import { EXPENSE_CATEGORIES, EXPENSE_LABELS, type ExpenseCategory } from "@/lib/finance-labels";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS, type PaymentMode } from "@/lib/validators/cashier";
import { recordExpenseAction, voidExpenseAction } from "@/lib/actions/finance";
import type { FinanceReport, Row } from "@/lib/finance";

// The page palette (Step 35).
const GREEN = "#086639";
const BLUE = "#1A5FA8";
const ORANGE = "#C2600C";
const AMBER = "#8A5A00";
const RED = "#B12121";

/** Money in IBM Plex Sans with tabular figures (never Plex Mono: ₦ renders badly in it at display sizes). */
const MONEY = "tabular-nums [font-feature-settings:'tnum']";
const PANEL = "min-w-0 rounded-[10px] border border-[#E3E6E4] bg-white p-4 dark:border-border dark:bg-card";
const LABEL = "text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground";

const CHIPS: Record<PeriodPreset, string> = { today: "Today", week: "Week", month: "Month", quarter: "Quarter", year: "Year", custom: "Custom" };

const REVENUE_NOTE =
  "Revenue is earned when a service is given; cash is what has been paid. A payment onto an account is cash, never revenue again: the charge it settles was the revenue. What has been earned but not yet paid is owed to the hospital.";

/** ₦1,234.00; negatives in brackets: (₦1,234.00). */
function naira(kobo: number): string {
  return kobo < 0 ? `(₦${formatAmount(-kobo)})` : `₦${formatAmount(kobo)}`;
}

/** "▼ 74% on ₦105,215.00": only the arrow and percentage are coloured, red when worse. */
function Change({ now, before, upIsWorse = false }: { now: number; before: number; upIsWorse?: boolean }) {
  const p = percentChange(now, before);
  const prev = <span className={MONEY}>{naira(before)}</span>;
  if (p === null) return <span className="text-xs text-muted-foreground">new · nothing in the previous period</span>;
  if (Math.round(p) === 0) return <span className="text-xs text-muted-foreground">no change on {prev}</span>;
  const worse = p > 0 === upIsWorse;
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground">
      <span className={cn("font-semibold", MONEY)} style={{ color: worse ? RED : GREEN }}>
        {p > 0 ? "▲" : "▼"} {Math.abs(Math.round(p))}%
      </span>{" "}
      on {prev}
    </span>
  );
}

/** A 13px ⓘ whose note shows on hover, or on tap (focus). */
function Info({ text }: { text: string }) {
  return (
    <button type="button" aria-label={text} className="group relative ml-1 inline-flex h-[13px] w-[13px] items-center justify-center rounded-full border border-current align-[-1px] text-[9px] font-bold normal-case leading-none tracking-normal">
      i
      <span
        role="tooltip"
        className="invisible absolute right-0 top-full z-20 mt-1.5 w-60 rounded-md lg:left-1/2 lg:right-auto lg:-translate-x-1/2 bg-[#17201B] p-2.5 text-left text-xs font-normal leading-snug text-white shadow-lg group-hover:visible group-focus:visible"
      >
        {text}
      </span>
    </button>
  );
}

export function FinanceView({ current, previous, generatedAt }: { current: FinanceReport; previous: FinanceReport; generatedAt: string }) {
  const router = useRouter();
  const r = current;
  const h = r.headline;
  const [custom, setCustom] = useState({ from: r.period.from, to: r.period.to });
  const [showCustom, setShowCustom] = useState(r.period.preset === "custom");
  const [expenseOpen, setExpenseOpen] = useState(false);
  const query = r.period.preset === "custom" ? `period=custom&from=${r.period.from}&to=${r.period.to}` : `period=${r.period.preset}`;
  const unpaid = h.revenueKobo - h.cashKobo;
  const owedRows = [
    ["Current", r.receivables.currentKobo, GREEN],
    ["30–59 days", r.receivables.d30Kobo, AMBER],
    ["60–89 days", r.receivables.d60Kobo, ORANGE],
    ["90+ days", r.receivables.d90Kobo, RED],
  ] as const;
  const dm = r.drugMargin;
  const drugsEmpty = dm.revenueKobo === 0 && dm.costKobo === 0 && dm.top.length === 0;

  return (
    <div className="-m-3 min-h-full bg-[#F7F8F7] p-3 font-[family-name:var(--font-plex)] text-[13px] sm:-m-4 sm:p-4 lg:-m-8 lg:p-8 dark:bg-transparent">
      <div className="mx-auto max-w-6xl space-y-3">
        {/* A. Header: one row */}
        <header className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h1 className="text-xl font-bold tracking-tight text-foreground">Money in and out</h1>
              <p className="text-xs text-muted-foreground">
                {r.period.label} · compared with {previous.period.label} · super admin only, every view logged
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {PERIOD_PRESETS.map((p) => {
                const on = p === "custom" ? showCustom || r.period.preset === "custom" : r.period.preset === p && !showCustom;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={on}
                    onClick={() => (p === "custom" ? setShowCustom((v) => !v) : (setShowCustom(false), router.push(`/finance?period=${p}`)))}
                    className={cn(
                      "h-7 rounded-full px-3 text-xs font-semibold",
                      on ? "bg-[#17201B] text-white dark:bg-foreground dark:text-background" : "text-muted-foreground hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10",
                    )}
                  >
                    {CHIPS[p]}
                  </button>
                );
              })}
              <span className="mx-1 h-5 w-px bg-[#E3E6E4] dark:bg-border" aria-hidden />
              <Button asChild variant="outline" size="sm" className="h-7 gap-1 px-2.5 text-xs">
                <a href={`/api/finance/export?${query}`}>
                  <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
                </a>
              </Button>
              <Button asChild variant="outline" size="sm" className="h-7 gap-1 px-2.5 text-xs">
                <a href={`/api/finance/summary?${query}`} target="_blank" rel="noopener">
                  <FileDown className="h-3.5 w-3.5" /> Board PDF
                </a>
              </Button>
            </div>
          </div>
          {showCustom ? (
            <form
              className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground"
              onSubmit={(e) => {
                e.preventDefault();
                router.push(`/finance?period=custom&from=${custom.from}&to=${custom.to}`);
              }}
            >
              <label className="flex items-center gap-1.5">
                From
                <Input type="date" className="h-7 w-[140px] text-xs" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              </label>
              <label className="flex items-center gap-1.5">
                To
                <Input type="date" className="h-7 w-[140px] text-xs" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
              </label>
              <Button type="submit" size="sm" className="h-7 px-3 text-xs" disabled={!custom.from || !custom.to || custom.from > custom.to}>
                Apply
              </Button>
            </form>
          ) : null}
        </header>

        {/* B. Summary: one band, four figures */}
        <section className="grid grid-cols-2 rounded-[10px] border border-[#E3E6E4] bg-white lg:grid-cols-4 dark:border-border dark:bg-card">
          {(
            [
              ["Cash received", h.cashKobo, previous.headline.cashKobo, false, null],
              ["Revenue earned", h.revenueKobo, previous.headline.revenueKobo, false, REVENUE_NOTE],
              ["Expenses", h.expensesKobo, previous.headline.expensesKobo, true, null],
              ["Net", h.netKobo, previous.headline.netKobo, false, null],
            ] as const
          ).map(([title, now, before, upIsWorse, note], i) => (
            <div
              key={title}
              className={cn(
                "min-w-0 px-4 py-3 [&:nth-child(n+3)]:border-t lg:[&:nth-child(n+3)]:border-t-0",
                i % 2 === 1 && "border-l",
                i === 2 && "lg:border-l",
                "border-[#EEF0EF] dark:border-border",
              )}
            >
              <p className={LABEL}>
                {title}
                {note ? <Info text={note} /> : null}
              </p>
              <p className={cn(MONEY, "truncate text-[27px] leading-tight", now === 0 ? "font-normal text-muted-foreground/70" : "font-semibold text-foreground")}>{naira(now)}</p>
              <Change now={now} before={before} upIsWorse={upIsWorse} />
            </div>
          ))}
        </section>

        {/* C. One line, only when some of what was earned is unpaid */}
        {unpaid > 0 ? (
          <p className="px-1 text-[13px] text-muted-foreground">
            <b className={cn(MONEY, "text-foreground")}>{naira(unpaid)}</b> of what was earned this period has not been paid yet — it sits on patient accounts.
          </p>
        ) : null}

        {/* F + E. The chart, and what is owed; the owed panel never stretches to the chart's height */}
        <section className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <InOutChart points={r.series.points} granularity={r.series.granularity} />
          <div className={PANEL}>
            <h2 className="text-sm font-semibold text-foreground">Owed to the hospital</h2>
            <p className="text-xs text-muted-foreground">as at {r.receivables.asOf}</p>
            {r.receivables.totalKobo === 0 ? (
              <p className="mt-3 text-[13px] text-foreground">
                <span style={{ color: GREEN }}>✓</span> Nothing outstanding. Every charge raised has been paid.
              </p>
            ) : (
              <>
                <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-[#EEF0EF]" role="img" aria-label="Ageing of what is owed">
                  {owedRows.map(([label, kobo, color]) =>
                    kobo > 0 ? <span key={label} title={`${label}: ${naira(kobo)}`} style={{ width: `${(kobo / r.receivables.totalKobo) * 100}%`, background: color }} /> : null,
                  )}
                </div>
                <ul className="mt-3 space-y-1.5">
                  {owedRows.map(([label, kobo, color]) => (
                    <li key={label} className="flex items-center gap-2 text-[13px]">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} aria-hidden />
                      <span className="flex-1 text-muted-foreground">{label}</span>
                      <span className={cn(MONEY, kobo === 0 ? "text-muted-foreground/70" : "text-foreground")}>{naira(kobo)}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex items-baseline justify-between border-t border-[#EEF0EF] pt-2.5 dark:border-border">
                  <span className={LABEL}>Total owed</span>
                  <span className={cn(MONEY, "text-[19px] font-semibold text-foreground")}>{naira(r.receivables.totalKobo)}</span>
                </div>
              </>
            )}
          </div>
        </section>

        {/* G. Revenue by category and cash by method */}
        <section className="grid items-start gap-3 lg:grid-cols-2">
          <div className={PANEL}>
            <h2 className="pb-1 text-sm font-semibold text-foreground">Revenue earned by category</h2>
            <RevenueTable rows={r.revenueByCategory} total={h.revenueKobo} />
          </div>
          <div className={PANEL}>
            <h2 className="pb-1 text-sm font-semibold text-foreground">Cash received by method</h2>
            <table className="w-full">
              <thead>
                <tr className={cn(LABEL, "border-b border-[#EEF0EF] text-left dark:border-border")}>
                  <th className="py-[7px] pr-2 font-semibold">Method</th>
                  <th className="py-[7px] pr-2 text-right font-semibold">Receipts</th>
                  <th className="py-[7px] text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {r.cashByMethod.map((x) => (
                  <tr key={x.key} className={cn(x.count === 0 && "text-muted-foreground/70")}>
                    <td className="py-[7px] pr-2">{x.label}</td>
                    <td className={cn(MONEY, "py-[7px] pr-2 text-right")}>{x.count === 0 ? "—" : x.count}</td>
                    <td className={cn(MONEY, "py-[7px] text-right")}>{naira(x.kobo)}</td>
                  </tr>
                ))}
                <tr className="border-t-[1.5px] border-foreground font-bold">
                  <td className="py-[7px] pr-2">Total</td>
                  <td className={cn(MONEY, "py-[7px] pr-2 text-right")}>{r.cashByMethod.reduce((s, x) => s + x.count, 0)}</td>
                  <td className={cn(MONEY, "py-[7px] text-right")}>{naira(h.cashKobo)}</td>
                </tr>
              </tbody>
            </table>
            {r.voided.count > 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <span style={{ color: RED }}>
                  {r.voided.count} voided receipt{r.voided.count === 1 ? "" : "s"}, <span className={MONEY}>{naira(r.voided.kobo)}</span>
                </span>{" "}
                — not counted above.
              </p>
            ) : null}
          </div>
        </section>

        {/* H. Pharmacy margin */}
        <section className={PANEL}>
          <h2 className="text-sm font-semibold text-foreground">Pharmacy margin</h2>
          {drugsEmpty ? (
            <p className="mt-1 text-[13px] text-muted-foreground">No drugs sold or dispensed in this period, so there is no margin to report.</p>
          ) : (
            <>
              <div className="mt-2 grid grid-cols-2 gap-y-3 sm:grid-cols-4">
                {(
                  [
                    ["Drug revenue", naira(dm.revenueKobo), undefined],
                    ["Cost of drugs dispensed", naira(dm.costKobo), undefined],
                    ["Gross margin", naira(dm.marginKobo), dm.marginKobo > 0 ? GREEN : undefined],
                    ["Margin %", dm.marginPct === null ? "—" : `${dm.marginPct.toFixed(1)}%`, undefined],
                  ] as const
                ).map(([label, value, color]) => (
                  <div key={label} className="min-w-0 pr-3">
                    <p className={LABEL}>{label}</p>
                    <p className={cn(MONEY, "truncate text-[19px] font-semibold text-foreground")} style={color ? { color } : undefined}>
                      {value}
                    </p>
                  </div>
                ))}
              </div>
              {dm.unattributedRevenueKobo > 0 || dm.unbatchedUnits > 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {dm.unattributedRevenueKobo > 0 ? `${naira(dm.unattributedRevenueKobo)} of drug revenue isn't tied to one drug (older sales, the generic "Drugs" item). ` : ""}
                  {dm.unbatchedUnits > 0 ? `${dm.unbatchedUnits} unit(s) were dispensed with no batch in stock, so their cost is unknown.` : ""}
                </p>
              ) : null}
              <Table
                className="mt-3"
                head={["Top drugs by margin", "Revenue", "Cost", "Margin"]}
                rows={dm.top.map((d) => [d.name, naira(d.revenueKobo), naira(d.costKobo), naira(d.marginKobo)])}
                empty="No single drug to rank in this period."
              />
            </>
          )}
        </section>

        {/* The detail behind the figures */}
        <h2 className="pt-3 text-sm font-semibold text-foreground">Money in, in detail</h2>
        <section className="grid items-start gap-3 lg:grid-cols-2">
          <Panel title="Cash received by what it paid for">
            <Table head={["Category", "Lines", "Amount"]} rows={r.cashByCategory.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.cashKobo} empty="No cash received in this period." />
          </Panel>
          <Panel title="Cash received by payment arrangement">
            <Table head={["Arrangement", "Receipts", "Amount"]} rows={r.cashByArrangement.filter((x) => x.count > 0).map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.cashKobo} empty="No cash received in this period." />
          </Panel>
          <Panel title="Registration folders (revenue)">
            <Table head={["Folder", "Sold", "Amount"]} rows={r.folders.map((x) => [x.label, String(x.count), naira(x.kobo)])} empty="No folders sold in this period." />
          </Panel>
          <Panel title="By cashier">
            <Table head={["Cashier", "Receipts", "Amount", "Average"]} rows={r.byCashier.map((x) => [x.label, String(x.count), naira(x.kobo), naira(x.averageKobo)])} empty="No receipts in this period." />
          </Panel>
          <Panel title="Consultation revenue by doctor">
            <Table head={["Doctor", "Consultations", "Amount"]} rows={r.consultationByDoctor.map((x) => [x.label, String(x.count), naira(x.kobo)])} empty="No consultations in this period." />
          </Panel>
        </section>

        <div className="flex items-center justify-between pt-3">
          <h2 className="text-sm font-semibold text-foreground">Money out</h2>
          <Button type="button" size="sm" className="h-8 gap-1.5" onClick={() => setExpenseOpen(true)}>
            <Plus className="h-4 w-4" /> Record an expense
          </Button>
        </div>
        {r.expenseList.length === 0 ? (
          <p className={cn(PANEL, "text-muted-foreground")}>No expenses recorded in this period.</p>
        ) : (
          <section className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <Panel title="Expenses by category">
              <Table head={["Category", "Entries", "Amount"]} rows={r.expensesByCategory.map((x) => [x.label, String(x.count), naira(x.kobo)])} total={h.expensesKobo} empty="Every expense in this period was voided." />
            </Panel>
            <Panel title="Expenses in the period">
              <ExpenseList expenses={r.expenseList} />
            </Panel>
          </section>
        )}

        <footer className="pt-2 font-[family-name:var(--font-plex-mono)] text-[11px] text-muted-foreground">Generated {generatedAt} · every view of this page is logged</footer>

        <ExpenseDialog open={expenseOpen} onClose={() => setExpenseOpen(false)} />
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={PANEL}>
      <h3 className="pb-1 text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function Table({ head, rows, total, empty, className }: { head: string[]; rows: string[][]; total?: number; empty: string; className?: string }) {
  if (rows.length === 0) return <p className={cn("text-[13px] text-muted-foreground", className)}>{empty}</p>;
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full">
        <thead>
          <tr className={cn(LABEL, "border-b border-[#EEF0EF] text-left dark:border-border")}>
            {head.map((x, i) => (
              <th key={x} className={cn("py-[7px] pr-2 font-semibold last:pr-0", i > 0 && "text-right")}>
                {x}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j} className={cn("py-[7px] pr-2 last:pr-0", j > 0 && cn(MONEY, "text-right"))}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
          {total !== undefined ? (
            <tr className="border-t-[1.5px] border-foreground font-bold">
              <td className="py-[7px] pr-2">Total</td>
              {head.slice(1, -1).map((x) => (
                <td key={x} />
              ))}
              <td className={cn(MONEY, "py-[7px] text-right")}>{naira(total)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** Revenue by category: a small bar scaled to the largest, the amount, and its share. */
function RevenueTable({ rows, total }: { rows: Row[]; total: number }) {
  const list = rows.filter((x) => x.kobo !== 0).sort((a, b) => b.kobo - a.kobo);
  if (list.length === 0) return <p className="text-[13px] text-muted-foreground">No revenue earned in this period.</p>;
  const max = Math.max(...list.map((x) => x.kobo), 1);
  return (
    <table className="w-full">
      <thead>
        <tr className={cn(LABEL, "border-b border-[#EEF0EF] text-left dark:border-border")}>
          <th className="py-[7px] pr-2 font-semibold">Category</th>
          <th className="py-[7px] pr-2 text-right font-semibold">Amount</th>
          <th className="py-[7px] text-right font-semibold">Share</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
        {list.map((x) => (
          <tr key={x.key}>
            <td className="py-[7px] pr-2">
              <span className="mr-2 inline-block w-12 align-middle" aria-hidden>
                <span className="block h-1.5 rounded-full" style={{ width: `${Math.max(4, (Math.max(0, x.kobo) / max) * 100)}%`, background: BLUE }} />
              </span>
              {x.label}
            </td>
            <td className={cn(MONEY, "py-[7px] pr-2 text-right")}>{naira(x.kobo)}</td>
            <td className={cn(MONEY, "py-[7px] text-right text-muted-foreground")}>{total > 0 ? `${((x.kobo / total) * 100).toFixed(1)}%` : "—"}</td>
          </tr>
        ))}
        <tr className="border-t-[1.5px] border-foreground font-bold">
          <td className="py-[7px] pr-2">Total</td>
          <td className={cn(MONEY, "py-[7px] pr-2 text-right")}>{naira(total)}</td>
          <td className={cn(MONEY, "py-[7px] text-right")}>{total > 0 ? "100.0%" : "—"}</td>
        </tr>
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// The chart: bars split at zero. Laid out in HTML, not a scaled SVG, so text
// stays its real size at every width and nothing is drawn on the plot itself.
// ---------------------------------------------------------------------------

/** A round axis top: 1, 2 or 5 × a power of ten, in naira. */
function niceMax(kobo: number): number {
  const naira = Math.max(1, kobo / 100);
  const p = 10 ** Math.floor(Math.log10(naira));
  const step = [1, 2, 5, 10].find((m) => m * p >= naira)!;
  return step * p * 100;
}

function short(kobo: number): string {
  const v = kobo / 100;
  return v >= 1e6 ? `₦${+(v / 1e6).toFixed(1)}m` : v >= 1e3 ? `₦${+(v / 1e3).toFixed(1)}k` : `₦${v.toFixed(0)}`;
}

/** The point's full date for its tooltip: "Tuesday 9 December 2026", or "December 2026". */
function fullDate(key: string): string {
  const day = key.length === 7 ? `${key}-01` : key;
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", key.length === 7 ? { timeZone: "UTC", month: "long", year: "numeric" } : { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function InOutChart({ points, granularity }: { points: FinanceReport["series"]["points"]; granularity: "day" | "month" }) {
  const maxIn = Math.max(0, ...points.map((p) => p.cashKobo));
  const maxOut = Math.max(0, ...points.map((p) => p.expensesKobo));
  const upMax = maxIn > 0 ? niceMax(maxIn) : 0;
  const downMax = maxOut > 0 ? niceMax(maxOut) : 0;
  // The lower half exists only when something was paid out. Each side is sized to its share of
  // the range, but never so thin that its axis labels would collide.
  const PLOT = downMax > 0 ? 200 : 150;
  const upH = upMax === 0 ? 0 : downMax === 0 ? PLOT : Math.min(PLOT - 32, Math.max(64, Math.round((PLOT * upMax) / (upMax + downMax))));
  const downH = PLOT - upH;
  const upPer = upMax > 0 ? upH / upMax : 0;
  const downPer = downMax > 0 ? downH / downMax : 0;
  const n = points.length;
  const xTicks = n <= 4 ? points.map((_, i) => i) : [...new Set([0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1])];

  return (
    <figure className={PANEL}>
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pb-3">
        <span className="text-sm font-semibold text-foreground">Money in and out, per {granularity}</span>
        <span className="flex gap-3 text-xs text-muted-foreground">
          {maxIn > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: GREEN }} aria-hidden /> Cash in
            </span>
          ) : null}
          {maxOut > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: ORANGE }} aria-hidden /> Paid out
            </span>
          ) : null}
        </span>
      </figcaption>
      {maxIn === 0 && maxOut === 0 ? (
        <p className="text-[13px] text-muted-foreground">No money came in or went out in this period.</p>
      ) : (
        <div className="flex gap-2">
          {/* y labels */}
          <div className="relative w-10 shrink-0 text-right text-[11px] text-muted-foreground" style={{ height: PLOT }} aria-hidden>
            {upMax > 0
              ? [upMax, upMax / 2, 0].map((t) => (
                  <span key={t} className={cn("absolute right-0 -translate-y-1/2", MONEY)} style={{ top: upH - t * upPer }}>
                    {short(t)}
                  </span>
                ))
              : null}
            {downMax > 0 ? (
              <span className={cn("absolute right-0 -translate-y-1/2", MONEY)} style={{ top: PLOT }}>
                ({short(downMax)})
              </span>
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative" style={{ height: PLOT }}>
              {upMax > 0
                ? [upMax, upMax / 2].map((t) => <span key={t} className="absolute inset-x-0 border-t border-[#EEF0EF] dark:border-border" style={{ top: upH - t * upPer }} aria-hidden />)
                : null}
              {downMax > 0 ? <span className="absolute inset-x-0 border-t border-[#EEF0EF] dark:border-border" style={{ top: PLOT - 1 }} aria-hidden /> : null}
              <div className="absolute inset-0 flex" role="img" aria-label={`Cash in${maxOut > 0 ? " and paid out" : ""}, per ${granularity}`}>
                {points.map((p) => (
                  <div
                    key={p.key}
                    className="group relative h-full min-w-0 flex-1"
                    title={`${fullDate(p.key)}\nCash in: ${naira(p.cashKobo)}${maxOut > 0 ? `\nPaid out: ${naira(p.expensesKobo)}` : ""}`}
                  >
                    {p.cashKobo > 0 ? (
                      <span className="absolute inset-x-[15%] rounded-t-[2px] group-hover:opacity-80" style={{ bottom: downH, height: Math.max(1, p.cashKobo * upPer), background: GREEN }} />
                    ) : null}
                    {p.expensesKobo > 0 ? (
                      <span className="absolute inset-x-[15%] rounded-b-[2px] group-hover:opacity-80" style={{ top: upH, height: Math.max(1, p.expensesKobo * downPer), background: ORANGE }} />
                    ) : null}
                  </div>
                ))}
              </div>
              {/* the zero line */}
              <span className="pointer-events-none absolute inset-x-0 border-t border-[#5F6B65]" style={{ top: upH }} aria-hidden />
            </div>
            {/* four x labels: the first and last hug the ends so they never run off the panel */}
            <div className="relative mt-1.5 h-4 text-[11px] text-muted-foreground" aria-hidden>
              {xTicks.map((i, k) => {
                const edge = n > 1 && k === 0 ? "start" : n > 1 && i === n - 1 ? "end" : "mid";
                return (
                  <span
                    key={i}
                    className={cn("absolute whitespace-nowrap", edge === "mid" && "-translate-x-1/2", edge === "end" && "-translate-x-full")}
                    style={{ left: `${(edge === "start" ? i / n : edge === "end" ? (i + 1) / n : (i + 0.5) / n) * 100}%` }}
                  >
                    {points[i]!.label}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </figure>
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
