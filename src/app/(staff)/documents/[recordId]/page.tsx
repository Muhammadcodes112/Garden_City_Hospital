import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { canViewForm } from "@/lib/permissions";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { logEvent, type ActorRole } from "@/lib/activity";
import { DocumentViewer } from "@/components/forms/document-viewer";
import { FORM_TYPE_LABELS, formEditHref } from "@/lib/routes";
import { allergyState } from "@/lib/allergies";
import { formatDate } from "@/lib/date";

export const dynamic = "force-dynamic";

export default async function DocumentViewPage({ params }: { params: Promise<{ recordId: string }> }) {
  const session = await requireCan("documents.open");
  const { recordId } = await params;

  const [row] = await db
    .select({
      id: formRecords.id,
      type: formRecords.type,
      status: formRecords.status,
      deletedAt: formRecords.deletedAt,
      updatedAt: formRecords.updatedAt,
      surname: patients.surname,
      firstNames: patients.firstNames,
      hospitalNumber: patients.hospitalNumber,
      allergies: patients.allergies,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .where(eq(formRecords.id, recordId));

  if (!row || row.deletedAt) notFound();

  // Step 63: the viewer's title bar.
  const titleBar = {
    title: FORM_TYPE_LABELS[row.type],
    patientName: `${row.surname}, ${row.firstNames}`,
    hospitalNumber: row.hospitalNumber,
    date: formatDate(row.updatedAt),
    status: row.status === "draft" ? ({ label: "Draft", tone: "amber" } as const) : ({ label: "Completed", tone: "green" } as const),
    filename: `${FORM_TYPE_LABELS[row.type].replace(/\s+/g, "")}_${row.hospitalNumber.replace(/\//g, "-")}`,
  };

  // Step 55: what the document is decides who may see it, the same answer as its preview, PDF and Messages.
  const access = canViewForm(session, { kind: row.type, status: row.status });
  if (!access.ok) {
    await logEvent({
      category: "records",
      action: "record.view_refused",
      summary: `${session.user.name} was refused a ${FORM_TYPE_LABELS[row.type].toLowerCase()} for ${row.hospitalNumber}: their role can't open it`,
      actorId: session.user.id,
      actorRoleAtTime: session.role as ActorRole,
      actorLabel: session.user.name,
      targetType: "form_record",
      targetId: row.id,
      metadata: { formType: row.type, status: row.status },
    });
    return (
      <div className="fixed inset-0 z-40 flex flex-col">
        <DocumentViewer
          source={{ kind: "form", recordId: row.id }}
          {...titleBar}
          unavailable={{ kind: "refused", message: access.reason }}
        />
      </div>
    );
  }

  await logEvent({
    category: "records",
    action: "record.viewed",
    summary: `${session.user.name} viewed record for ${row.surname}, ${row.firstNames} (${row.hospitalNumber})`,
    actorId: session.user.id,
    actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
    actorLabel: session.user.name,
    targetType: "form_record",
    targetId: row.id,
    metadata: {
      formType: row.type,
      hospitalNumber: row.hospitalNumber,
    },
  });

  const isSuperAdmin = (session.user as { role?: string }).role === "super_admin";
  // Step 55: on a prescription, the patient's allergies, for whoever gives or dispenses it.
  const allergies = row.type === "prescription" ? (row.allergies ?? "") : null;
  const state = allergies === null ? null : allergyState(allergies);

  return (
    <div className="fixed inset-0 z-40 flex flex-col">
      <DocumentViewer
        source={{ kind: "form", recordId: row.id }}
        {...titleBar}
        extra={
          state ? (
            <span className={state === "allergic" ? "font-semibold text-[#8A5A00]" : "text-[#4A524E]"}>
              {{ allergic: `Allergies: ${allergies!.trim()}`, none_known: "No known allergies", not_recorded: "Allergies not recorded · ask" }[state]}
            </span>
          ) : undefined
        }
        actions={
          isSuperAdmin ? (
            <Button asChild variant="outline" size="sm" className="h-[34px] gap-1.5">
              <Link href={formEditHref(row.type, row.id)}>
                <Pencil className="h-3.5 w-3.5" /> Edit
              </Link>
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
