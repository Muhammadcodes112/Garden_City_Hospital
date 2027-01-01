import { notFound } from "next/navigation";
import { getCashierDb } from "@/db/cashier";
import { requireCan } from "@/lib/authz";
import { getStatementDoc } from "@/lib/admissions";
import { lagosToday } from "@/lib/accounts";
import { DocumentViewer } from "@/components/forms/document-viewer";
import { formatDate } from "@/lib/date";

export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Step 63: the Statement of Account for ?from=&to= in the document viewer; the same dates and reader as its route. */
export default async function StatementViewPage(props: { params: Promise<{ accountId: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  await requireCan("billing.history");
  const { accountId } = await props.params;
  const q = await props.searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) notFound();
  const from = q.from && DATE.test(q.from) ? q.from : undefined;
  const to = q.to && DATE.test(q.to) ? q.to : undefined;
  const doc = await getStatementDoc(getCashierDb(), accountId, from ?? "1900-01-01", to ?? lagosToday());
  if (!doc) notFound();

  return (
    <div className="fixed inset-0 z-40 flex flex-col">
      <DocumentViewer
        source={{ kind: "statement", accountId, from, to }}
        title="Statement of Account"
        patientName={doc.displayName}
        hospitalNumber={doc.hospitalNo}
        date={from ? `${formatDate(from)} – ${formatDate(doc.to)}` : `Up to ${formatDate(doc.to)}`}
        filename={`Statement_${doc.hospitalNo.replace(/\//g, "-")}_${doc.to}`}
      />
    </div>
  );
}
