import { redirect } from "next/navigation";
import { requireCan } from "@/lib/authz";
import { createMedicalReportDraftRecord } from "@/lib/actions/medical-report-form";

export const dynamic = "force-dynamic";

export default async function NewMedicalReportPage() {
  await requireCan("clinical.write");
  const { recordId } = await createMedicalReportDraftRecord();
  redirect(`/medical-report?recordId=${recordId}`);
}
