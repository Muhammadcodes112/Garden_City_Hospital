import {
  Activity,
  Banknote,
  BedDouble,
  Calendar,
  ClipboardList,
  FileSpreadsheet,
  FlaskConical,
  FolderOpen,
  HeartPulse,
  Landmark,
  LayoutDashboard,
  MessageSquare,
  PackageCheck,
  Pill,
  Settings,
  Syringe,
  Stethoscope,
  Tags,
  TestTubes,
  Wallet,
  Users,
  type LucideIcon,
} from "lucide-react";
import { PERMISSIONS, ROLE_LABELS, type Action, type Role, type StaffRole } from "@/lib/permissions";

export type BadgeKey = "appointments" | "admissions" | "lowStock" | "awaitingFolders";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Who may open the page: mirrors the page's own server guard, so no one is shown a link that 403s. */
  roles: readonly Role[];
  badge?: BadgeKey;
};

export type NavGroup = { label: string | null; superAdminOnly?: boolean; items: readonly NavItem[] };

/** Who sees a link is who may open the page: the same table the page's own guard reads (Step 37). */
const may = (action: Action): readonly Role[] => PERMISSIONS[action];

/** The sidebar (Step 36), filtered by role on the server (src/lib/sidebar.ts). */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    label: null,
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: may("dashboard") },
      { href: "/messages", label: "Messages", icon: MessageSquare, roles: may("messages") },
    ],
  },
  {
    label: "Clinical",
    items: [
      { href: "/doctors-workstation", label: "Doctors' workstation", icon: Stethoscope, roles: may("workstation") },
      { href: "/records", label: "Patient records", icon: FolderOpen, roles: may("clinical.read") },
      { href: "/appointments", label: "Appointments", icon: Calendar, roles: may("appointments.view"), badge: "appointments" },
      { href: "/admissions", label: "Admissions", icon: BedDouble, roles: may("admissions.view"), badge: "admissions" },
      { href: "/vitals", label: "Vitals", icon: HeartPulse, roles: may("ward.rounds") },
      { href: "/medication", label: "Medication", icon: Syringe, roles: may("ward.rounds") },
    ],
  },
  {
    label: "Laboratory",
    items: [
      // Step 59: the lab's working page: waiting, in progress, completed.
      { href: "/lab-requests", label: "Lab requests", icon: FlaskConical, roles: may("lab.work") },
      // Step 60: the priced catalogue (the lab reads it; a super admin edits it).
      { href: "/lab-tests", label: "Tests & prices", icon: TestTubes, roles: may("lab.catalogue") },
    ],
  },
  {
    label: "Front desk",
    items: [
      { href: "/patients", label: "Patients", icon: Users, roles: may("patients.search") },
      { href: "/cashier", label: "Cashier desk", icon: Banknote, roles: may("cashier.desk"), badge: "awaitingFolders" },
      { href: "/billing", label: "Billing", icon: Wallet, roles: may("billing.accounts") },
    ],
  },
  {
    label: "Pharmacy",
    items: [
      // Step 55: the pharmacy's working list, without going through Messages.
      { href: "/prescriptions", label: "Prescriptions", icon: ClipboardList, roles: may("prescriptions.dispensary") },
      { href: "/pharmacy", label: "Dispensary & stock", icon: Pill, roles: may("pharmacy.dispense"), badge: "lowStock" },
      { href: "/inventory", label: "Drug catalogue", icon: PackageCheck, roles: may("stock.view") },
      { href: "/price-list", label: "Price list", icon: Tags, roles: may("priceList.view") },
    ],
  },
  {
    label: "Management",
    superAdminOnly: true,
    items: [
      // The scheme claims report (Step 26): covered receipt lines. Was labelled "Billing" before Step 38.
      { href: "/claims", label: "Claims", icon: FileSpreadsheet, roles: may("management") },
      { href: "/finance", label: "Money", icon: Landmark, roles: may("finance") },
      { href: "/activity", label: "Activity log", icon: Activity, roles: may("management") },
      { href: "/settings", label: "Settings", icon: Settings, roles: may("settings.own") },
    ],
  },
];

/**
 * Step 41: each staff role's tabs, in the order that role works. The same set
 * the permission table gives it (scripts/test-step41.ts fails if they drift);
 * the order is all this adds. A super admin gets every group, in NAV_GROUPS order.
 */
export const ROLE_TABS: Record<Exclude<StaffRole, "super_admin">, readonly string[]> = {
  reception: ["/dashboard", "/patients", "/appointments", "/admissions", "/price-list", "/messages", "/settings"],
  doctor: ["/dashboard", "/doctors-workstation", "/records", "/patients", "/appointments", "/admissions", "/inventory", "/messages", "/settings"],
  laboratory: ["/dashboard", "/lab-requests", "/lab-tests", "/patients", "/messages", "/settings"],
  nurse: ["/dashboard", "/admissions", "/vitals", "/medication", "/records", "/patients", "/messages", "/settings"],
  cashier: ["/dashboard", "/cashier", "/billing", "/price-list", "/patients", "/messages", "/settings"],
  pharmacist: ["/dashboard", "/prescriptions", "/pharmacy", "/inventory", "/price-list", "/messages", "/settings"],
};

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/**
 * The hrefs a role may see, in that role's order. Step 55: the permission
 * table decides WHICH links (each item's roles come from it); ROLE_TABS only
 * orders them, so a tab the table doesn't allow is never shown.
 */
export function navHrefsFor(role: Role): string[] {
  const allowed = NAV_ITEMS.filter((i) => i.roles.includes(role)).map((i) => i.href);
  if (role === "super_admin" || role === "patient") return allowed;
  const order = ROLE_TABS[role];
  return [...order.filter((h) => allowed.includes(h)), ...allowed.filter((h) => !order.includes(h))];
}

export { ROLE_LABELS };
