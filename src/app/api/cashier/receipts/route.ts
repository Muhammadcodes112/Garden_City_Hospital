import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { issueReceiptAs } from "@/lib/cashier-service";
import { withPaymentAlert } from "@/lib/error-report";

export const dynamic = "force-dynamic";

/** Issue a receipt. 403 for non-cashiers, 409 without an open shift. */
export async function POST(req: Request) {
  const session = await requireCan("cashier.desk");
  const role = session.role as "cashier" | "super_admin";
  const body = await req.json().catch(() => null);
  const result = await withPaymentAlert({ route: "/api/cashier/receipts", role }, () =>
    issueReceiptAs({ id: session.user.id, name: session.user.name, role }, body),
  );
  return NextResponse.json(result.body, { status: result.status });
}
