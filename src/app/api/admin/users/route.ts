import { NextResponse } from "next/server";
import { gte, sql, desc } from "drizzle-orm";
import { db } from "@/db";
import { user, session as sessionTable, formRecords } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { roleReviewReasons } from "@/lib/role-review";
import type { Role } from "@/lib/permissions";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET() {
  const currentSession = await requireCan("management");

  try {
    const allUsers = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        banned: user.banned,
        deletedAt: user.deletedAt,
        createdAt: user.createdAt,
      })
      .from(user)
      .orderBy(desc(user.createdAt));

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Active users this week
    const activeSessions = await db
      .select({ userId: sessionTable.userId })
      .from(sessionTable)
      .where(gte(sessionTable.updatedAt, sevenDaysAgo));

    const activeUserIds = new Set(activeSessions.map((s) => s.userId));

    // Form counts per user
    const formCounts = await db
      .select({
        createdBy: formRecords.createdBy,
        count: sql<number>`count(*)`,
      })
      .from(formRecords)
      .groupBy(formRecords.createdBy);

    const formCountMap = new Map(formCounts.map((f) => [f.createdBy, Number(f.count)]));

    // Last active timestamp per user
    const lastActiveRows = await db
      .select({
        userId: sessionTable.userId,
        lastActive: sql<string>`max(${sessionTable.updatedAt})`,
      })
      .from(sessionTable)
      .groupBy(sessionTable.userId);

    const lastActiveMap = new Map(lastActiveRows.map((r) => [r.userId, r.lastActive]));

    // Last sign-in: when their most recent session was CREATED, as distinct
    // from lastActiveAt (session.updatedAt, which also moves on ongoing
    // token refresh within an existing session, not just at sign-in).
    const lastSignInRows = await db
      .select({
        userId: sessionTable.userId,
        lastSignIn: sql<string>`max(${sessionTable.createdAt})`,
      })
      .from(sessionTable)
      .groupBy(sessionTable.userId);

    const lastSignInMap = new Map(lastSignInRows.map((r) => [r.userId, r.lastSignIn]));

    // Step 37-fix: what each account has actually done, for "review this role".
    // Sessions are deleted at sign-out and expiry, so the sign-in log fills in
    // a last sign-in the session table no longer has.
    const signals = (await db.execute(sql`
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
      ) r ON true`)) as unknown as {
      id: string; forms: number; shifts: number; receipts: number; pharmacy: number;
      signed_in: Date | string | null; logged_role: string | null; logged_at: Date | string | null;
    }[];
    const signalMap = new Map(signals.map((r) => [r.id, r]));
    const later = (a: string | null, b: Date | string | null) => {
      const t = [a, b].filter(Boolean).map((x) => new Date(x as string));
      return t.length ? new Date(Math.max(...t.map((d) => d.getTime()))).toISOString() : null;
    };

    const usersList = allUsers.map((u) => {
      const isDeleted = Boolean(u.deletedAt);
      const status = isDeleted ? "deleted" : u.banned ? "banned" : "active";
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role || "patient",
        createdAt: u.createdAt.toISOString(),
        deletedAt: u.deletedAt ? u.deletedAt.toISOString() : null,
        banned: u.banned || false,
        status,
        formsCount: formCountMap.get(u.id) || 0,
        lastActiveAt: lastActiveMap.get(u.id) || null,
        lastSignInAt: later(lastSignInMap.get(u.id) || null, signalMap.get(u.id)?.signed_in ?? null),
        // A prompt for a human; nothing changes the role automatically.
        roleReview:
          isDeleted || u.banned
            ? []
            : roleReviewReasons({
                role: (u.role || "patient") as Role,
                email: u.email,
                name: u.name,
                createdAt: u.createdAt,
                forms: signalMap.get(u.id)?.forms ?? 0,
                shiftsOpened: signalMap.get(u.id)?.shifts ?? 0,
                receiptsIssued: signalMap.get(u.id)?.receipts ?? 0,
                pharmacyActions: signalMap.get(u.id)?.pharmacy ?? 0,
                lastLoggedRole: signalMap.get(u.id)?.logged_role ?? null,
                lastLoggedAt: signalMap.get(u.id)?.logged_at ? new Date(signalMap.get(u.id)!.logged_at!) : null,
              }),
        isSuperAdmin: u.role === "super_admin",
      };
    });

    const activeAdminsCount = usersList.filter((u) => u.status !== "deleted").length;
    const activeThisWeekCount = usersList.filter((u) => activeUserIds.has(u.id)).length;
    const newThisMonthCount = usersList.filter((u) => new Date(u.createdAt) >= thirtyDaysAgo).length;

    return NextResponse.json({
      stats: {
        totalAdmins: activeAdminsCount,
        activeThisWeek: activeThisWeekCount,
        newThisMonth: newThisMonthCount,
      },
      users: usersList,
    });
  } catch (err) {
    console.error("Failed to fetch admin users:", err);
    return NextResponse.json({ error: "Failed to fetch admin users" }, { status: 500 });
  }
}
