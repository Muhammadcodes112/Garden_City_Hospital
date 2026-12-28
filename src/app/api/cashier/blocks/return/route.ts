import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { getCashierDb } from "@/db/cashier";
import { isDeviceId, returnNumbers } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/** Step 54 E: numbers this PC took that will never be receipts (a refused sale, a bill with nothing to pay), each with why. */
export async function POST(req: Request) {
  const session = await requireCan("cashier.desk");
  if (session.role !== "cashier") return NextResponse.json({ error: "Only cashier accounts hold receipt numbers" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown; numbers?: unknown; reason?: unknown } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!isDeviceId(body?.deviceId) || !Array.isArray(body.numbers) || reason.length < 3) {
    return NextResponse.json({ error: "Expected deviceId, numbers and a reason" }, { status: 400 });
  }
  const res = await returnNumbers(getCashierDb(), { id: session.user.id, name: session.user.name, role: "cashier" }, body.deviceId, body.numbers as number[], reason);
  return NextResponse.json(res);
}
