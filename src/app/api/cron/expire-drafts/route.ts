import { NextResponse } from "next/server";
import { cronRoute } from "@/lib/authz";
import { expireDrafts } from "@/lib/draft-patients";
import { pruneClientOps } from "@/lib/offline/idempotency";
import { notify, pruneNotifications } from "@/lib/notifications/in-app";
import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/schema";
import { loadRoleSignals, reasonsFor } from "@/lib/role-review-signals";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Step 49: nightly; deletes nameless draft patients older than 24 hours (src/lib/draft-patients.ts).
 * Step 54: also drops idempotency answers older than 30 days (src/lib/offline/idempotency.ts).
 * Step 57: clears read notifications older than 30 days, and tells the super
 * admins of each account whose role needs review (once per reason).
 */
export async function GET(request: Request) {
  cronRoute(request);

  try {
    const result = await expireDrafts();
    const answersPruned = await pruneClientOps();
    const notificationsPruned = await pruneNotifications();
    const [staff, signals] = await Promise.all([
      db.select({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt, banned: user.banned, deletedAt: user.deletedAt }).from(user).where(isNull(user.deletedAt)),
      loadRoleSignals(),
    ]);
    for (const u of staff) {
      const reasons = reasonsFor(u, signals);
      if (!reasons.length) continue;
      await notify(db, { roles: [] }, {
        kind: "role_flagged",
        title: `Role to review: ${u.name}`,
        body: reasons[0]!,
        link: "/settings?tab=users",
        relatedType: "user",
        relatedId: u.id,
        dedupeKey: `role:${u.id}:${reasons[0]}`,
      });
    }
    return NextResponse.json({ success: true, deleted: result.deleted.length, kept: result.kept.length, answersPruned, notificationsPruned });
  } catch (err) {
    console.error("Draft expiry failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
