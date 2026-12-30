import { NextRequest, NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { getMessageUpdatesSince, listMessagePeople, serializeMessages } from "@/lib/messages";
import { notificationsSince, runTimedChecks, unreadCount } from "@/lib/notifications/in-app";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await requireCan("messages");

  const meId = session.user.id;
  const sinceParam = req.nextUrl.searchParams.get("since");
  const since = sinceParam ? new Date(sinceParam) : new Date(0);
  const serverTime = new Date();

  try {
    // Step 57: notifications ride on this poll (the "realtime channel"), with the timed checks gated to once a minute.
    await runTimedChecks(serverTime);
    const [people, updates, fresh, notificationsUnread] = await Promise.all([
      listMessagePeople(meId),
      Number.isNaN(since.getTime()) ? Promise.resolve([]) : getMessageUpdatesSince(meId, since),
      Number.isNaN(since.getTime()) ? Promise.resolve([]) : notificationsSince(meId, since),
      unreadCount(meId),
    ]);

    const unreadTotal = people.reduce((sum, p) => sum + p.unreadCount, 0);

    return NextResponse.json({
      serverTime: serverTime.toISOString(),
      people,
      unreadTotal,
      messages: await serializeMessages(updates),
      notifications: fresh,
      notificationsUnread,
    });
  } catch (err) {
    console.error("Failed to poll messages:", err);
    return NextResponse.json({ error: "Failed to poll messages" }, { status: 500 });
  }
}
