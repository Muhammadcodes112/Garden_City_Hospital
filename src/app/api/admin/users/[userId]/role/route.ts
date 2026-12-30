import { NextResponse } from "next/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { user, session as sessionTable } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { ROLES, type Role } from "@/lib/permissions";
import { logEvent } from "@/lib/activity";

// Only orders a change as a promotion or a demotion for the activity log.
const ROLE_RANK: Record<Role, number> = { patient: 0, reception: 1, cashier: 1, pharmacist: 1, nurse: 1, laboratory: 1, doctor: 2, super_admin: 3 };

const LAST_SUPER_ADMIN_ERROR = "LAST_SUPER_ADMIN";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  // Rule 1: only a super_admin can reach this at all.
  const currentSession = await requireCan("management");

  const { userId } = await params;
  const body = await request.json().catch(() => ({}));
  const newRole = body.role as string;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  if (!ROLES.includes(newRole as Role)) {
    return NextResponse.json({ error: "Invalid role" }, { status: 400 });
  }

  // Rule 5: a reason is required.
  if (!reason) {
    return NextResponse.json({ error: "A reason for this role change is required." }, { status: 400 });
  }

  // Rule 2: nobody can change their own role, up or down.
  if (userId === currentSession.user.id) {
    return NextResponse.json({ error: "You cannot change your own role." }, { status: 403 });
  }

  const [targetUser] = await db.select().from(user).where(eq(user.id, userId)).limit(1);
  if (!targetUser) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  const oldRole = targetUser.role as Role;
  const wasDeletedOrBanned = Boolean(targetUser.deletedAt || targetUser.banned);

  if (oldRole === newRole && !wasDeletedOrBanned) {
    return NextResponse.json({ error: "User already has this role." }, { status: 400 });
  }

  // Rule 4: the cash desk runs on ONE shared cashier account; each cashier
  // types their name when they start a shift.
  if (newRole === "cashier") {
    const [existing] = await db
      .select({ email: user.email })
      .from(user)
      .where(and(eq(user.role, "cashier"), isNull(user.deletedAt)))
      .limit(1);
    if (existing) {
      return NextResponse.json(
        { error: `There is already a cashier account (${existing.email}). All cashiers share it and type their name when they start a shift.` },
        { status: 400 },
      );
    }
  }

  const isDemotion = ROLE_RANK[newRole as Role] < ROLE_RANK[oldRole];
  const action = ROLE_RANK[newRole as Role] > ROLE_RANK[oldRole] ? "super_admin_promoted" : "super_admin_demoted";

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(user)
        .set({
          role: newRole as Role,
          promotedBy: currentSession.user.id,
          promotedAt: new Date(),
          roleChangedReason: reason,
          deletedAt: null,
          banned: false,
          banReason: null,
          banExpires: null,
          updatedAt: new Date(),
        })
        .where(eq(user.id, userId));

      // Rule 3: last-remaining-super_admin check runs AFTER the update,
      // inside this same transaction — not as a pre-check — so it reflects
      // the real post-update state. (The DB trigger
      // ensure_super_admin_exists_trigger is a deferred constraint that
      // re-validates the same invariant at COMMIT as a hard backstop; this
      // check exists to surface a clean, specific error instead of a raw
      // constraint-violation message.)
      if (oldRole === "super_admin" && newRole !== "super_admin") {
        const [row] = await tx
          .select({ count: sql<number>`count(*)` })
          .from(user)
          .where(and(eq(user.role, "super_admin"), isNull(user.deletedAt)));
        if (Number(row?.count || 0) === 0) {
          throw new Error(LAST_SUPER_ADMIN_ERROR);
        }
      }

      // Rule 6: demoting someone revokes all their sessions immediately.
      if (isDemotion) {
        await tx.delete(sessionTable).where(eq(sessionTable.userId, userId));
      }

      // Rule 7: every change writes to the activity log with actor, target,
      // old role, new role, reason, timestamp.
      await logEvent({
        tx,
        category: "accounts",
        action: "role.changed",
        summary: `${currentSession.user.name} changed role for ${targetUser.name} from ${oldRole} to ${newRole}: ${reason}`,
        actorId: currentSession.user.id,
        actorRoleAtTime: "super_admin",
        actorLabel: currentSession.user.name,
        targetType: "user",
        targetId: userId,
        metadata: {
          targetUserName: targetUser.name,
          targetUserEmail: targetUser.email,
          oldRole,
          newRole,
          reason,
          actionType: action,
        },
      });
    });
  } catch (err) {
    if (err instanceof Error && err.message === LAST_SUPER_ADMIN_ERROR) {
      return NextResponse.json(
        { error: "Cannot demote the last remaining Super Admin. Promote another account first." },
        { status: 400 },
      );
    }
    console.error("Failed to update user role:", err);
    return NextResponse.json({ error: "Failed to update user role" }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    user: { id: userId, name: targetUser.name, email: targetUser.email, role: newRole },
  });
}
