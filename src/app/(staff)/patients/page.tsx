import { Suspense } from "react";
import { allows, requireCan } from "@/lib/authz";
import { PatientsView } from "@/components/patients/patients-view";

export const dynamic = "force-dynamic";

export default async function PatientsPage() {
  const { role } = await requireCan("patients.search");
  // What the page offers; the API strips the fields themselves (src/lib/patient-summary.ts).
  const access = {
    register: allows(role, "patients.register"),
    editIdentity: allows(role, "patients.editIdentity"),
    clinical: allows(role, "clinical.read"),
    clinicalWrite: allows(role, "clinical.write"),
    // Step 42: the Payments tab and receipts, read-only for reception.
    ledger: allows(role, "billing.history"),
    export: allows(role, "patients.export"),
    delete: allows(role, "patients.delete"),
  };

  return (
    <Suspense fallback={null}>
      <PatientsView access={access} />
    </Suspense>
  );
}
