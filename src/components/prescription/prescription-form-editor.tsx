"use client";

import { findMismatch } from "@/lib/patient-guard";
import { RecordMismatch } from "@/components/patients/record-mismatch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Eye, Share2, Unlock } from "lucide-react";
import { toast } from "sonner";
import type { PatientFields } from "@/components/lab/patient-picker";
import { PageHeader } from "@/components/layout/page-header";
import { PatientStrip, usePatientStrip } from "@/components/forms/patient-strip";
import { BarButton, FormActionBar, leaveDateOnTab, type BarTone } from "@/components/forms/form-action-bar";
import { PreviewDialog, SignDialog } from "@/components/forms/sign-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { saveToClinicalHistory } from "@/lib/clinical-history-storage";
import { SaveStatus } from "@/components/forms/save-status";
import { useFormAutosave } from "@/hooks/use-form-autosave";
import { formEditHref } from "@/lib/routes";
import { useConnection } from "@/components/offline/connection-pill";
import type { PrescriptionFormBundle } from "@/lib/actions/prescription-form";
import type { PrescriptionData } from "@/lib/validators/prescription";
import type { CatalogueDrug } from "@/lib/drug-search";
import { allergyConflicts, overrideCovers } from "@/lib/allergy-check";
import { stripDoctorTitle } from "@/lib/doctor-title";
import { prescriptionPdfFilename } from "@/lib/pdf-templates/prescription";
import { ShareDialog } from "@/components/forms/share-dialog";
import { ActiveShareLinks } from "@/components/forms/active-share-links";
import { SharedWithLine } from "@/components/forms/shared-with-line";
import { logFormDownload, reopenFormRecord } from "@/lib/actions/share";
import { PrescriptionLetterheadPreview } from "./prescription-letterhead-preview";
import { MedicationChart } from "./medication-chart";
import { MedicinesTable, isBlankItem } from "./medicines-table";

type AutosavePayload = {
  patient: PatientFields;
  data: PrescriptionData;
};

type Props = {
  initial: PrescriptionFormBundle;
};

type Signature = NonNullable<PrescriptionData["prescriberSignature"]>;

const field = "h-[34px] rounded-[8px] border border-[#E3E6E4] bg-white px-2.5 text-[13px] text-[#141917] outline-none placeholder:text-[#767E7A] focus:border-[#086639] disabled:bg-[#F7F8F7] disabled:text-[#4A524E] dark:bg-background dark:text-foreground";

/**
 * Step 62: the prescription on one screen, with no scrolling. The patient strip (with
 * the allergies, always), the diagnosis and date, the medicines as a table, one line
 * for the pharmacy, and a pinned bar: Save draft, Preview, Sign & send to pharmacy (F9).
 * The printed layout is unchanged (src/lib/pdf-templates/prescription.ts).
 */
export function PrescriptionFormEditor({ initial }: Props) {
  const router = useRouter();
  // Step 37: a nurse reads the form; only a doctor (or super admin) edits, completes, shares or reopens it.
  const canEdit = initial.canEdit;
  const locked = initial.status === "completed" || !canEdit;
  const [patient, setPatient] = useState<PatientFields>(initial.patient);
  const [data, setData] = useState<PrescriptionData>(initial.data);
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
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [catalogue, setCatalogue] = useState<CatalogueDrug[]>([]);
  // The prescription waiting for a signature while the sign dialog is open.
  const waiting = useRef<PrescriptionData | null>(null);

  const getPayload = useCallback((): AutosavePayload => ({ patient, data }), [patient, data]);

  const applyPayload = useCallback((p: AutosavePayload) => {
    setPatient(p.patient);
    setData(p.data);
  }, []);

  // Step 54: saved to this PC first, then online through the sync queue.
  const autosave = useFormAutosave({
    formType: "prescription",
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

  // The formulary, once, for every row's drug field.
  useEffect(() => {
    let live = true;
    fetch("/api/inventory")
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((d) => live && d.items && setCatalogue(d.items))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const strip = usePatientStrip(patient);
  const online = useConnection() === "online";
  const medicines = useMemo(() => data.items.filter((i) => !isBlankItem(i)), [data.items]);
  const conflicts = useMemo(() => (strip.state === "known" ? allergyConflicts(medicines, strip.allergies) : []), [medicines, strip]);
  const conflictNames = useMemo(() => new Set(conflicts.map((c) => c.drug)), [conflicts]);
  const overridden = conflicts.length > 0 && overrideCovers(conflicts, data.allergyOverride);

  // What is still missing, in the order the doctor fills the form.
  const missing: string[] = [];
  if (!patient.surname.trim() || !patient.firstNames.trim()) missing.push(patient.hospitalNumber ? "the patient's name" : "the patient");
  if (medicines.length === 0) missing.push("a medicine");
  medicines.forEach((m, i) => {
    const need = [!m.drugName.trim() && "a drug", !m.dose.trim() && "a dose", !m.frequency.trim() && "a frequency"].filter(Boolean);
    if (need.length) missing.push(`medicine ${i + 1} needs ${need.join(" and ")}`);
  });

  async function send(d: PrescriptionData) {
    const next: PrescriptionData = { ...d, prescriberName: d.prescriberName || stripDoctorTitle(initial.userName), items: d.items.filter((i) => !isBlankItem(i)) };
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
      if (next.clinicalNotes?.trim()) saveToClinicalHistory(next.clinicalNotes);
      if (res.queued) {
        toast.success(online ? "Signed. Sending to the pharmacy…" : "Signed on this PC. It goes to the pharmacy when the internet returns.");
        return;
      }
      toast.success("Signed and sent to the pharmacy.");
      // Started on this PC: open the online record, signed.
      if (onServer) router.refresh();
      else router.replace(formEditHref("prescription", initial.recordId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not send the prescription";
      setCompleteError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  function sign(d: PrescriptionData) {
    const saved: Signature | null = initial.savedSignatureUrl ? { mode: "image", data: initial.savedSignatureUrl } : null;
    const sig = d.prescriberSignature?.data ? d.prescriberSignature : saved;
    if (!sig) {
      waiting.current = d;
      setSignOpen(true);
      return;
    }
    void send({ ...d, prescriberSignature: sig });
  }

  function signAndSend() {
    if (conflicts.length && !overridden) {
      setReason(data.allergyOverride?.reason ?? "");
      setOverrideOpen(true);
      return;
    }
    sign(data);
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

  const pdfFilename = prescriptionPdfFilename(patient, data.prescriberDate);

  if (mismatch) return <RecordMismatch mismatch={mismatch} />;

  const count = `${medicines.length} medicine${medicines.length === 1 ? "" : "s"}`;
  let state: React.ReactNode;
  let tone: BarTone = "ok";
  if (readOnly) {
    tone = "muted";
    state = !canEdit ? `${initial.status === "completed" ? "Signed" : "Draft"} · view only` : autosave.completingOffline ? (online ? "Signed · sending to the pharmacy…" : "Signed on this PC · goes to the pharmacy when the internet returns") : `Signed and sent to the pharmacy · ${count}`;
  } else if (completeError) {
    tone = "danger";
    state = completeError;
  } else if (missing.length) {
    tone = "missing";
    state = `Still needed: ${missing.join(" · ")}`;
  } else if (conflicts.length && !overridden) {
    tone = "danger";
    state = `Allergy: ${conflicts.map((c) => `${c.drug} (allergic to ${c.allergy})`).join(", ")}. Sign & send asks for your reason.`;
  } else if (overridden) {
    tone = "missing";
    state = `${count} · allergy overridden: ${data.allergyOverride!.reason}`;
  } else if (strip.state !== "known") {
    tone = "missing";
    state = `${count} · ${strip.state === "loading" ? "checking allergies…" : "allergies not checked: no internet"}`;
  } else if (!strip.allergies) {
    tone = "missing";
    state = `${count} · allergies not asked: ask before sending`;
  } else {
    state = `${count} · allergy check passed`;
  }

  return (
    <div className="flex flex-col gap-3 pb-[60px]">
      <PageHeader title="Prescription" actions={<SaveStatus autosave={autosave} />} />

      <PatientStrip patient={patient} info={strip} onPatientChange={setPatient} disabled={readOnly} />

      <div className="flex gap-3">
        <input
          data-after-patient
          aria-label="Diagnosis / indication"
          placeholder="Diagnosis / indication"
          value={data.clinicalNotes}
          onChange={(e) => setData((d) => ({ ...d, clinicalNotes: e.target.value }))}
          disabled={readOnly}
          className={`${field} min-w-0 flex-1`}
        />
        <input aria-label="Date" type="date" onKeyDown={leaveDateOnTab} value={data.prescriberDate} onChange={(e) => setData((d) => ({ ...d, prescriberDate: e.target.value }))} disabled={readOnly} className={`${field} w-[116px] px-2`} />
      </div>

      <section className="rounded-[10px] border border-[#E3E6E4] bg-white dark:bg-card">
        <header className="flex h-9 items-center gap-2 border-b border-[#EEF0EF] px-3">
          <h2 className="text-[13px] font-semibold text-[#141917] dark:text-foreground">Medicines</h2>
          <span className={`text-[12px] tabular-nums ${medicines.length ? "text-[#4A524E]" : "text-[#A7AFAB]"}`}>{medicines.length}</span>
          {!readOnly ? <span className="ml-auto text-[11px] text-[#767E7A]">Tab moves across · Enter adds a medicine</span> : null}
        </header>
        <MedicinesTable items={data.items} onChange={(items) => setData((d) => ({ ...d, items }))} catalogue={catalogue} conflicts={conflictNames} readOnly={readOnly} />
      </section>

      <input
        aria-label="Notes for the pharmacy"
        placeholder="Notes for the pharmacy (optional)"
        value={data.pharmacyNotes ?? ""}
        onChange={(e) => setData((d) => ({ ...d, pharmacyNotes: e.target.value }))}
        disabled={readOnly}
        className={field}
      />

      {onServer ? (
        <>
          <ActiveShareLinks recordId={initial.recordId} refreshKey={shareRefreshKey} />
          <SharedWithLine recordId={initial.recordId} refreshKey={shareRefreshKey} />
        </>
      ) : null}
      {/* Doses are given against a signed prescription; a draft has nothing to chart. */}
      {onServer && initial.status === "completed" ? <MedicationChart recordId={initial.recordId} items={data.items} canRecord={initial.canAdminister} /> : null}

      <FormActionBar
        state={state}
        tone={tone}
        primary={readOnly ? undefined : { label: "Sign & send to pharmacy", onClick: signAndSend, disabled: missing.length > 0, busy, title: missing.length ? `Still needed: ${missing.join(", ")}` : undefined }}
      >
        <BarButton onClick={() => setPreviewOpen(true)}>
          <Eye className="h-4 w-4" /> Preview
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

      <PreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} title="Prescription">
        <PrescriptionLetterheadPreview patient={patient} data={data} isDraft={!readOnly} />
      </PreviewDialog>

      <SignDialog
        open={signOpen}
        onOpenChange={setSignOpen}
        action="Sign & send to pharmacy"
        onSign={(sig) => {
          setSignOpen(false);
          if (waiting.current) void send({ ...waiting.current, prescriberSignature: sig });
          waiting.current = null;
        }}
      />

      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#B12121]">Recorded allergy</DialogTitle>
            <DialogDescription>
              {patient.firstNames || "The patient"} is recorded as allergic to {strip.allergies}.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-[13px]">
            {conflicts.map((c) => (
              <li key={c.drug} className="rounded-[8px] bg-[#B12121]/[0.06] px-3 py-2 text-[#B12121]">
                <b>{c.drug}</b> · allergic to {c.allergy}
              </li>
            ))}
          </ul>
          <label className="block text-[13px] font-medium text-[#141917] dark:text-foreground">
            To prescribe it anyway, give your reason. It is kept with the prescription and in the activity log.
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus className="mt-1.5 w-full rounded-[8px] border border-[#E3E6E4] p-2 text-[13px] outline-none focus:border-[#086639] dark:bg-background" />
          </label>
          <DialogFooter>
            <BarButton onClick={() => setOverrideOpen(false)}>Change the drug</BarButton>
            <button
              type="button"
              disabled={reason.trim().length < 5}
              onClick={() => {
                const next = { ...data, allergyOverride: { reason: reason.trim(), drugs: conflicts.map((c) => c.drug) } };
                setOverrideOpen(false);
                sign(next);
              }}
              className="inline-flex h-9 items-center rounded-[8px] bg-[#141917] px-4 text-[13px] font-semibold text-white hover:bg-black disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]"
            >
              Prescribe anyway
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        recordId={initial.recordId}
        filename={pdfFilename}
        formType="prescription"
        patientName={`${patient.surname}, ${patient.firstNames}`}
        hospitalNumber={patient.hospitalNumber}
        status={initial.status}
        onShared={() => setShareRefreshKey((k) => k + 1)}
      />
    </div>
  );
}
