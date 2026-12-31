"use client";

import { findMismatch } from "@/lib/patient-guard";
import { RecordMismatch } from "@/components/patients/record-mismatch";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Eye, Printer, Share2, Unlock } from "lucide-react";
import { toast } from "sonner";
import type { PatientFields } from "@/components/lab/patient-picker";
import { PageHeader } from "@/components/layout/page-header";
import { PatientStrip, usePatientStrip } from "@/components/forms/patient-strip";
import { BarButton, FormActionBar, leaveDateOnTab, type BarTone } from "@/components/forms/form-action-bar";
import { PreviewDialog, SignDialog } from "@/components/forms/sign-dialog";
import { SaveStatus } from "@/components/forms/save-status";
import { saveToClinicalHistory } from "@/lib/clinical-history-storage";
import { useFormAutosave } from "@/hooks/use-form-autosave";
import { formEditHref } from "@/lib/routes";
import { useConnection } from "@/components/offline/connection-pill";
import { MedicalReportLetterheadPreview } from "./medical-report-letterhead-preview";
import type { MedicalReportFormBundle } from "@/lib/actions/medical-report-form";
import { medicalReportPdfFilename } from "@/lib/pdf-templates/medical-report";
import { REPORT_TYPES, type MedicalReportData, type SectionKey } from "@/lib/validators/medical-report";
import { stripDoctorTitle } from "@/lib/doctor-title";
import { cn } from "@/lib/utils";
import { ShareDialog } from "@/components/forms/share-dialog";
import { ActiveShareLinks } from "@/components/forms/active-share-links";
import { SharedWithLine } from "@/components/forms/shared-with-line";
import { logFormDownload, reopenFormRecord } from "@/lib/actions/share";

type AutosavePayload = {
  patient: PatientFields;
  data: MedicalReportData;
};

type Props = {
  initial: MedicalReportFormBundle;
};

type Signature = MedicalReportData["doctorSignature"];

/** The six sections on screen, two columns, three rows. History is its own field (printed in Presenting Complaint / History). */
const SECTIONS: { key: SectionKey | "history"; label: string; required?: boolean }[] = [
  { key: "presentingComplaint", label: "Presenting complaint", required: true },
  { key: "history", label: "History" },
  { key: "examinationFindings", label: "Examination findings" },
  { key: "investigationsResults", label: "Investigations" },
  { key: "diagnosis", label: "Diagnosis", required: true },
  { key: "treatmentManagement", label: "Treatment and plan", required: true },
];

const field = "h-[34px] rounded-[8px] border border-[#E3E6E4] bg-white px-2.5 text-[13px] text-[#141917] outline-none placeholder:text-[#767E7A] focus:border-[#086639] disabled:bg-[#F7F8F7] disabled:text-[#4A524E] dark:bg-background dark:text-foreground";

/** A date with its label inside the box: a date input can't show a placeholder. */
function DateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  return (
    <label className={cn(field, "flex shrink-0 items-center gap-1.5 pr-1", disabled && "bg-[#F7F8F7]")}>
      <span className="text-[12px] text-[#767E7A]">{label}</span>
      <input type="date" aria-label={label} onKeyDown={leaveDateOnTab} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="w-[112px] bg-transparent text-[13px] outline-none disabled:text-[#4A524E]" />
    </label>
  );
}

/** Grows with what is written (from 74px); can also be dragged taller. */
function AutoTextarea({ value, onChange, disabled, label }: { value: string; onChange: (v: string) => void; disabled: boolean; label: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(74, el.scrollHeight)}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      rows={3}
      className="block min-h-[74px] w-full resize-y rounded-b-[10px] bg-transparent px-3 py-2 text-[13px] leading-[1.45] text-[#141917] outline-none disabled:text-[#4A524E] dark:text-foreground"
    />
  );
}

/**
 * Step 62: the medical report on one screen. The patient strip, then report type,
 * date and who saw the patient, then six sections in two columns, then follow-up and
 * review date, with a pinned bar: Save draft, Preview, Print, Sign & complete (F9).
 * The printed layout is unchanged (src/lib/pdf-templates/medical-report.ts).
 */
export function MedicalReportEditor({ initial }: Props) {
  const router = useRouter();
  // Step 37: a nurse reads the form; only a doctor (or super admin) edits, completes, shares or reopens it.
  const canEdit = initial.canEdit;
  const locked = initial.status === "completed" || !canEdit;
  const [patient, setPatient] = useState<PatientFields>(initial.patient);
  // "Seen by" starts as the doctor writing it.
  const [data, setData] = useState<MedicalReportData>(() => (locked || initial.data.doctorName ? initial.data : { ...initial.data, doctorName: stripDoctorTitle(initial.userName) }));
  // Step 56: the record this editor's state was loaded for; it must stay the record in the URL.
  const [loadedRecord] = useState(initial.recordId);
  const mismatch = findMismatch(initial.recordId, [loadedRecord], "form editor");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareRefreshKey, setShareRefreshKey] = useState(0);
  const [reopening, setReopening] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Step 62: signed here: locked from then on, also after the sync (a form started on this PC opened as a draft).
  const [signed, setSigned] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [signOpen, setSignOpen] = useState(false);

  const getPayload = useCallback((): AutosavePayload => ({ patient, data }), [patient, data]);

  const applyPayload = useCallback((p: AutosavePayload) => {
    setPatient(p.patient);
    setData(p.data);
  }, []);

  // Step 54: saved to this PC first, then online through the sync queue.
  const autosave = useFormAutosave({
    formType: "medical_report",
    recordId: initial.recordId,
    enabled: !locked,
    getPayload,
    serverVersion: initial.version,
    applyPayload,
  });
  const { scheduleSave } = autosave;
  // Completed on this PC and waiting to go online: locked like a completed form.
  const readOnly = locked || autosave.completingOffline || signed;
  // Made on this PC and never yet opened from the server: sharing needs the online record.
  const onServer = initial.version !== null;

  useEffect(() => {
    if (!readOnly) scheduleSave();
  }, [patient, data, readOnly, scheduleSave]);

  const strip = usePatientStrip(patient);
  const online = useConnection() === "online";

  const text = (key: SectionKey | "history") => (key === "history" ? (data.history ?? "") : data.sections[key].content);
  function setText(key: SectionKey | "history", value: string) {
    if (key === "history") return setData((d) => ({ ...d, history: value }));
    setData((d) => ({ ...d, sections: { ...d.sections, [key]: { enabled: true, content: value } } }));
  }

  const missing: string[] = [];
  if (!patient.surname.trim() || !patient.firstNames.trim()) missing.push("the patient");
  if (!data.doctorName.trim()) missing.push("seen by");
  for (const s of SECTIONS) if (s.required && !text(s.key).trim()) missing.push(s.label.toLowerCase());

  async function send(sig: NonNullable<Signature>) {
    const next: MedicalReportData = { ...data, doctorSignature: sig };
    setData(next);
    setCompleteError(null);
    setBusy(true);
    try {
      const res = await autosave.complete({ patient, data: next });
      if (!res.ok) {
        setCompleteError(res.error);
        toast.error(res.error);
        return;
      }
      setSigned(true);
      if (next.sections.diagnosis.content.trim()) saveToClinicalHistory(next.sections.diagnosis.content);
      if (next.sections.examinationFindings.content.trim()) saveToClinicalHistory(next.sections.examinationFindings.content);
      if (res.queued) {
        toast.success(online ? "Signed. Sending…" : "Completed on this PC. It goes online when the internet returns.");
        return;
      }
      toast.success("Report signed and completed.");
      // Started on this PC: open the online record, signed.
      if (onServer) router.refresh();
      else router.replace(formEditHref("medical_report", initial.recordId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not complete report";
      setCompleteError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  function signAndComplete() {
    const saved: NonNullable<Signature> | null = initial.savedSignatureUrl ? { mode: "image", data: initial.savedSignatureUrl } : null;
    const sig = data.doctorSignature?.data ? data.doctorSignature : saved;
    if (!sig) return setSignOpen(true);
    void send(sig);
  }

  async function handleReopen() {
    setReopening(true);
    try {
      await reopenFormRecord(initial.recordId);
      toast.success("Form unlocked for editing");
      router.refresh();
    } catch (err) {
      console.error("Failed to reopen form:", err);
      toast.error("Failed to unlock form");
    } finally {
      setReopening(false);
    }
  }

  const pdfFilename = medicalReportPdfFilename(patient, data.reportDate);

  if (mismatch) return <RecordMismatch mismatch={mismatch} />;

  let state: string;
  let tone: BarTone = "ok";
  if (readOnly) {
    tone = "muted";
    state = !canEdit ? `${initial.status === "completed" ? "Completed" : "Draft"} · view only` : autosave.completingOffline ? (online ? "Signed · sending…" : "Completed on this PC · goes online when the internet returns") : "Signed and completed";
  } else if (completeError) {
    tone = "danger";
    state = completeError;
  } else if (missing.length) {
    tone = "missing";
    state = `Still needed: ${missing.join(" · ")}`;
  } else {
    state = "All required sections filled";
  }

  const type = REPORT_TYPES.find((t) => t.value === data.reportType);

  return (
    <div className="flex flex-col gap-3 pb-[60px]">
      <PageHeader title="Medical report" actions={<SaveStatus autosave={autosave} />} />

      <PatientStrip patient={patient} info={strip} onPatientChange={setPatient} disabled={readOnly} />

      <div className="flex flex-wrap gap-3">
        <select
          data-after-patient
          aria-label="Report type"
          value={type ? type.value : ""}
          onChange={(e) => {
            const t = REPORT_TYPES.find((r) => r.value === e.target.value);
            if (t) setData((d) => ({ ...d, reportType: t.value, reportTitle: t.title }));
          }}
          disabled={readOnly}
          className={cn(field, "w-[190px] px-2", !type && "text-[#767E7A]")}
        >
          {!type ? <option value="">{data.reportTitle || "Report type"}</option> : null}
          {REPORT_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <DateField label="Date" value={data.reportDate} onChange={(v) => setData((d) => ({ ...d, reportDate: v }))} disabled={readOnly} />
        <input aria-label="Seen by" placeholder="Seen by" value={data.doctorName} onChange={(e) => setData((d) => ({ ...d, doctorName: e.target.value }))} disabled={readOnly} className={cn(field, "min-w-[160px] flex-1")} />
        {/* The printed letter's own fields, for the types that print them. */}
        {data.reportType === "discharge" ? (
          <>
            <DateField label="Admitted" value={data.admissionDate} onChange={(v) => setData((d) => ({ ...d, admissionDate: v }))} disabled={readOnly} />
            <DateField label="Discharged" value={data.dischargeDate} onChange={(v) => setData((d) => ({ ...d, dischargeDate: v }))} disabled={readOnly} />
          </>
        ) : null}
        {data.reportType === "referral" ? (
          <input aria-label="Addressed to" placeholder="Addressed to (e.g. The Consultant Cardiologist, UPTH)" value={data.addressee === "To Whom It May Concern" ? "" : data.addressee} onChange={(e) => setData((d) => ({ ...d, addressee: e.target.value || "To Whom It May Concern" }))} disabled={readOnly} className={cn(field, "min-w-[220px] flex-1")} />
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-2">
        {SECTIONS.map((s) => (
          <section key={s.key} className="rounded-[10px] border border-[#E3E6E4] bg-white focus-within:border-[#086639] dark:bg-card">
            <header className="flex h-7 items-center rounded-t-[10px] border-b border-[#EEF0EF] bg-[#F7F8F7] px-3 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#4A524E] dark:bg-muted">
              {s.label}
              {s.required ? <span className="ml-0.5 text-[#B12121]" aria-label="required">*</span> : null}
            </header>
            <AutoTextarea label={s.label} value={text(s.key)} onChange={(v) => setText(s.key, v)} disabled={readOnly} />
          </section>
        ))}
      </div>

      <div className="flex gap-3">
        <input aria-label="Follow-up instructions" placeholder="Follow-up instructions" value={data.followUp ?? ""} onChange={(e) => setData((d) => ({ ...d, followUp: e.target.value }))} disabled={readOnly} className={cn(field, "min-w-0 flex-1")} />
        <DateField label="Review" value={data.reviewDate ?? ""} onChange={(v) => setData((d) => ({ ...d, reviewDate: v }))} disabled={readOnly} />
      </div>

      {onServer ? (
        <>
          <ActiveShareLinks recordId={initial.recordId} refreshKey={shareRefreshKey} />
          <SharedWithLine recordId={initial.recordId} refreshKey={shareRefreshKey} />
        </>
      ) : null}

      <FormActionBar
        state={state}
        tone={tone}
        primary={readOnly ? undefined : { label: "Sign & complete", onClick: signAndComplete, disabled: missing.length > 0, busy, title: missing.length ? `Still needed: ${missing.join(", ")}` : undefined }}
      >
        <BarButton onClick={() => setPreviewOpen(true)}>
          <Eye className="h-4 w-4" /> Preview
        </BarButton>
        <BarButton
          disabled={!onServer}
          title={onServer ? "Opens the printed report" : "Printing needs the report online: it goes there with the next sync"}
          onClick={() => window.open(`/api/forms/${initial.recordId}/pdf`, "_blank", "noopener")}
        >
          <Printer className="h-4 w-4" /> Print
        </BarButton>
        {readOnly && !autosave.completingOffline ? (
          <a
            href={`/api/forms/${initial.recordId}/pdf?download=1`}
            download={pdfFilename}
            onClick={() => {
              toast.info("Downloading PDF...");
              logFormDownload(initial.recordId);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[#E3E6E4] bg-white px-3 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] dark:bg-background dark:text-foreground"
          >
            <Download className="h-4 w-4" /> Download PDF
          </a>
        ) : null}
        {canEdit && onServer ? (
          <BarButton onClick={() => setShareOpen(true)}>
            <Share2 className="h-4 w-4" /> Share
          </BarButton>
        ) : null}
        {!readOnly ? <BarButton onClick={() => void autosave.flushSave().then(() => toast.success("Draft saved"))}>Save draft</BarButton> : null}
        {canEdit && initial.status === "completed" && !autosave.completingOffline ? (
          <BarButton disabled={reopening} onClick={handleReopen}>
            <Unlock className="h-4 w-4" /> {reopening ? "Reopening…" : "Edit"}
          </BarButton>
        ) : null}
      </FormActionBar>

      <PreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} title="Medical report">
        <MedicalReportLetterheadPreview patient={patient} data={data} isDraft={initial.status === "draft"} />
      </PreviewDialog>

      <SignDialog
        open={signOpen}
        onOpenChange={setSignOpen}
        action="Sign & complete"
        onSign={(sig) => {
          setSignOpen(false);
          void send(sig);
        }}
      />

      <ShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        recordId={initial.recordId}
        filename={pdfFilename}
        formType="medical_report"
        patientName={`${patient.surname}, ${patient.firstNames}`}
        hospitalNumber={patient.hospitalNumber}
        status={initial.status}
        onShared={() => setShareRefreshKey((k) => k + 1)}
      />
    </div>
  );
}
