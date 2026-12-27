import { NextResponse } from "next/server";
import { publicRoute } from "@/lib/authz";
import { databaseAnswers } from "@/lib/error-report";

export const dynamic = "force-dynamic";

/**
 * Step 48: what the uptime monitor polls (docs/RUNBOOK.md). Unauthenticated on
 * purpose; returns no data and no connection details. It runs a real query: a
 * page that renders while Postgres is down is not healthy. A database that
 * doesn't answer within 8 seconds counts as down: long enough for an idle Neon
 * compute to wake (a few seconds), short of the monitor's own 30-second timeout,
 * so a failure is a clean 503 within one request.
 */
export async function GET() {
  publicRoute("uptime check: no data");
  const db = await databaseAnswers(8000);
  return NextResponse.json(
    { ok: db, db, time: new Date().toISOString() },
    { status: db ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
