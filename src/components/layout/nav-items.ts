import {
  Activity,
  Banknote,
  BedDouble,
  Calendar,
  FileSpreadsheet,
  FolderOpen,
  Landmark,
  LayoutDashboard,
  MessageSquare,
  PackageCheck,
  Pill,
  Settings,
  Stethoscope,
  Tags,
  UserCog,
  Wallet,
  Users,
  type LucideIcon,
} from "lucide-react";
import { PERMISSIONS, ROLE_LABELS, type Action, type Role } from "@/lib/permissions";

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
      { href: "/records", label: "Records", icon: FolderOpen, roles: may("clinical.read") },
      { href: "/doctors-workstation", label: "Doctors' workstation", icon: Stethoscope, roles: may("workstation") },
      { href: "/appointments", label: "Appointments", icon: Calendar, roles: may("appointments.view"), badge: "appointments" },
      { href: "/admissions", label: "Admissions", icon: BedDouble, roles: may("admissions.view"), badge: "admissions" },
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
      { href: "/users", label: "Staff", icon: UserCog, roles: may("management") },
      { href: "/settings", label: "Settings", icon: Settings, roles: may("management") },
    ],
  },
];

/** The hrefs a role may see, in nav order. */
export function navHrefsFor(role: Role): string[] {
  return NAV_GROUPS.flatMap((g) => g.items.filter((i) => i.roles.includes(role)).map((i) => i.href));
}

export { ROLE_LABELS };
