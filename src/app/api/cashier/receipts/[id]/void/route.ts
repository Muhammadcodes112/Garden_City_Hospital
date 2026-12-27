import { NextResponse } from "next/server";
import { requireCan } from "@/lib/authz";
import { voidReceiptAs } from "@/lib/cashier-service";
import { withPaymentAlert } from "@/lib/error-report";

export const dynamic = "force-dynamic";

/**
 * Void a receipt with a typed reason. A cashier gets 403 for another
 * cashier's receipt, a closed shift, or one past the void window.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireCan("cashier.desk");
  const role = session.role as "cashier" | "super_admin";
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  const result = await withPaymentAlert({ route: "/api/cashier/receipts/[id]/void", role }, () =>
    voidReceiptAs({ id: session.user.id, name: session.user.name, role }, id, body?.reason),
  );
  return NextResponse.json(result.body, { status: result.status });
}
