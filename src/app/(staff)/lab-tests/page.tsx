import type { Metadata } from "next";
import { requireCan } from "@/lib/authz";
import { allows } from "@/lib/permissions";
import { listLabTests } from "@/lib/lab/catalogue-server";
import { PageHeader } from "@/components/layout/page-header";
import { LabTestsTable } from "@/components/lab/lab-tests-table";

export const metadata: Metadata = { title: "Tests & prices | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

/** Step 60: the lab's priced catalogue. The lab reads it; a super admin sets the prices. */
export default async function LabTestsPage() {
  const session = await requireCan("lab.catalogue");
  const tests = await listLabTests();
  return (
    <div className="space-y-3">
      <PageHeader title="Tests & prices" count={tests.filter((t) => t.isActive).length} />
      <LabTestsTable tests={tests} canEdit={allows(session.role, "lab.catalogue.edit")} />
    </div>
  );
}
