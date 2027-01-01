import { notFound } from "next/navigation";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { canViewForm } from "@/lib/permissions";
import { getMedicalBillDoc } from "@/lib/admissions";
import { DocumentViewer } from "@/components/forms/document-viewer";

export const dynamic = "force-dynamic";

/** Step 63: a discharge bill (the Medical Bill) in the document viewer; who may see it is what its route says. */
export default async function BillViewPage(props: { params: Promise<{ id: string }> }) {
  const session = await requireCan("documents.open");
  const { id } = await props.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const access = canViewForm(session, { kind: "discharge_bill" });
  const doc = access.ok ? await getMedicalBillDoc(getCashierDb(), id) : null;
  if (access.ok && !doc) notFound();

  return (
    <div className="fixed inset-0 z-40 flex flex-col">
      <DocumentViewer
        source={{ kind: "bill", billId: id }}
        title={doc ? `Medical Bill Nº ${doc.billNo}` : "Medical Bill"}
        patientName={doc?.patientName}
        hospitalNumber={doc?.fileNo}
        date={doc?.dischargeDate}
        status={
          !doc
            ? undefined
            : doc.supersededByBillNo
              ? { label: `Replaced by Nº ${doc.supersededByBillNo}`, tone: "grey" }
              : doc.approvedByName
                ? { label: "Approved", tone: "green" }
                : { label: "Awaiting approval", tone: "amber" }
        }
        filename={doc ? `MedicalBill_${doc.billNo}` : "MedicalBill"}
        unavailable={access.ok ? undefined : { kind: "refused", message: access.reason }}
      />
    </div>
  );
}
