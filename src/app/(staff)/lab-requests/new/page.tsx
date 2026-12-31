import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { withDoctorTitle } from "@/lib/doctor-title";
import { listLabTests } from "@/lib/lab/catalogue-server";
import { RAISED_BY_LAB } from "@/lib/lab/labels";
import { labDraft, mayFinishDraft } from "@/lib/lab/requests";
import { PageHeader } from "@/components/layout/page-header";
import { LabRequestForm, type Found } from "@/components/lab/lab-request-form";

export const metadata: Metadata = { title: "New lab request | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Step 60: a lab request from the priced catalogue (or a draft finished).
 * Step 61: the one form for both callers, the lab and a doctor. `?patient=`
 * starts it against a patient already open; otherwise the patient search has focus.
 */
export default async function NewLabRequestPage(props: { searchParams: Promise<{ draft?: string; patient?: string }> }) {
  const session = await requireCan("lab.order");
  const { draft: draftId, patient: patientId } = await props.searchParams;
  const [tests, draft, opened] = await Promise.all([
    listLabTests({ activeOnly: true }),
    draftId && UUID.test(draftId) ? labDraft(draftId) : Promise.resolve(null),
    !draftId && patientId && UUID.test(patientId)
      ? db
          .select({ id: patients.id, surname: patients.surname, firstNames: patients.firstNames, hospitalNumber: patients.hospitalNumber, age: patients.age, sex: patients.sex })
          .from(patients)
          .where(eq(patients.id, patientId))
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
  ]);
  if (draftId && !draft) notFound();
  if (draft && !mayFinishDraft(session.role, session.user.id, draft)) forbidden();
  const initialPatient: Found | null = opened && !opened.hospitalNumber.startsWith("DRAFT-") ? opened : null;
  const caller = session.role === "doctor" ? "doctor" : "laboratory";
  return (
    <div className="space-y-3">
      <PageHeader title={draft ? "Lab request (draft)" : "New lab request"} />
      <LabRequestForm
        key={draft?.id ?? initialPatient?.id ?? "new"}
        tests={tests}
        draft={draft}
        caller={caller}
        raisedBy={caller === "doctor" ? `Requested by ${withDoctorTitle(session.user.name)}: their name and signature go on the printout` : RAISED_BY_LAB}
        initialPatient={initialPatient}
      />
    </div>
  );
}
