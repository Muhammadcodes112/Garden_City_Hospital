import { NextResponse } from "next/server";
import { requireRole } from "@/lib/authz";
import { ROLES } from "@/lib/permissions";
import { listNotifications, markRead, notificationsSince, runTimedChecks } from "@/lib/notifications/in-app";

export const dynamic = "force-dynamic";

/**
 * Step 57: the bell, for every account. GET: the list (newest first) and the
 * unread count; with ?since=, only what arrived after it (the patient portal's
 * poll; staff get theirs on the message poll). POST { id } marks one read,
 * POST { all: true } all of them. Only ever the person's own.
 */
export async function GET(req: Request) {
  const session = await requireRole(...ROLES);
  const since = new URL(req.url).searchParams.get("since");
  if (since) {
    const at = new Date(since);
    if (Number.isNaN(at.getTime())) return NextResponse.json({ error: "Bad since" }, { status: 400 });
    const serverTime = new Date();
    const [fresh, list] = await Promise.all([notificationsSince(session.user.id, at), listNotifications(session.user.id, 1)]);
    return NextResponse.json({ serverTime: serverTime.toISOString(), notifications: fresh, unread: list.unread });
  }
  await runTimedChecks();
  return NextResponse.json(await listNotifications(session.user.id));
}

export async function POST(req: Request) {
  const session = await requireRole(...ROLES);
  const body = (await req.json().catch(() => null)) as { id?: unknown; all?: unknown } | null;
  const id = typeof body?.id === "string" && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
  if (!id && body?.all !== true) return NextResponse.json({ error: "Expected id or all" }, { status: 400 });
  await markRead(session.user.id, id);
  return NextResponse.json({ ok: true });
}
