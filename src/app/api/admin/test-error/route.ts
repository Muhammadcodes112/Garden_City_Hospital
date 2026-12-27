import { NextResponse } from "next/server";
import { requireRole } from "@/lib/authz";
import { reportError } from "@/lib/error-report";

export const dynamic = "force-dynamic";

/**
 * Step 48: a deliberate error, to prove the alerting works end to end (Sentry,
 * Settings → Errors, the email). Super admin only. docs/RUNBOOK.md says when to use it.
 *
 *   GET /api/admin/test-error              throws: an unhandled server error
 *   GET /api/admin/test-error?kind=payment reported as a failed payment, then 500
 *
 * The error carries a fake patient so the scrubbing can be checked in Sentry too:
 * the name ("Testpatient Fakename" with today's day number), the hospital number
 * (GCSH/2099/…) and the amount must not appear there. They are built when the
 * route runs, not written out here, because Sentry also sends the source lines
 * around a crash: a literal in this file would show up in those lines and prove nothing.
 */
export async function GET(req: Request) {
  const session = await requireRole("super_admin");
  const kind = new URL(req.url).searchParams.get("kind");
  const day = new Date().getDate();
  const fake = {
    patientName: `Test${"patient"} Fake${"name"}${day}`,
    hospitalNumber: ["GCSH", 2099, String(day).padStart(4, "0")].join("/"),
    naira: (day * 1111).toLocaleString("en-NG"),
  };
  const err = new Error(`Deliberate test error for ${fake.patientName} (${fake.hospitalNumber}), \u20a6${fake.naira}`);
  if (kind === "payment") {
    await reportError(err, { kind: "payment", route: "/api/admin/test-error", role: session.role });
    return NextResponse.json({ reported: "payment" }, { status: 500 });
  }
  throw err;
}
