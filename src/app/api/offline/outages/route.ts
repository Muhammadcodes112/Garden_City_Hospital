import { NextResponse } from "next/server";
import { db } from "@/db";
import { deviceOutages } from "@/db/schema";
import { requireRole, STAFF_ROLES } from "@/lib/authz";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An outage longer than this is a PC left off, not a measurement (Step 54 is for hours up to a day).
const LONGEST_MS = 7 * 24 * 3600 * 1000;

/**
 * Step 54 H: a PC reports the outages it saw (src/lib/offline/connectivity.ts).
 * Each carries its own id, made on the PC, so a report sent twice is stored once.
 */
export async function POST(req: Request) {
  const session = await requireRole(...STAFF_ROLES);
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown; outages?: unknown } | null;
  const deviceId = typeof body?.deviceId === "string" && UUID.test(body.deviceId) ? body.deviceId : null;
  if (!deviceId || !Array.isArray(body?.outages)) return NextResponse.json({ error: "Expected deviceId and outages" }, { status: 400 });

  const rows = body.outages.slice(0, 200).flatMap((o: { id?: unknown; startedAt?: unknown; endedAt?: unknown }) => {
    const startedAt = new Date(String(o?.startedAt));
    const endedAt = new Date(String(o?.endedAt));
    const ms = endedAt.getTime() - startedAt.getTime();
    if (typeof o?.id !== "string" || !UUID.test(o.id) || !(ms >= 0) || ms > LONGEST_MS || endedAt.getTime() > Date.now() + 60_000) return [];
    return [{ id: o.id, deviceId, userId: session.user.id, startedAt, endedAt }];
  });
  if (rows.length) await db.insert(deviceOutages).values(rows).onConflictDoNothing({ target: deviceOutages.id });
  // Every id the PC sent is settled: stored now, stored before, or refused as nonsense. It can forget them all.
  return NextResponse.json({ accepted: rows.length });
}
