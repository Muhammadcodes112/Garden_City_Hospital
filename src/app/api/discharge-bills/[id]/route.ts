import { NextResponse } from "next/server";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { canViewForm } from "@/lib/permissions";
import { getMedicalBillDoc } from "@/lib/admissions";
import { medicalBillHtml } from "@/lib/pdf-templates/medical-bill";
import { documentResponse } from "@/lib/pdf-templates/document-response";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** The Medical Bill, always printed from its frozen snapshot. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireCan("documents.open");
  // Step 55: the bill is a document like the others; reception reads it, the cashier and a super admin change it elsewhere.
  const access = canViewForm(session, { kind: "discharge_bill" });
  if (!access.ok) return NextResponse.json({ error: access.reason }, { status: 403 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const doc = await getMedicalBillDoc(getCashierDb(), id);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return documentResponse(req, medicalBillHtml(doc), `MedicalBill_${doc.billNo}`);
}
