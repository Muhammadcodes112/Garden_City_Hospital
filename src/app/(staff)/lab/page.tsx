import { forbidden, notFound, redirect } from "next/navigation";
import { listFormRecords } from "@/lib/form-records";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/date";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { formEditHref } from "@/lib/routes";
import { withDoctorTitle } from "@/lib/doctor-title";
import { markReadFor } from "@/lib/notifications/in-app";
import { LocalWork } from "@/components/offline/local-work";
import { FlaskConical } from "lucide-react";
import { getLabFormRecord } from "@/lib/actions/lab-form";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import { LabFormEditor } from "@/components/lab/lab-form-editor";
import { LabResultsPanel } from "@/components/lab/lab-results-panel";
import { canViewForm } from "@/lib/permissions";
import { labPaymentFor, labResultsFor, raisedByLab } from "@/lib/lab/work";
import { LAB_TEST_BY_ID } from "@/lib/lab-tests/catalog";
import { frozenTestsFor } from "@/lib/lab/requests";
import { LabRequestSummary } from "@/components/lab/lab-request-summary";
import { db } from "@/db";

export const dynamic = "force-dynamic";

export default async function LabFormPage(props: {
  searchParams: Promise<{ recordId?: string; new?: string; patientId?: string }>;
}) {
  // Step 59: the lab opens lab requests too (read-only), and enters results under them.
  const session = await requireCan("lab.requests");
  const canEdit = allows(session.role, "clinical.write");
  const searchParams = await props.searchParams;

  // Step 61: a new request is made on the one lab request form (the lab's, from Step 60).
  if (searchParams.new === "1" || searchParams.patientId) {
    const p = searchParams.patientId && /^[0-9a-f-]{36}$/i.test(searchParams.patientId) ? `?patient=${searchParams.patientId}` : "";
    redirect(`/lab-requests/new${p}`);
  }

  if (searchParams.recordId) {
    const record = await getLabFormRecord(searchParams.recordId);
    if (!record) {
      notFound();
    }
    // Step 55/59: what the document is decides who opens it; the lab sees a request once the doctor finished it.
    if (!canViewForm(session, { kind: "lab", status: record.status }).ok) forbidden();
    await logEvent({
      category: "records",
      action: "record.viewed",
      summary: `${session.user.name} viewed lab request for ${record.patient.surname}, ${record.patient.firstNames} (${record.patient.hospitalNumber})`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: record.recordId,
      metadata: { formType: "lab", hospitalNumber: record.patient.hospitalNumber },
    });
    // Step 61: the doctor has now seen the results ("Results to review" on their dashboard).
    await markReadFor(session.user.id, record.recordId, "lab_result");
    const [results, byLab, payment, frozen] = await Promise.all([
      labResultsFor(db, [record.recordId]),
      raisedByLab(db, record.recordId),
      allows(session.role, "lab.paymentStatus") ? labPaymentFor(record.recordId) : null,
      frozenTestsFor(db, [record.recordId]),
    ]);
    // Step 60: a request the lab raised from its catalogue has no doctor's checklist to show.
    const catalogueTests = frozen.get(record.recordId) ?? [];
    // Step 61: a catalogue draft is finished on the form it was started on.
    if (catalogueTests.length && record.status === "draft" && canEdit) redirect(`/lab-requests/new?draft=${record.recordId}`);
    return (
      <div className="space-y-4">
        {catalogueTests.length ? (
          <LabRequestSummary
            patient={record.patient}
            indication={record.data.provisionalDiagnosis}
            collected={[record.data.collectionDate, record.data.collectionTime].filter(Boolean).join(" ")}
            tests={catalogueTests}
            requestedBy={byLab ? "Laboratory" : withDoctorTitle(record.data.referringDoctor)}
          />
        ) : (
          <LabFormEditor key={record.recordId} initial={record} />
        )}
        <LabResultsPanel
          recordId={record.recordId}
          tests={
            catalogueTests.length
              ? catalogueTests.map((t) => ({ id: t.id, label: t.name }))
              : record.data.testsSelected.map((id) => ({ id, label: LAB_TEST_BY_ID.get(id)?.label ?? id }))
          }
          entries={results.get(record.recordId) ?? []}
          canEnter={allows(session.role, "lab.work")}
          raisedByLab={byLab}
          payment={payment}
          completed={record.status === "completed"}
        />
      </div>
    ); // Step 56: a new record is a new editor
  }

  // The list of every lab request is the clinical team's; the lab works from its queue.
  if (!allows(session.role, "clinical.read")) redirect("/lab-requests");

  const rows = await listFormRecords("lab");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Laboratory Requests</h1>
          <p className="text-sm text-muted-foreground">
            Manage hospital laboratory request forms and print official records.
          </p>
        </div>
        {canEdit ? (
        <Button asChild>
          <Link href="/lab-requests/new" prefetch={false}>
            <FlaskConical className="mr-2 h-4 w-4" />
            New lab request
          </Link>
        </Button>
        ) : null}
      </div>

      <LocalWork type="lab" />

      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <FlaskConical className="h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 text-sm font-medium">No lab requests yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Click "New lab request" above to create your first lab request.
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2 p-3 sm:p-4">
              {rows.map((row) => (
                <li key={row.id}>
                  <Link
                    href={formEditHref("lab", row.id)}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 shadow-xs transition-colors hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate font-medium text-foreground">
                        {row.surname || row.firstNames
                          ? `${row.surname} ${row.firstNames}`.trim()
                          : "Unnamed Patient"}{" "}
                        <span className="text-xs text-muted-foreground">
                          ({row.hospitalNumber})
                        </span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Updated {formatDate(row.updatedAt)}
                      </span>
                    </div>
                    <Badge variant={row.status === "completed" ? "completed" : "draft"} className="shrink-0">
                      {row.status === "completed" ? "Completed" : "Draft"}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
