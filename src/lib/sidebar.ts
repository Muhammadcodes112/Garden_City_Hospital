import "server-only";
import { and, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { admissions, appointments } from "@/db/schema";
import type { Role } from "@/lib/authz";
import { lagosToday } from "@/lib/accounts";
import { lowStockCount } from "@/lib/stock";
import { awaitingFolderCount } from "@/lib/registration";
import { navHrefsFor, type BadgeKey } from "@/components/layout/nav-items";
import { getPreferences } from "@/lib/preferences";
import type { TextSize } from "@/lib/notification-kinds";

/** userId (Step 54): whose unsynced work on this PC the app bar counts and sends. */
export type SidebarData = {
  userId: string;
  role: Role;
  hrefs: string[];
  badges: Partial<Record<BadgeKey, number>>;
  /** Step 57: the person's own settings the shell applies (the chime, text size). */
  prefs: { sound: boolean; textSize: TextSize };
};

/**
 * The sidebar for one user (Step 36), decided on the server: the links their
 * role may open, and the waiting counts behind the badges. Counts are only
 * queried for links the role can see.
 */
export async function getSidebarData(user: { id: string; role?: string | null }): Promise<SidebarData> {
  const role = (user.role ?? "patient") as Role;
  const hrefs = navHrefsFor(role);
  const sees = (href: string) => hrefs.includes(href);
  const [appts, admitted, low, folders, prefs] = await Promise.all([
    sees("/appointments")
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(appointments)
          .where(and(inArray(appointments.status, ["booked", "arrived"]), sql`(${appointments.startsAt} AT TIME ZONE 'Africa/Lagos')::date = ${lagosToday()}::date`))
          .then((r) => r[0]?.n ?? 0)
      : 0,
    sees("/admissions")
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(admissions)
          .where(ne(admissions.status, "discharged"))
          .then((r) => r[0]?.n ?? 0)
      : 0,
    sees("/pharmacy") ? lowStockCount(db) : 0,
    sees("/cashier") ? awaitingFolderCount(db) : 0,
    getPreferences(user.id, role),
  ]);
  return {
    userId: user.id,
    role,
    hrefs,
    badges: { appointments: appts, admissions: admitted, lowStock: low, awaitingFolders: folders },
    prefs: { sound: prefs.sound, textSize: prefs.textSize },
  };
}
