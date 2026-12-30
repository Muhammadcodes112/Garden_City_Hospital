import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { canViewForm } from "@/lib/permissions";
import { labRequestDataSchema } from "@/lib/validators/lab-request";
import { labRequestPdfFilename, labRequestPdfHtml } from "@/lib/pdf-templates/lab-request";
import { prescriptionDataSchema } from "@/lib/validators/prescription";
import { prescriptionPdfFilename, prescriptionPdfHtml } from "@/lib/pdf-templates/prescription";
import { medicalReportDataSchema } from "@/lib/validators/medical-report";
import { medicalReportPdfFilename, medicalReportPdfHtml } from "@/lib/pdf-templates/medical-report";
import { renderPdf } from "@/lib/pdf";
import { renderPdfCached } from "@/lib/pdf-cache";
import { labPrintExtras } from "@/lib/lab/work";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireCan("documents.open");

  const { id } = await ctx.params;
  const url = new URL(req.url);
  const download = url.searchParams.get("download") === "1";
  const wantsHtml = url.searchParams.get("html") === "1";

  const rows = await db
    .select({
      type: formRecords.type,
      status: formRecords.status,
      data: formRecords.data,
      updatedAt: formRecords.updatedAt,
      surname: patients.surname,
      firstNames: patients.firstNames,
      age: patients.age,
      sex: patients.sex,
      address: patients.address,
      hospitalNumber: patients.hospitalNumber,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .where(eq(formRecords.id, id))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // Step 55: what the document is decides who may see it, the same answer as the page and Messages.
  const access = canViewForm(session, { kind: row.type, status: row.status });
  if (!access.ok) return NextResponse.json({ error: access.reason }, { status: 403 });

  const patientObj = {
    surname: row.surname,
    firstNames: row.firstNames,
    age: row.age ?? "",
    sex: row.sex ?? "",
    address: row.address ?? "",
    hospitalNumber: row.hospitalNumber ?? "",
  };

  let html = "";
  let filename = "";
  let changedAt = row.updatedAt;

  if (row.type === "lab") {
    const data = labRequestDataSchema.parse(row.data);
    const extras = await labPrintExtras(id, row.updatedAt);
    changedAt = extras.changedAt;
    html = labRequestPdfHtml({
      patient: patientObj,
      data,
      isDraft: row.status === "draft",
      raisedByLab: extras.raisedByLab,
      results: extras.results,
      tests: extras.tests,
    });
    filename = labRequestPdfFilename(patientObj, data.formDate);
  } else if (row.type === "prescription") {
    const data = prescriptionDataSchema.parse(row.data);
    html = prescriptionPdfHtml({
      patient: patientObj,
      data,
      isDraft: row.status === "draft",
    });
    filename = prescriptionPdfFilename(patientObj, data.prescriberDate);
  } else if (row.type === "medical_report") {
    const data = medicalReportDataSchema.parse(row.data);
    html = medicalReportPdfHtml({
      patient: patientObj,
      data,
      isDraft: row.status === "draft",
    });
    filename = medicalReportPdfFilename(patientObj, data.reportDate);
  } else {
    return NextResponse.json({ error: "Form type not supported yet" }, { status: 400 });
  }

  if (wantsHtml) {
    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  try {
    const pdf = await renderPdfCached(id, changedAt, () => renderPdf(html));

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Failed to render PDF:", err);
    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename.replace(/\.pdf$/, ".html")}"`,
        "Cache-Control": "no-store",
      },
    });
  }
}
