import { NextResponse } from "next/server";
import { notify } from "@/lib/notifications/in-app";
import { db } from "@/db";
import { syncFailures } from "@/db/schema";
import { requireRole, STAFF_ROLES } from "@/lib/authz";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Step 54 D: a PC reports work it gave up sending (5 attempts, or refused), so
 * the super admin sees it under Settings → Offline with the reason. Only the
 * kind, the record id and the reason come here, never the form's contents.
 */
export async function POST(req: Request) {
  const session = await requireRole(...STAFF_ROLES);
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const createdAt = new Date(str(b?.createdAt, 40));
  if (!b || str(b.key, 80).length < 36 || !UUID.test(str(b.deviceId, 36)) || !str(b.kind, 40) || Number.isNaN(createdAt.getTime())) {
    return NextResponse.json({ error: "Expected key, deviceId, kind, createdAt" }, { status: 400 });
  }
  const values = {
    key: str(b.key, 80),
    userId: session.user.id,
    deviceId: str(b.deviceId, 36),
    kind: str(b.kind, 40),
    recordId: str(b.recordId, 64) || null,
    reason: str(b.reason, 500) || "No reason given",
    attempts: Number.isInteger(b.attempts) ? (b.attempts as number) : 0,
    createdAt,
  };
  await db
    .insert(syncFailures)
    .values(values)
    .onConflictDoUpdate({ target: syncFailures.key, set: { reason: values.reason, attempts: values.attempts, reportedAt: new Date(), resolvedAt: null } });
  // Step 57: the super admins are told, once per piece of stuck work.
  await notify(db, { roles: [] }, {
    kind: "sync_failed",
    title: `Stuck on a PC: ${session.user.name}'s work`,
    body: values.reason,
    link: "/settings?tab=offline",
    relatedType: "sync_failure",
    relatedId: values.key,
    dedupeKey: `sync:${values.key}`,
  });
  return NextResponse.json({ ok: true });
}
