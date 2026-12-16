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
  Users,
  type LucideIcon,
} from "lucide-react";
import type { Role } from "@/lib/authz";

export type BadgeKey = "appointments" | "admissions" | "lowStock";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Who may open the page: mirrors the page's own server guard, so no one is shown a link that 403s. */
  roles: readonly Role[];
  badge?: BadgeKey;
};

export type NavGroup = { label: string | null; superAdminOnly?: boolean; items: readonly NavItem[] };

const STAFF = ["admin", "super_admin"] as const;
const SUPER = ["super_admin"] as const;

/**
 * The sidebar (Step 36). Cashiers and pharmacists don't get the AppShell at all
 * (their layouts render a plain header for their one area), so their entries
 * here only matter for a super admin; the roles still state who can open each page.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    label: null,
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: STAFF },
      { href: "/messages", label: "Messages", icon: MessageSquare, roles: STAFF },
    ],
  },
  {
    label: "Clinical",
    items: [
      { href: "/records", label: "Records", icon: FolderOpen, roles: STAFF },
      { href: "/doctors-workstation", label: "Doctors' workstation", icon: Stethoscope, roles: STAFF },
      { href: "/appointments", label: "Appointments", icon: Calendar, roles: STAFF, badge: "appointments" },
      { href: "/admissions", label: "Admissions", icon: BedDouble, roles: ["cashier", ...STAFF], badge: "admissions" },
    ],
  },
  {
    label: "Front desk",
    items: [
      { href: "/patients", label: "Patients", icon: Users, roles: STAFF },
      { href: "/cashier", label: "Cashier desk", icon: Banknote, roles: ["cashier", "super_admin"] },
      { href: "/claims", label: "Billing", icon: FileSpreadsheet, roles: SUPER },
    ],
  },
  {
    label: "Pharmacy",
    items: [
      { href: "/pharmacy", label: "Dispensary & stock", icon: Pill, roles: ["pharmacist", "super_admin"], badge: "lowStock" },
      { href: "/inventory", label: "Drug catalogue", icon: PackageCheck, roles: STAFF },
      { href: "/price-list", label: "Price list", icon: Tags, roles: SUPER },
    ],
  },
  {
    label: "Management",
    superAdminOnly: true,
    items: [
      { href: "/finance", label: "Money", icon: Landmark, roles: SUPER },
      { href: "/activity", label: "Activity log", icon: Activity, roles: SUPER },
      { href: "/users", label: "Staff", icon: UserCog, roles: SUPER },
      { href: "/settings", label: "Settings", icon: Settings, roles: SUPER },
    ],
  },
];

/** The hrefs a role may see, in nav order. */
export function navHrefsFor(role: Role): string[] {
  return NAV_GROUPS.flatMap((g) => g.items.filter((i) => i.roles.includes(role)).map((i) => i.href));
}

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super admin",
  admin: "Clinical staff",
  cashier: "Cashier",
  pharmacist: "Pharmacist",
  patient: "Patient",
};
