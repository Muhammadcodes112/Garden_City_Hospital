/**
 * The money page's periods (Step 34), in Lagos calendar dates. Presets are
 * whole calendar periods ("this month" is the 1st to the last day), so a
 * custom range over the same dates gives the same figures. Client-safe.
 */

export const PERIOD_PRESETS = ["today", "week", "month", "quarter", "year", "custom"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const PRESET_LABELS: Record<PeriodPreset, string> = {
  today: "Today",
  week: "This week",
  month: "This month",
  quarter: "This quarter",
  year: "This year",
  custom: "Custom range",
};

export type Period = { preset: PeriodPreset; from: string; to: string; label: string };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function utc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}
function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
function monthStart(y: number, m: number): string {
  return iso(new Date(Date.UTC(y, m, 1)));
}
function monthEnd(y: number, m: number): string {
  return iso(new Date(Date.UTC(y, m + 1, 0)));
}

export function lagosTodayIso(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

/** Days in a range, both ends included. */
export function daysIn(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000) + 1;
}

function fmt(day: string): string {
  return utc(day).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}

export function rangeLabel(from: string, to: string): string {
  return from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
}

/** Resolves a preset (or a custom range) to dates. Bad input falls back to this month. */
export function resolvePeriod(preset: string | null | undefined, from?: string | null, to?: string | null, today = lagosTodayIso()): Period {
  const t = utc(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const p = (PERIOD_PRESETS as readonly string[]).includes(preset ?? "") ? (preset as PeriodPreset) : "month";
  let range: { from: string; to: string };
  switch (p) {
    case "today":
      range = { from: today, to: today };
      break;
    case "week": {
      const back = (t.getUTCDay() + 6) % 7; // weeks start on Monday
      range = { from: addDays(today, -back), to: addDays(today, 6 - back) };
      break;
    }
    case "quarter": {
      const q = Math.floor(m / 3) * 3;
      range = { from: monthStart(y, q), to: monthEnd(y, q + 2) };
      break;
    }
    case "year":
      range = { from: `${y}-01-01`, to: `${y}-12-31` };
      break;
    case "custom":
      if (from && to && DATE_ONLY.test(from) && DATE_ONLY.test(to) && from <= to && daysIn(from, to) <= 3660) {
        range = { from, to };
        break;
      }
      return resolvePeriod("month", null, null, today);
    default:
      range = { from: monthStart(y, m), to: monthEnd(y, m) };
  }
  return { preset: p, ...range, label: p === "custom" ? rangeLabel(range.from, range.to) : `${PRESET_LABELS[p]} (${rangeLabel(range.from, range.to)})` };
}

/**
 * The equivalent period just before. Whole calendar months (a month, a
 * quarter, a year, however they were picked) compare with as many whole
 * months before; anything else with as many days before.
 */
export function previousPeriod(p: Period): Period {
  const f = utc(p.from);
  const t = utc(p.to);
  const y = f.getUTCFullYear();
  const m = f.getUTCMonth();
  const wholeMonths = f.getUTCDate() === 1 && p.to === monthEnd(t.getUTCFullYear(), t.getUTCMonth());
  let range: { from: string; to: string };
  if (wholeMonths) {
    const k = (t.getUTCFullYear() - y) * 12 + (t.getUTCMonth() - m) + 1;
    range = { from: monthStart(y, m - k), to: monthEnd(y, m - 1) };
  } else {
    const n = daysIn(p.from, p.to);
    range = { from: addDays(p.from, -n), to: addDays(p.from, -1) };
  }
  return { preset: "custom", ...range, label: rangeLabel(range.from, range.to) };
}

/** Change from the previous period, as a percentage; null when there is nothing to compare with. */
export function percentChange(now: number, before: number): number | null {
  if (before === 0) return now === 0 ? 0 : null;
  return ((now - before) / Math.abs(before)) * 100;
}
