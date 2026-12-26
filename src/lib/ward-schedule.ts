import { DOSE_SLOTS, type DoseSlot } from "@/lib/validators/medication-chart";

/**
 * Step 41: when the ward gives a dose, and which doses a prescription line
 * calls for. Pure, no database: the nurse's dashboard and the Medication
 * page read it, and scripts/test-step41.ts checks it.
 *
 * The medication chart has four slots a day; these are the clock times the
 * ward gives them at (Lagos time).
 */
export const SLOT_HOURS: Record<DoseSlot, number> = { morning: 8, afternoon: 14, evening: 18, night: 22 };

/** A dose more than this long past its time, and not recorded, is overdue. */
export const DOSE_GRACE_MINUTES = 60;

/**
 * The slots a frequency asks for. "BD" is morning and evening, "TDS" adds
 * the afternoon, "nocte" is night only. PRN and STAT are not on a schedule,
 * so they are never "due". A frequency it can't read gets all four slots, so
 * nothing is silently left off the round.
 */
export function slotsForFrequency(frequency: string): DoseSlot[] {
  const f = frequency.toLowerCase().replace(/[^a-z0-9 ]/g, " ");
  const has = (re: RegExp) => re.test(f);
  if (has(/\b(prn|stat|as needed|when required)\b/)) return [];
  if (has(/\b(qds|qid|6 ?hourly|6 ?hrly|q6h|four times)\b/)) return [...DOSE_SLOTS];
  if (has(/\b(tds|tid|8 ?hourly|8 ?hrly|q8h|three times|thrice)\b/)) return ["morning", "afternoon", "evening"];
  if (has(/\b(bd|bid|12 ?hourly|12 ?hrly|q12h|twice)\b/)) return ["morning", "evening"];
  if (has(/\b(nocte|at night|bedtime)\b/)) return ["night"];
  if (has(/\b(od|once|daily|mane|q24h|24 ?hourly|morning)\b/)) return ["morning"];
  return [...DOSE_SLOTS];
}

/** Minutes past Lagos midnight for a moment (Lagos has no daylight saving: UTC+1 all year). */
export function lagosMinutes(at: Date): number {
  return ((at.getUTCHours() + 1) % 24) * 60 + at.getUTCMinutes();
}

export type DoseState = "given" | "not_given" | "overdue" | "due" | "later";

/**
 * Where a dose stands at `nowMinutes` (Lagos, past midnight). Due: within the
 * hour either side of its time. Overdue: more than the grace period past it.
 */
export function doseState(slot: DoseSlot, recorded: { given: boolean } | undefined, nowMinutes: number): DoseState {
  if (recorded) return recorded.given ? "given" : "not_given";
  const at = SLOT_HOURS[slot] * 60;
  if (nowMinutes > at + DOSE_GRACE_MINUTES) return "overdue";
  if (nowMinutes >= at - 60) return "due";
  return "later";
}

/**
 * The nurse's shift a moment falls in: day 08:00–20:00, night 20:00–08:00
 * (Lagos). Returns when it began, as a UTC Date.
 */
export function shiftStart(at: Date): Date {
  const mins = lagosMinutes(at);
  const startMins = mins >= 8 * 60 && mins < 20 * 60 ? 8 * 60 : 20 * 60;
  const back = (mins - startMins + 1440) % 1440;
  const start = new Date(at.getTime() - back * 60_000);
  start.setUTCSeconds(0, 0);
  return start;
}

/** A temperature as entered ("38.4") is febrile at 38.0 °C or above. */
export function isFebrile(temperature: string | null | undefined): boolean {
  const t = Number(temperature);
  return Number.isFinite(t) && t >= 38;
}
