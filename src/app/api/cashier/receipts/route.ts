import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { issueReceiptAs } from "@/lib/cashier-service";
import { withPaymentAlert } from "@/lib/error-report";

export const dynamic = "force-dynamic";

/**
 * Issue a receipt. 403 for non-cashiers, 409 without an open shift.
 * Step 54: the number comes from the PC's block, always; a desk page from
 * before blocks (no number) is told to reload. Also where a PC's queue sends
 * receipts issued offline (src/lib/offline/sync.ts).
 */
export async function POST(req: Request) {
  const session = await requireCan("cashier.desk");
  const role = session.role as "cashier" | "super_admin";
  const body = await req.json().catch(() => null);
  if (role === "cashier" && (typeof body?.receiptNo !== "number" || typeof body?.deviceId !== "string")) {
    return NextResponse.json({ error: "This desk page is out of date. Reload it to issue receipts." }, { status: 400 });
  }
  const result = await withPaymentAlert({ route: "/api/cashier/receipts", role }, () =>
    issueReceiptAs({ id: session.user.id, name: session.user.name, role }, body),
  );
  return NextResponse.json(result.body, { status: result.status });
}
