import { NextResponse } from "next/server";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { loadReceiptDocument } from "@/lib/receipt-document";
import { receiptResponse } from "@/lib/receipt-response";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * A receipt taken against this account (Step 31: the Payments tab on the
 * account page and the patient record). Only receipts that paid money onto
 * this account; anything else is 404. Side-effect free, like the desk's route:
 * a reprint is recorded first by recordAccountReceiptPrint and passed as ?print=.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string; receiptId: string }> }) {
  await requireCan("billing.history"); // Step 42: reading, so reception too
  const { id, receiptId } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(receiptId)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const url = new URL(req.url);
  const doc = await loadReceiptDocument(getCashierDb(), receiptId, url.searchParams.get("print"));
  if (!doc || doc.accountId !== id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return receiptResponse(doc, url.searchParams.get("html") === "1", url);
}
