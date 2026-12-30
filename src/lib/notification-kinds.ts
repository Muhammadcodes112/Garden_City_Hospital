import type { Role } from "@/lib/permissions";

/**
 * Step 57: every kind of notification, who may receive it, and the words
 * Settings uses for it. A kind is only ever delivered to a role listed here
 * (src/lib/notifications.ts checks): that is what keeps anything clinical away
 * from a patient account. A super admin receives every staff kind.
 */
export const NOTIFICATION_KINDS = {
  // Doctor.
  message: { label: "A message", roles: ["doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"] },
  lab_result: { label: "Results are in for a lab request you made", roles: ["doctor"] },
  admission_discharged: { label: "A patient you admitted is discharged", roles: ["doctor"] },
  prescription_dispensed: { label: "A prescription you wrote was dispensed", roles: ["doctor"] },
  // Nurse.
  medication_due: { label: "Medication due on the ward", roles: ["nurse"] },
  observations_overdue: { label: "Observations overdue (no vitals for 6 hours)", roles: ["nurse"] },
  ward_admission: { label: "A new admission to your ward", roles: ["nurse"] },
  // Laboratory (Step 59).
  lab_request_waiting: { label: "A new lab request is waiting", roles: ["laboratory"] },
  // Pharmacy.
  prescription_to_dispense: { label: "A new prescription to dispense", roles: ["pharmacist"] },
  reorder_level: { label: "A drug reaches its reorder level", roles: ["pharmacist"] },
  batch_expiring: { label: "A batch expires within 30 days", roles: ["pharmacist"] },
  // Cashier.
  folder_payment: { label: "A patient is waiting to pay for a folder", roles: ["cashier"] },
  bill_approved: { label: "A discharge bill is approved and ready", roles: ["cashier"] },
  // Reception.
  appointment_booked: { label: "An appointment is booked", roles: ["reception"] },
  appointment_cancelled: { label: "An appointment is cancelled", roles: ["reception"] },
  patient_arrived: { label: "A patient arrives", roles: ["reception"] },
  // Super admin only.
  sync_failed: { label: "Work a PC couldn't send", roles: [] },
  app_error: { label: "A new error in the app", roles: [] },
  role_flagged: { label: "An account's role needs review", roles: [] },
  // Patient: appointments, and nothing clinical.
  patient_appointment: { label: "Your appointment is confirmed, changed or cancelled", roles: ["patient"] },
} as const satisfies Record<string, { label: string; roles: readonly Role[] }>;

export type NotificationKind = keyof typeof NOTIFICATION_KINDS;

/** The kinds a role may receive, in Settings order. */
export function kindsFor(role: Role): NotificationKind[] {
  return (Object.keys(NOTIFICATION_KINDS) as NotificationKind[]).filter((k) => {
    const roles = NOTIFICATION_KINDS[k].roles as readonly Role[];
    return role === "super_admin" ? !roles.includes("patient") : roles.includes(role);
  });
}

export function mayReceive(role: Role, kind: NotificationKind): boolean {
  return kindsFor(role).includes(kind);
}

/** The chime, unless the person chose: off for patients, on for staff. */
export const soundByDefault = (role: Role) => role !== "patient";

/** As the bell and the toasts get them. */
export type NotificationView = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string | null;
  createdAt: string;
  readAt: string | null;
};

export const TEXT_SIZES = { normal: "Normal", large: "Large", larger: "Larger" } as const;
export type TextSize = keyof typeof TEXT_SIZES;
/** Page zoom per choice: most text here is sized in px, which a root font size wouldn't reach. */
export const TEXT_ZOOM: Record<TextSize, number> = { normal: 1, large: 1.1, larger: 1.2 };
