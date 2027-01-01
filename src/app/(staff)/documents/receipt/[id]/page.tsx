import { forbidden, notFound } from "next/navigation";
import { getCashierDb } from "@/db/cashier";
import { allows, requireCan } from "@/lib/authz";
import { loadReceiptDocument } from "@/lib/receipt-document";
import { DocumentViewer } from "@/components/forms/document-viewer";
import { formatDate } from "@/lib/date";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Step 63: a receipt in the document viewer. Who may see it is what its PDF
 * route says: from the desk (?account absent) a cashier's own receipts; from
 * an account's Payments (?account=), anyone who reads billing history.
 */
export default async function ReceiptViewPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ account?: string }> }) {
  const session = await requireCan("billing.history");
  const { id } = await props.params;
  const { account } = await props.searchParams;
  if (!UUID.test(id) || (account && !UUID.test(account))) notFound();
  const doc = await loadReceiptDocument(getCashierDb(), id, null);
  if (!doc) notFound();
  if (account) {
    if (doc.accountId !== account) notFound();
  } else {
    if (!allows(session.role, "cashier.desk")) forbidden();
    if (session.role === "cashier" && doc.issuedBy !== session.user.id) notFound();
  }
  const { receiptNo, payerName, issuedAt, status } = doc.meta;

  return (
    <div className="fixed inset-0 z-40 flex flex-col">
      <DocumentViewer
        source={{ kind: "receipt", receiptId: id, accountId: account ?? null }}
        title={`Receipt Nº ${receiptNo}`}
        patientName={payerName}
        date={formatDate(issuedAt)}
        status={status === "voided" ? { label: "Voided", tone: "grey" } : { label: "Issued", tone: "green" }}
        filename={doc.filename.replace(/\.pdf$/i, "")}
      />
    </div>
  );
}
