import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import { alertSuperAdmins } from "@/lib/error-report";
import { isDeviceId } from "@/lib/receipt-blocks";

export const dynamic = "force-dynamic";

/**
 * Step 54 E: a PC ran out of receipt numbers with no internet and refused
 * sales. It says so here when it is back online: logged and emailed to the
 * super admins, so the block size or the outage gets looked at.
 */
export async function POST(req: Request) {
  const session = await requireCan("cashier.desk");
  if (session.role !== "cashier") return NextResponse.json({ error: "Only cashier accounts hold receipt numbers" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { deviceId?: unknown; at?: unknown; refused?: unknown } | null;
  const at = typeof body?.at === "string" ? new Date(body.at) : null;
  const refused = Number.isInteger(body?.refused) ? Math.min(Math.max(body!.refused as number, 1), 10_000) : 1;
  if (!isDeviceId(body?.deviceId) || !at || Number.isNaN(at.getTime())) return NextResponse.json({ error: "Expected deviceId and at" }, { status: 400 });

  const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(at);
  const summary = `${session.user.name}'s PC ran out of receipt numbers with no internet at ${when} and turned away ${refused} sale${refused === 1 ? "" : "s"}`;
  await logEvent({
    category: "billing",
    action: "receipt.block_exhausted",
    summary,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "cashier",
    targetType: "receipt_block",
    metadata: { deviceId: body.deviceId, at: at.toISOString(), refused },
  });
  await alertSuperAdmins("A cashier PC ran out of receipt numbers", [
    `${summary}.`,
    "",
    "Each PC holds 200 numbers and reserves more while online. Running out means the PC was offline for a long, busy stretch.",
    `Activity log: ${process.env.BETTER_AUTH_URL ?? ""}/activity`,
  ]);
  return NextResponse.json({ ok: true });
}
