import { NextResponse } from "next/server";
import { db } from "@/db";
import { requireSuperAdmin } from "@/lib/authz";
import { getFinanceComparison, logFinanceView } from "@/lib/finance";
import { financePdfHtml } from "@/lib/finance-export";
import { resolvePeriod } from "@/lib/finance-period";
import { renderPdf } from "@/lib/pdf";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** The one-page board summary for a period, as a PDF (Step 34). Super admin only: 403 for anyone else. */
export async function GET(req: Request) {
  const session = await requireSuperAdmin();
  const q = new URL(req.url).searchParams;
  const period = resolvePeriod(q.get("period"), q.get("from"), q.get("to"));
  const html = financePdfHtml(await getFinanceComparison(db, period));
  await logFinanceView({ id: session.user.id, name: session.user.name, role: "super_admin" }, period, "pdf");
  if (q.get("html") === "1") return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  try {
    const pdf = await renderPdf(html);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="Finances_${period.from}_to_${period.to}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Failed to render the finance summary PDF:", err);
    return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
