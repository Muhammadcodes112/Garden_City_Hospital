import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireCan } from "@/lib/authz";
import { listLabTests } from "@/lib/lab/catalogue-server";
import { labDraft } from "@/lib/lab/requests";
import { PageHeader } from "@/components/layout/page-header";
import { LabRequestForm } from "@/components/lab/lab-request-form";

export const metadata: Metadata = { title: "New lab request | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

/** Step 60: the lab raises its own request from the priced catalogue (or finishes a draft). */
export default async function NewLabRequestPage(props: { searchParams: Promise<{ draft?: string }> }) {
  await requireCan("lab.work");
  const { draft: draftId } = await props.searchParams;
  const [tests, draft] = await Promise.all([
    listLabTests({ activeOnly: true }),
    draftId && /^[0-9a-f-]{36}$/i.test(draftId) ? labDraft(draftId) : Promise.resolve(null),
  ]);
  if (draftId && !draft) notFound();
  return (
    <div className="space-y-3">
      <PageHeader title={draft ? "Lab request (draft)" : "New lab request"} />
      <LabRequestForm key={draft?.id ?? "new"} tests={tests} draft={draft} />
    </div>
  );
}
