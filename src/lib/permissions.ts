/**
 * Who may do what (Step 37). The ONE table every check reads: requireCan()
 * and can() in src/lib/authz.ts enforce it, the sidebar and the buttons on a
 * page read it through allows() only to decide what to show. Showing is not
 * access control: the server check is what refuses.
 *
 * No server-only import here, so client components can read it for display.
 */

export const STAFF_ROLES = ["super_admin", "doctor", "nurse", "reception", "cashier", "pharmacist"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
/** "patient" is the patient portal's own account, never staff. */
export type Role = StaffRole | "patient";
export const ROLES: readonly Role[] = [...STAFF_ROLES, "patient"];

const ALL = STAFF_ROLES;
const SUPER = ["super_admin"] as const;

export const PERMISSIONS = {
  dashboard: ALL,
  messages: ALL,

  // Patients. Search returns identity only; the serialiser decides the rest.
  // Step 41: the pharmacy works from the dispensing queue, not the patient list.
  "patients.search": ["super_admin", "doctor", "nurse", "reception", "cashier"],
  "patients.register": ["super_admin", "reception"],
  /** Identity and contact details, next of kin, payment scheme. */
  "patients.editIdentity": ["super_admin", "reception"],
  /** Blood group, genotype, allergies, the case file. */
  "patients.editClinical": ["super_admin", "doctor"],
  "patients.delete": SUPER,
  "patients.export": SUPER,
  "accounts.addMember": ["super_admin", "reception"],

  // The clinical record. A nurse reads all of it: no one is asked to give a
  // drug while the patient's allergies are hidden from them.
  "clinical.read": ["super_admin", "doctor", "nurse"],
  /** Lab requests, prescriptions, medical reports: create, edit, complete, share. */
  "clinical.write": ["super_admin", "doctor"],
  workstation: ["super_admin", "doctor"],
  "records.trash": SUPER,

  "appointments.view": ["super_admin", "doctor", "reception"],
  "appointments.manage": ["super_admin", "doctor", "reception"],

  // Step 41: the cashier prepares discharge bills at the Cashier desk, not on /admissions.
  "admissions.view": ["super_admin", "doctor", "nurse", "reception"],
  /** Admit and discharge: the ward's clinical staff. */
  "admissions.manage": ["super_admin", "doctor", "nurse"],
  /** Prepare, approve and settle the discharge bill. */
  "admissions.billing": ["super_admin", "cashier"],

  "vitals.record": ["super_admin", "doctor", "nurse"],
  /** The ward-wide Vitals and Medication pages (Step 41). */
  "ward.rounds": ["super_admin", "nurse"],
  "medication.administer": ["super_admin", "nurse"],

  // Money. A doctor sees the cover type and an overdue flag, never an amount;
  // reception sees the balance figure, read-only.
  "cashier.desk": ["super_admin", "cashier"],
  /** Post charges, void, reprint: moving money. */
  "billing.ledger": ["super_admin", "cashier"],
  /** Step 42: read a patient's and an account's payments, receipts and running balance. Reception reads; it never writes. */
  "billing.history": ["super_admin", "cashier", "reception"],
  "billing.balance": ["super_admin", "cashier", "reception"],
  "billing.cover": ["super_admin", "cashier", "reception", "doctor"],
  /** The Billing page (Step 38): every account the hospital carries a balance on. */
  "billing.accounts": ["super_admin", "cashier"],
  /** Its summary bar: total owed, patients vs schemes, credits. */
  "billing.summary": SUPER,
  /** Change an account's or a patient's payment arrangement. */
  "billing.arrangement": ["super_admin", "cashier", "reception"],

  // Pharmacy.
  "pharmacy.dispense": ["super_admin", "pharmacist"],
  "stock.view": ["super_admin", "doctor", "pharmacist"],
  "stock.manage": ["super_admin", "pharmacist"],
  /** What the hospital paid for a drug, and what its stock is worth. */
  "stock.costs": ["super_admin", "pharmacist"],
  /** Prescriptions as the pharmacy sees them: drugs, doses, allergies. */
  "prescriptions.dispensary": ["super_admin", "pharmacist"],

  /** Read-only: reception and the cashier quote prices; only a super admin sets them (priceList.edit). */
  "priceList.view": ["super_admin", "reception", "cashier", "pharmacist"],
  "priceList.edit": SUPER,

  finance: SUPER,
  /** Activity log, staff accounts, settings, metrics, claims. */
  management: SUPER,
} as const satisfies Record<string, readonly StaffRole[]>;

export type Action = keyof typeof PERMISSIONS;

/** For display only (what to show). Enforcement is requireCan()/can() in authz.ts. */
export function allows(role: string | null | undefined, action: Action): boolean {
  return !!role && (PERMISSIONS[action] as readonly string[]).includes(role);
}

export function isStaffRole(role: string | null | undefined): role is StaffRole {
  return !!role && (STAFF_ROLES as readonly string[]).includes(role);
}

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super admin",
  doctor: "Doctor",
  nurse: "Nurse",
  reception: "Reception",
  cashier: "Cashier",
  pharmacist: "Pharmacy",
  patient: "Patient",
};

/** Where each role lands after signing in. */
export function homeFor(role: string | null | undefined): string {
  if (role === "patient" || !role) return "/patient";
  return "/dashboard";
}
