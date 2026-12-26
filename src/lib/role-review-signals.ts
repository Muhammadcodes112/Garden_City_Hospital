import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { roleReviewReasons } from "@/lib/role-review";
import type { Role } from "@/lib/permissions";

/**
 * What each account has actually done, for "review this role" (Step 37-fix).
 * Read by the Staff page and, since Step 41, the super admin's dashboard.
 * Sessions are deleted at sign-out and expiry, so the sign-in log fills in a
 * last sign-in the session table no longer has.
 */
export type RoleSignalRow = {
  id: string;
  forms: number;
  shifts: number;
  receipts: number;
  pharmacy: number;
  signed_in: Date | string | null;
  logged_role: string | null;
  logged_at: Date | string | null;
};

export async function loadRoleSignals(): Promise<Map<string, RoleSignalRow>> {
  const rows = (await db.execute(sql`
    SELECT u.id,
      (SELECT count(*) FROM form_records f WHERE f.created_by = u.id AND f.deleted_at IS NULL)::int AS forms,
      (SELECT count(*) FROM cashier_shifts c WHERE c.cashier_id = u.id)::int AS shifts,
      (SELECT count(*) FROM activity_events e WHERE e.actor_id = u.id AND e.action = 'receipt.issued')::int AS receipts,
      (SELECT count(*) FROM activity_events e WHERE e.actor_id = u.id AND e.action LIKE 'stock.%')::int AS pharmacy,
      (SELECT max(e.occurred_at) FROM activity_events e WHERE e.actor_id = u.id AND e.category = 'auth' AND e.action = 'signin') AS signed_in,
      r.new_role AS logged_role, r.occurred_at AS logged_at
    FROM "user" u
    LEFT JOIN LATERAL (
      SELECT e.metadata->>'newRole' AS new_role, e.occurred_at FROM activity_events e
      WHERE e.action = 'role.changed' AND e.target_id = u.id ORDER BY e.occurred_at DESC LIMIT 1
    ) r ON true`)) as unknown as RoleSignalRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

/** One account's reasons, from its row and its signals. Banned and deleted accounts are never flagged. */
export function reasonsFor(
  u: { id: string; role: string | null; email: string; name: string; createdAt: Date; banned?: boolean | null; deletedAt?: Date | null },
  signals: Map<string, RoleSignalRow>,
): string[] {
  if (u.banned || u.deletedAt) return [];
  const s = signals.get(u.id);
  return roleReviewReasons({
    role: (u.role || "patient") as Role,
    email: u.email,
    name: u.name,
    createdAt: u.createdAt,
    forms: s?.forms ?? 0,
    shiftsOpened: s?.shifts ?? 0,
    receiptsIssued: s?.receipts ?? 0,
    pharmacyActions: s?.pharmacy ?? 0,
    lastLoggedRole: s?.logged_role ?? null,
    lastLoggedAt: s?.logged_at ? new Date(s.logged_at) : null,
  });
}
