import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { db } from "@/db";
import { deviceHospitalBlocks, reserveHospitalBlock } from "@/lib/hospital-number-blocks";
import { isDeviceId } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/**
 * Step 54 phase 4: this PC's blocks of hospital numbers (src/lib/hospital-number-blocks.ts).
 * GET ?deviceId=: the open blocks and where each has got to.
 * POST {deviceId}: reserve the next block; the PC asks when it runs low.
 */
export async function GET(req: Request) {
  const session = await requireCan("patients.register");
  const deviceId = new URL(req.url).searchParams.get("deviceId");
  if (!isDeviceId(deviceId)) return NextResponse.json({ error: "Expected deviceId" }, { status: 400 });
  return NextResponse.json({ blocks: await deviceHospitalBlocks(db, session.user.id, deviceId) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const session = await requireCan("patients.register");
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown } | null;
  if (!isDeviceId(body?.deviceId)) return NextResponse.json({ error: "Expected deviceId" }, { status: 400 });
  const blocks = await reserveHospitalBlock(db, { id: session.user.id, name: session.user.name, role: session.role }, body.deviceId);
  return NextResponse.json({ blocks });
}
