/**
 * Who may do what (Step 37). The ONE table every check reads: requireCan()
 * and can() in src/lib/authz.ts enforce it, the sidebar and the buttons on a
 * page read it through allows() only to decide what to show. Showing is not
 * access control: the server check is what refuses.
 *
 * No server-only import here, so client components can read it for display.
 */

export const STAFF_ROLES = ["super_admin", "doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
/** "patient" is the patient portal's own account, never staff. */
export type Role = StaffRole | "patient";
export const ROLES: readonly Role[] = [...STAFF_ROLES, "patient"];

const ALL = STAFF_ROLES;
const SUPER = ["super_admin"] as const;

export const PERMISSIONS = {
  dashboard: ALL,
  messages: ALL,
  /** Step 55: any staff member may ASK for a document; canViewForm() below decides by what it is. */
  "documents.open": ALL,

  // Patients. Search returns identity only; the serialiser decides the rest.
  // Step 41: the pharmacy works from the dispensing queue, not the patient list.
  // Step 59: the lab looks patients up too; the serialiser gives it identity (with age and sex) and lab history only.
  "patients.search": ["super_admin", "doctor", "nurse", "laboratory", "reception", "cashier"],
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

  // Step 59: the laboratory.
  /** Open lab requests and their results. Nobody else: not reception, the cashier or the pharmacy. */
  "lab.requests": ["super_admin", "doctor", "nurse", "laboratory"],
  /** The lab's queue: claim, enter results, correct them, raise a walk-in request. */
  "lab.work": ["super_admin", "laboratory"],
  /** Whether a request is paid (a chip, never an amount). */
  "lab.paymentStatus": ["super_admin", "laboratory"],
  // Step 60: the lab's priced catalogue. The lab reads it (it orders from it);
  // only a super admin sets a price, adds or removes a test (user's decision).
  "lab.catalogue": ["super_admin", "laboratory"],
  "lab.catalogue.edit": ["super_admin"],
  // Step 61: the one lab request form (tick tests, see the total, send). A doctor's request is theirs; the lab's its own.
  "lab.order": ["super_admin", "doctor", "laboratory"],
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
  /** Step 57: one's own Settings (profile, password, devices, notifications, text size). Every staff role; patients have theirs at /patient/settings. */
  "settings.own": ALL,
} as const satisfies Record<string, readonly StaffRole[]>;

export type Action = keyof typeof PERMISSIONS;

/**
 * Step 55: who may open a clinical document depends on WHAT THE DOCUMENT IS,
 * not on the page it is reached from. Every way in (the document page, the
 * preview and PDF routes, an attachment in Messages) asks canViewForm(), so
 * they all agree. Sharing a document never widens this.
 */
export type DocumentKind = "lab" | "prescription" | "medical_report" | "discharge_bill";

export const DOCUMENT_VIEWERS = {
  prescription: ["super_admin", "doctor", "nurse", "pharmacist"],
  lab: ["super_admin", "doctor", "nurse", "laboratory"],
  medical_report: ["super_admin", "doctor", "nurse"],
  /** Reception reads it; only the cashier and a super admin change a bill (admissions.billing). */
  discharge_bill: ["super_admin", "doctor", "reception", "cashier"],
} as const satisfies Record<DocumentKind, readonly StaffRole[]>;

/** In a sentence: "This is a medical report", "can open prescriptions only". */
export const DOCUMENT_NOUNS: Record<DocumentKind, { one: string; many: string }> = {
  prescription: { one: "prescription", many: "prescriptions" },
  lab: { one: "lab request", many: "lab requests" },
  medical_report: { one: "medical report", many: "medical reports" },
  discharge_bill: { one: "discharge bill", many: "discharge bills" },
};

/** Roles that see only completed documents of a kind: the pharmacy dispenses what the doctor finished. */
// Step 59: likewise the lab runs a lab request once the doctor has finished it.
const COMPLETED_ONLY: Partial<Record<DocumentKind, readonly StaffRole[]>> = { prescription: ["pharmacist"], lab: ["laboratory"] };

export type DocumentAccess = { ok: true } | { ok: false; reason: string };

function listOf(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The kinds a role may open, in words: "prescriptions", "lab requests and medical reports". */
export function documentsRoleOpens(role: string | null | undefined): string {
  const kinds = (Object.keys(DOCUMENT_VIEWERS) as DocumentKind[]).filter((k) => (DOCUMENT_VIEWERS[k] as readonly string[]).includes(role ?? ""));
  return listOf(kinds.map((k) => DOCUMENT_NOUNS[k].many));
}

/** May this user open this document? Never throws: the reason is shown to them in words. */
export function canViewForm(user: { role?: string | null }, form: { kind: DocumentKind; status?: "draft" | "completed" | string | null }): DocumentAccess {
  const role = user.role ?? "";
  const noun = DOCUMENT_NOUNS[form.kind];
  if (!(DOCUMENT_VIEWERS[form.kind] as readonly string[]).includes(role)) {
    const opens = documentsRoleOpens(role);
    return {
      ok: false,
      reason: `This is a ${noun.one}. ${opens ? `Your role can open ${opens} only.` : "Your role can't open clinical documents."} Ask a super admin if you need this for your work.`,
    };
  }
  if (form.status === "draft" && (COMPLETED_ONLY[form.kind] as readonly string[] | undefined)?.includes(role)) {
    return { ok: false, reason: `This ${noun.one} is still a draft: the doctor hasn't finished it. It opens here once it is completed.` };
  }
  return { ok: true };
}

/** For the sender (Step 55 C): "Pharmacy cannot open a medical report." Null when they can. */
export function cannotOpenWarning(role: string | null | undefined, form: { kind: DocumentKind; status?: string | null }): string | null {
  const access = canViewForm({ role }, form);
  if (access.ok) return null;
  const who = isStaffRole(role) ? ROLE_LABELS[role] : "This person";
  const noun = DOCUMENT_NOUNS[form.kind].one;
  return form.status === "draft" && (DOCUMENT_VIEWERS[form.kind] as readonly string[]).includes(role ?? "")
    ? `${who} cannot open a draft ${noun}. Complete it first.`
    : `${who} cannot open a ${noun}.`;
}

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
  laboratory: "Laboratory",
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
