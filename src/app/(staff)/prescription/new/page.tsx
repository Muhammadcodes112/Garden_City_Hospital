import { redirect } from "next/navigation";
import { requireCan } from "@/lib/authz";
import { createPrescriptionDraftRecord } from "@/lib/actions/prescription-form";

export const dynamic = "force-dynamic";

export default async function NewPrescriptionPage() {
  await requireCan("clinical.write");
  const { recordId } = await createPrescriptionDraftRecord();
  redirect(`/prescription/${recordId}`);
}
