import { NextResponse } from "next/server";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { loadReceiptDocument } from "@/lib/receipt-document";
import { receiptResponse } from "@/lib/receipt-response";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Renders a receipt. Side-effect free: the Print button first calls
 * recordReceiptPrint() and passes the returned print id as ?print=, which
 * decides the copy number (2nd and later copies print "DUPLICATE").
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireCan("cashier.desk");
  const role = session.role as "cashier" | "super_admin";
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const url = new URL(req.url);
  const doc = await loadReceiptDocument(getCashierDb(), id, url.searchParams.get("print"));

  // A cashier sees only their own receipts; same 404 either way so ids can't be probed.
  if (!doc || (role === "cashier" && doc.issuedBy !== session.user.id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return receiptResponse(doc, url.searchParams.get("html") === "1", url);
}
