import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { getCashierDb } from "@/db/cashier";
import { deviceBlocks, isDeviceId, reserveBlock } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/**
 * Step 54 E: this PC's blocks of receipt numbers (src/lib/receipt-blocks.ts).
 * GET ?deviceId=: the open blocks and where each has got to (for a PC that lost its count).
 * POST {deviceId}: reserve the next block; the PC asks when it has fewer than 40 left.
 */
export async function GET(req: Request) {
  const session = await requireCan("cashier.desk");
  if (session.role !== "cashier") return NextResponse.json({ error: "Only cashier accounts hold receipt numbers" }, { status: 403 });
  const deviceId = new URL(req.url).searchParams.get("deviceId");
  if (!isDeviceId(deviceId)) return NextResponse.json({ error: "Expected deviceId" }, { status: 400 });
  return NextResponse.json({ blocks: await deviceBlocks(getCashierDb(), session.user.id, deviceId) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const session = await requireCan("cashier.desk");
  if (session.role !== "cashier") return NextResponse.json({ error: "Only cashier accounts hold receipt numbers" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown } | null;
  if (!isDeviceId(body?.deviceId)) return NextResponse.json({ error: "Expected deviceId" }, { status: 400 });
  const blocks = await reserveBlock(getCashierDb(), { id: session.user.id, name: session.user.name, role: "cashier" }, body.deviceId);
  return NextResponse.json({ blocks });
}
