/**
 * Step 59: words and types shared by the lab's server code and its pages.
 * No server-only import: client components read these.
 */

/** Whether a lab request is paid. Never an amount: the lab sees this chip only. */
export type LabPayment = "paid" | "not_paid" | "on_account" | "scheme";
export type LabPaymentChip = { status: LabPayment; label: string };

// Step 60: the lab's own requests add Drafts and Awaiting payment (a cash patient not yet at the cashier).
export const LAB_TABS = ["drafts", "awaiting_payment", "waiting", "in_progress", "completed"] as const;
export type LabTab = (typeof LAB_TABS)[number];
export const LAB_TAB_LABELS: Record<LabTab, string> = {
  drafts: "Drafts",
  awaiting_payment: "Awaiting payment",
  waiting: "Waiting",
  in_progress: "In progress",
  completed: "Completed",
};

/** Waiting longer than this turns the dashboard figure amber. */
export const LAB_WAIT_WARN_MS = 2 * 60 * 60 * 1000;
/** The Completed tab shows results entered in the last 7 days. */
export const LAB_COMPLETED_DAYS = 7;

export const RAISED_BY_LAB = "Raised by the laboratory: no doctor ordered this test";

export type LabPatient = { id: string; name: string; hospitalNumber: string; age: string; sex: string };

export type LabQueueRow = {
  id: string;
  /** When the doctor completed the request (or the lab raised it). */
  raisedAt: string;
  patient: LabPatient;
  tests: string[];
  indication: string;
  requestedBy: string;
  raisedByLab: boolean;
  claimedBy: string | null;
  claimedAt: string | null;
  resultsAt: string | null;
  payment: LabPaymentChip;
  /** Step 60: a lab-raised request's billing stage; null on a doctor's request. */
  billingStatus: "draft" | "awaiting_payment" | "awaiting_sample" | null;
  /** Waiting longer than 2 hours (worked out on the server when the list was read). */
  late: boolean;
};

/** One line per requested test. Step 51 adds unit, reference range and flag to each line. */
export type LabResultLineView = { testId: string; label: string; value: string };

export type LabResultEntry = {
  id: string;
  results: LabResultLineView[];
  comment: string;
  enteredByName: string;
  enteredAt: string;
  correctsId: string | null;
  correctionReason: string | null;
  /** True for the entry no later correction replaces: the result as it stands. */
  current: boolean;
};

export type LabHistoryItem = {
  id: string;
  raisedAt: string;
  tests: string[];
  indication: string;
  requestedBy: string;
  raisedByLab: boolean;
  results: LabResultEntry[];
};

/** Age as the lab needs it: the recorded age, else worked out from the date of birth. */
export function ageOf(age: string | null | undefined, dob: string | null | undefined, now = new Date()): string {
  if (age && age.trim()) return age.trim();
  if (!dob) return "";
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return "";
  let years = now.getFullYear() - d.getFullYear();
  if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) years--;
  return years >= 0 ? String(years) : "";
}

/** "34 · F", "— · M": the lab's reference ranges differ by both. */
export function ageSex(p: { age: string; sex: string }): string {
  const sex = p.sex ? p.sex.trim().charAt(0).toUpperCase() : "—";
  return `${p.age ? `${p.age}y` : "—"} · ${sex}`;
}
