import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { db } from "@/db";
import { returnHospitalNumbers } from "@/lib/hospital-number-blocks";
import { isDeviceId } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/** Step 54 phase 4: hospital numbers this PC took that will never be on an account, each with why. */
export async function POST(req: Request) {
  const session = await requireCan("patients.register");
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown; numbers?: unknown; reason?: unknown } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!isDeviceId(body?.deviceId) || !Array.isArray(body.numbers) || reason.length < 3) {
    return NextResponse.json({ error: "Expected deviceId, numbers and a reason" }, { status: 400 });
  }
  const res = await returnHospitalNumbers(db, { id: session.user.id, name: session.user.name, role: session.role }, body.deviceId, body.numbers as number[], reason);
  return NextResponse.json(res);
}
