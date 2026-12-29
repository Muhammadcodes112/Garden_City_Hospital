import { notFound } from "next/navigation";
import { requireCan } from "@/lib/authz";
import { getPrescriptionFormRecord } from "@/lib/actions/prescription-form";
import { PrescriptionFormEditor } from "@/components/prescription/prescription-form-editor";

export const dynamic = "force-dynamic";

export default async function EditPrescriptionPage(props: {
  params: Promise<{ id: string }>;
}) {
  await requireCan("clinical.read");
  const { id } = await props.params;
  const initial = await getPrescriptionFormRecord(id);

  if (!initial) {
    notFound();
  }

  return <PrescriptionFormEditor key={initial.recordId} initial={initial} />;
}
