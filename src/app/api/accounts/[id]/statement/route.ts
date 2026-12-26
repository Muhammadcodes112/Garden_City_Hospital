import { NextResponse } from "next/server";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { getStatementDoc } from "@/lib/admissions";
import { lagosToday } from "@/lib/accounts";
import { statementHtml } from "@/lib/pdf-templates/statement";
import { documentResponse } from "@/lib/pdf-templates/document-response";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The Statement of Account for ?from=&to= (default: everything up to today). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  await requireCan("billing.history"); // Step 42: reading, so reception too
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const url = new URL(req.url);
  const to = DATE.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : lagosToday();
  const from = DATE.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : "1900-01-01";
  if (from > to) return NextResponse.json({ error: "The start date is after the end date" }, { status: 400 });
  const doc = await getStatementDoc(getCashierDb(), id, from, to);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return documentResponse(req, statementHtml(doc), `Statement_${doc.hospitalNo.replace(/\//g, "-")}_${to}`);
}
