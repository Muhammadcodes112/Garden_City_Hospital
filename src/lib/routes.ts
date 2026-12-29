import type { FormType } from "@/lib/validators/form-data";

export const FORM_ROUTES: Record<FormType, string> = {
  lab: "/lab",
  prescription: "/prescription",
  medical_report: "/medical-report",
};

export const FORM_TYPE_LABELS: Record<FormType, string> = {
  lab: "Lab Request",
  prescription: "Prescription",
  medical_report: "Medical Report",
};

export function formEditHref(type: FormType, recordId: string) {
  return `${FORM_ROUTES[type]}?recordId=${recordId}`;
}

/** Step 54: a new form starts on the PC (src/components/offline/local-form.tsx), so it works with no internet. */
export function formNewHref(type: FormType) {
  return `${FORM_ROUTES[type]}/draft`;
}

export const PAGE_TITLES: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/appointments": "Appointments Day Grid",
  "/messages": "Messages",
  "/patients": "Patients",
  "/records": "Medical Records",
  "/records/trash": "Trash Bin",
  "/lab": "Laboratory Form",
  "/prescription": "Prescription Form",
  "/medical-report": "Medical Report",
  "/admins": "Admin Management",
  "/inventory": "Drug catalogue",
  "/price-list": "Price List",
  "/claims": "Billing",
  "/metrics": "Metrics",
  "/settings": "Settings",
  "/accounts": "Account",
  "/admissions": "Admissions",
  "/vitals": "Vitals",
  "/medication": "Medication",
  "/pharmacy": "Pharmacy",
  "/prescriptions": "Prescriptions",
  "/finance": "Money",
};

export function pageTitleForPath(pathname: string): string {
  const base = pathname.split("?")[0];
  if (PAGE_TITLES[base]) return PAGE_TITLES[base];
  for (const [path, title] of Object.entries(PAGE_TITLES)) {
    if (base.startsWith(`${path}/`)) return title;
  }
  return "Garden City Admin";
}
