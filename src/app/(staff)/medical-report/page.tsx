import { notFound, redirect } from "next/navigation";
import { listFormRecords } from "@/lib/form-records";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/date";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { formEditHref, formNewHref } from "@/lib/routes";
import { LocalWork } from "@/components/offline/local-work";
import { FileText } from "lucide-react";
import {
  createMedicalReportDraftRecord,
  getMedicalReportFormRecord,
} from "@/lib/actions/medical-report-form";
import { allows, requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import { MedicalReportEditor } from "@/components/medical-report/medical-report-editor";

export const dynamic = "force-dynamic";

export default async function MedicalReportPage(props: {
  searchParams: Promise<{ recordId?: string; new?: string }>;
}) {
  const session = await requireCan("clinical.read");
  const canEdit = allows(session.role, "clinical.write");
  const searchParams = await props.searchParams;

  if (searchParams.new === "1") {
    const { recordId } = await createMedicalReportDraftRecord();
    redirect(`/medical-report?recordId=${recordId}`);
  }

  if (searchParams.recordId) {
    const record = await getMedicalReportFormRecord(searchParams.recordId);
    if (!record) {
      notFound();
    }
    await logEvent({
      category: "records",
      action: "record.viewed",
      summary: `${session.user.name} viewed medical report for ${record.patient.surname}, ${record.patient.firstNames} (${record.patient.hospitalNumber})`,
      actorId: session.user.id,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: record.recordId,
      metadata: { formType: "medical_report", hospitalNumber: record.patient.hospitalNumber },
    });
    return <MedicalReportEditor key={record.recordId} initial={record} />; // Step 56: a new record is a new editor
  }

  const rows = await listFormRecords("medical_report");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Medical Reports</h1>
          <p className="text-sm text-muted-foreground">
            Create, edit, and export official hospital medical reports.
          </p>
        </div>
        {canEdit ? (
        <Button asChild>
          <Link href={formNewHref("medical_report")} prefetch={false}>
            <FileText className="mr-2 h-4 w-4" />
            New medical report
          </Link>
        </Button>
        ) : null}
      </div>

      <LocalWork type="medical_report" />

      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <FileText className="h-10 w-10 text-muted-foreground/50" />
              <p className="mt-3 text-sm font-medium">No medical reports yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Click "New medical report" above to create your first report.
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2 p-3 sm:p-4">
              {rows.map((row) => (
                <li key={row.id}>
                  <Link
                    href={formEditHref("medical_report", row.id)}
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
