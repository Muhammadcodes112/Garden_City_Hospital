import { NextResponse } from "next/server";
import { db } from "@/db";
import { requireSuperAdmin } from "@/lib/authz";
import { getFinanceComparison, logFinanceView } from "@/lib/finance";
import { financeWorkbook } from "@/lib/finance-export";
import { resolvePeriod } from "@/lib/finance-period";
import { buildXlsx } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/** The money page for a period as an Excel workbook (Step 34). Super admin only: 403 for anyone else. */
export async function GET(req: Request) {
  const session = await requireSuperAdmin();
  const q = new URL(req.url).searchParams;
  const period = resolvePeriod(q.get("period"), q.get("from"), q.get("to"));
  const cmp = await getFinanceComparison(db, period);
  await logFinanceView({ id: session.user.id, name: session.user.name, role: "super_admin" }, period, "excel");
  return new NextResponse(new Uint8Array(buildXlsx(financeWorkbook(cmp))), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="Finances_${period.from}_to_${period.to}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
