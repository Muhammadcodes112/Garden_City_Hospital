import { ROLE_LABELS, type Role } from "@/lib/permissions";

/**
 * Step 37-fix: "review this role". Flags an account whose role doesn't fit
 * what it has done, with the reason in words. A prompt to a super admin,
 * never a change: nothing here writes anything.
 */

export type RoleSignals = {
  role: Role;
  email: string;
  name: string;
  createdAt: Date;
  /** Clinical forms created (lab requests, prescriptions, reports...), deleted ones left out. */
  forms: number;
  shiftsOpened: number;
  receiptsIssued: number;
  /** Dispensing and stock actions from the activity log. */
  pharmacyActions: number;
  /** The newRole of the last logged role change, if any. */
  lastLoggedRole: string | null;
  lastLoggedAt: Date | null;
};

/** New accounts get this long before "has never done X" counts against them. */
export const GRACE_DAYS = 14;

/** Words in an email or name that say which desk an account belongs to. */
const HINTS: { re: RegExp; role: Role; word: string }[] = [
  { re: /pharm/i, role: "pharmacist", word: "pharmacy" },
  { re: /laborator|\blab\b/i, role: "laboratory", word: "laboratory" },
  { re: /cashier|cash\b|accounts?\b|billing/i, role: "cashier", word: "cashier" },
  { re: /recep|front.?desk/i, role: "reception", word: "reception" },
  { re: /nurse|nursing/i, role: "nurse", word: "nurse" },
];

const STAFF_DESK: Role[] = ["doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"];

export function roleReviewReasons(s: RoleSignals, now = new Date()): string[] {
  if (!STAFF_DESK.includes(s.role)) return [];
  const reasons: string[] = [];
  const label = ROLE_LABELS[s.role];
  const settled = now.getTime() - s.createdAt.getTime() > GRACE_DAYS * 86_400_000;

  const hint = HINTS.find((h) => h.re.test(s.email) || h.re.test(s.name));
  if (hint && hint.role !== s.role) reasons.push(`The email or name says ${hint.word}, but the role is ${label}.`);

  if (s.role === "doctor") {
    if (settled && s.forms === 0) reasons.push("A doctor who has never created a clinical form.");
    if (s.shiftsOpened > 0 || s.receiptsIssued > 0) reasons.push("Has opened cash shifts or issued receipts, which is cashier work.");
    if (s.pharmacyActions > 0) reasons.push("Has dispensed or moved stock, which is pharmacy work.");
  }
  if (s.role === "nurse" && (s.shiftsOpened > 0 || s.receiptsIssued > 0)) reasons.push("Has opened cash shifts or issued receipts, which is cashier work.");
  if (s.role === "cashier" && settled && s.shiftsOpened === 0) reasons.push("A cashier who has never opened a shift.");
  if (s.role === "pharmacist" && settled && s.pharmacyActions === 0) reasons.push("A pharmacy account that has never dispensed or moved stock.");
  if ((s.role === "cashier" || s.role === "pharmacist" || s.role === "reception") && s.forms > 0) {
    reasons.push(`Has created ${s.forms} clinical form${s.forms === 1 ? "" : "s"}, which a ${label.toLowerCase()} account doesn't do.`);
  }

  // Step 37 turned every 'admin' into 'doctor', so a logged 'admin' reads as doctor.
  const logged = s.lastLoggedRole === "admin" ? "doctor" : s.lastLoggedRole;
  if (logged && logged !== s.role && s.lastLoggedAt) {
    const was = ROLE_LABELS[logged as Role] ?? logged;
    reasons.push(`The last recorded role change (${s.lastLoggedAt.toISOString().slice(0, 10)}) made this account ${was}; it is now ${label} with no change on record.`);
  }
  return reasons;
}
