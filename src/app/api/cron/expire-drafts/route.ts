import { NextResponse } from "next/server";
import { cronRoute } from "@/lib/authz";
import { expireDrafts } from "@/lib/draft-patients";
import { pruneClientOps } from "@/lib/offline/idempotency";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Step 49: nightly; deletes nameless draft patients older than 24 hours (src/lib/draft-patients.ts).
 * Step 54: also drops idempotency answers older than 30 days (src/lib/offline/idempotency.ts).
 */
export async function GET(request: Request) {
  cronRoute(request);

  try {
    const result = await expireDrafts();
    const answersPruned = await pruneClientOps();
    return NextResponse.json({ success: true, deleted: result.deleted.length, kept: result.kept.length, answersPruned });
  } catch (err) {
    console.error("Draft expiry failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
