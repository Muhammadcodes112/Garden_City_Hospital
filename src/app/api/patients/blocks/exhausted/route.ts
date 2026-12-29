import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import { alertSuperAdmins } from "@/lib/error-report";
import { isDeviceId } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/** Step 54 phase 4: a PC ran out of hospital numbers with no internet and turned registrations away. Logged and emailed. */
export async function POST(req: Request) {
  const session = await requireCan("patients.register");
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown; at?: unknown; refused?: unknown } | null;
  const at = typeof body?.at === "string" ? new Date(body.at) : null;
  const refused = Number.isInteger(body?.refused) ? Math.min(Math.max(body!.refused as number, 1), 10_000) : 1;
  if (!isDeviceId(body?.deviceId) || !at || Number.isNaN(at.getTime())) return NextResponse.json({ error: "Expected deviceId and at" }, { status: 400 });

  const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(at);
  const summary = `${session.user.name}'s PC ran out of hospital numbers with no internet at ${when} and turned away ${refused} registration${refused === 1 ? "" : "s"}`;
  await logEvent({
    category: "records",
    action: "patient.number_block_exhausted",
    summary,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: session.role,
    targetType: "hospital_number_block",
    metadata: { deviceId: body.deviceId, at: at.toISOString(), refused },
  });
  await alertSuperAdmins("A registration PC ran out of hospital numbers", [
    `${summary}.`,
    "",
    "Each PC holds 50 hospital numbers and reserves more while online. Running out means the PC was offline for a long, busy stretch.",
    `Activity log: ${process.env.BETTER_AUTH_URL ?? ""}/activity`,
  ]);
  return NextResponse.json({ ok: true });
}
