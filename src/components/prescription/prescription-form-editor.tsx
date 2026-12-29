"use client";

import { findMismatch } from "@/lib/patient-guard";
import { RecordMismatch } from "@/components/patients/record-mismatch";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2, ArrowUp, ArrowDown, Pill, StickyNote } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PatientPicker, type PatientFields } from "@/components/lab/patient-picker";
import { DrugPicker } from "@/components/prescription/drug-picker";
import type { DrugForm } from "@/lib/formulary";
import { SignaturePad } from "@/components/forms/signature-pad";
import { FindingsSuggestField } from "@/components/forms/findings-suggest";
import { saveToClinicalHistory } from "@/lib/clinical-history-storage";
import { SaveStatus } from "@/components/forms/save-status";
import { useFormAutosave } from "@/hooks/use-form-autosave";
import {
  getDrugAutocompleteSuggestions,
  type PrescriptionFormBundle,
} from "@/lib/actions/prescription-form";
import {
  DOSAGE_FORMS,
  ROUTES,
  type PrescriptionData,
  type PrescriptionItem,
} from "@/lib/validators/prescription";
import { prescriptionPdfFilename } from "@/lib/pdf-templates/prescription";

import { ShareDialog } from "@/components/forms/share-dialog";
import { ActiveShareLinks } from "@/components/forms/active-share-links";
import { SharedWithLine } from "@/components/forms/shared-with-line";
import { logFormDownload, reopenFormRecord } from "@/lib/actions/share";
import { Download, Share2, Unlock, Eye } from "lucide-react";
import { toast } from "sonner";
import { PrescriptionLetterheadPreview } from "./prescription-letterhead-preview";
import { MedicationChart } from "./medication-chart";

type AutosavePayload = {
  patient: PatientFields;
  data: PrescriptionData;
};

type Props = {
  initial: PrescriptionFormBundle;
};

/** The prescription's dosage form for each formulary form (IV ones are injections given IV). */
const PICKER_DOSAGE_FORM: Record<DrugForm, string> = {
  tablet: "tablet",
  capsule: "capsule",
  syrup: "syrup",
  suspension: "suspension",
  injection: "injection",
  iv_antibiotic: "injection",
  iv_fluid: "other",
};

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
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareRefreshKey, setShareRefreshKey] = useState(0);
  const [reopening, setReopening] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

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
  const readOnly = locked || autosave.completingOffline;
  // Made on this PC and never yet opened from the server: sharing needs the online record.
  const onServer = initial.version !== null;

  useEffect(() => {
    if (!readOnly) scheduleSave();
  }, [patient, data, readOnly, scheduleSave]);

  function addItem() {
    setData((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          id: crypto.randomUUID(),
          drugName: "",
          strength: "",
          dosageForm: "tablet",
          dose: "",
          route: "oral",
          frequency: "",
          duration: "",
          quantity: "",
          unitPrice: 0,
          instructions: "",
        },
      ],
    }));
  }

  function removeItem(index: number) {
    setData((prev) => ({
      ...prev,
      items: prev.items.filter((_, i) => i !== index),
    }));
  }

  function moveItem(index: number, direction: "up" | "down") {
    const newItems = [...data.items];
    const targetIdx = direction === "up" ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= newItems.length) return;
    const temp = newItems[index]!;
    newItems[index] = newItems[targetIdx]!;
    newItems[targetIdx] = temp;
    setData((prev) => ({ ...prev, items: newItems }));
  }

  function updateItem(index: number, field: keyof PrescriptionItem, value: string) {
    setData((prev) => {
      const newItems = [...prev.items];
      const item = { ...newItems[index]! };
      (item as Record<string, unknown>)[field] = value;
      newItems[index] = item;
      return { ...prev, items: newItems };
    });
  }

  async function handleComplete() {
    setCompleteError(null);
    try {
      const res = await autosave.complete();
      if (!res.ok) {
        setCompleteError(res.error);
        toast.error(res.error);
        return;
      }
      if (data.clinicalNotes?.trim()) {
        saveToClinicalHistory(data.clinicalNotes);
      }
      if (res.queued) {
        toast.success("Completed on this PC. It goes online when the internet returns.");
        return;
      }
      toast.success("Prescription marked as completed!");
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not complete form";
      setCompleteError(msg);
      toast.error(msg);
    }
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

  function handleDownloadClick() {
    toast.info("Downloading PDF...");
    logFormDownload(initial.recordId);
  }

  if (mismatch) return <RecordMismatch mismatch={mismatch} />;

  return (
    <div className="flex flex-col gap-6 pb-24">
      {/* MOBILE LIVE PREVIEW TOGGLE CONTAINER AT VERY TOP */}
      {mobilePreviewOpen ? (
        <div className="lg:hidden my-2 p-2 bg-slate-900 rounded-lg border border-slate-800">
          <div className="text-xs font-semibold text-slate-400 mb-2 px-2 flex items-center justify-between">
            <span>Live Letterhead Preview</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[10px] text-slate-400 hover:text-white"
              onClick={() => setMobilePreviewOpen(false)}
            >
              Close Preview
            </Button>
          </div>
          <PrescriptionLetterheadPreview patient={patient} data={data} isDraft={!readOnly} />
        </div>
      ) : null}

      {/* ACTION BAR */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SaveStatus autosave={autosave} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="lg:hidden"
            onClick={() => setMobilePreviewOpen(!mobilePreviewOpen)}
          >
            <Eye className="mr-1.5 h-4 w-4" />
            {mobilePreviewOpen ? "Hide Live Preview" : "Live Preview"}
          </Button>
          {readOnly && !autosave.completingOffline ? (
            <Button asChild variant="outline">
              <a
                href={`/api/forms/${initial.recordId}/pdf?download=1`}
                download={pdfFilename}
                onClick={handleDownloadClick}
              >
                <Download className="mr-1.5 h-4 w-4" /> Download PDF
              </a>
            </Button>
          ) : null}
          {canEdit && onServer ? (
          <Button type="button" variant="outline" onClick={() => setShareOpen(true)}>
            <Share2 className="mr-1.5 h-4 w-4" /> Share
          </Button>
          ) : null}
          {!canEdit ? (
            <Badge variant={initial.status === "completed" ? "completed" : "draft"}>{initial.status === "completed" ? "Completed" : "Draft"} · view only</Badge>
          ) : !readOnly ? (
            <Button type="button" onClick={handleComplete}>
              Mark as Completed
            </Button>
          ) : autosave.completingOffline ? (
            <Badge variant="completed">Completed on this PC</Badge>
          ) : (
            <div className="flex items-center gap-2">
              <Badge variant="completed">Completed</Badge>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={reopening}
                onClick={handleReopen}
                className="gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Unlock className="h-3.5 w-3.5" /> {reopening ? "Reopening..." : "Edit"}
              </Button>
            </div>
          )}
        </div>
      </div>
      {completeError ? (
        <p className="text-sm text-destructive" role="alert">
          {completeError}
        </p>
      ) : null}


      {/* TWO-COLUMN LAYOUT: EDITOR LEFT, LIVE PREVIEW RIGHT */}
      <div className="grid gap-6 grid-cols-1 lg:grid-cols-12 items-start">
        {/* LEFT PANE: FORM INPUTS */}
        <div className="lg:col-span-7 flex flex-col gap-6">
          <Card>
        <CardHeader>
          <CardTitle>Patient</CardTitle>
        </CardHeader>
        <CardContent>
          <PatientPicker patient={patient} onPatientChange={setPatient} disabled={readOnly} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
            <StickyNote className="h-5 w-5 text-brand-green" /> Clinical Notes / Diagnosis / Findings
          </CardTitle>
        </CardHeader>
        <CardContent>
          <FindingsSuggestField
            value={data.clinicalNotes}
            onChange={(val) => setData((d) => ({ ...d, clinicalNotes: val }))}
            placeholder="e.g. Hypertension, Headache x2 days. BP 130/85, Temp 37.2°C."
            disabled={readOnly}
            rows={3}
            mode="all"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm sm:text-base">
            <Pill className="h-5 w-5 text-brand-green" /> Prescribed Medications ({data.items.length})
          </CardTitle>
          {!readOnly ? (
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" onClick={addItem} variant="outline" className="text-xs h-8">
                <Plus className="mr-1 h-3.5 w-3.5" /> Add Blank Row
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-4">
            {data.items.map((item, index) => (
              <div
                key={item.id ?? index}
                className="rounded-lg border border-border p-4 space-y-3 bg-card"
              >
                <div className="flex items-center justify-between font-medium">
                  <span>Medication #{index + 1}</span>
                  {!readOnly ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        disabled={index === 0}
                        onClick={() => moveItem(index, "up")}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        disabled={index === data.items.length - 1}
                        onClick={() => moveItem(index, "down")}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-destructive"
                        onClick={() => removeItem(index)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
                <div>
                  <Label>Drug Name</Label>
                  <DrugPicker
                    value={item.drugName}
                    selectedId={item.inventoryItemId}
                    onType={(val) => {
                      // Editing the name breaks the link to the catalogue drug it was chosen from.
                      setData((prev) => {
                        const nextItems = [...prev.items];
                        nextItems[index] = { ...nextItems[index]!, drugName: val, inventoryItemId: undefined };
                        return { ...prev, items: nextItems };
                      });
                    }}
                    onSelect={(drug) => {
                      setData((prev) => {
                        const nextItems = [...prev.items];
                        const cur = nextItems[index]!;
                        nextItems[index] = {
                          ...cur,
                          inventoryItemId: drug.id,
                          drugName: drug.name,
                          // Strength is its own field: two strengths are two catalogue rows.
                          strength: drug.strength || "",
                          dosageForm: drug.form ? PICKER_DOSAGE_FORM[drug.form] : cur.dosageForm,
                          route: drug.form === "iv_antibiotic" || drug.form === "iv_fluid" ? "IV" : cur.route,
                          frequency: drug.defaultFrequency || cur.frequency,
                          duration: drug.defaultDuration || cur.duration,
                          unitPrice: drug.unitPrice,
                        };
                        return { ...prev, items: nextItems };
                      });
                    }}
                    disabled={readOnly}
                  />
                </div>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
                  <div>
                    <Label>Strength</Label>
                    <Input
                      value={item.strength}
                      onChange={(e) => updateItem(index, "strength", e.target.value)}
                      placeholder="500mg"
                      disabled={readOnly}
                    />
                  </div>
                  <div>
                    <Label>Form</Label>
                    <select
                      value={item.dosageForm}
                      onChange={(e) => updateItem(index, "dosageForm", e.target.value)}
                      disabled={readOnly}
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                    >
                      {DOSAGE_FORMS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label>Dose</Label>
                    <Input
                      value={item.dose}
                      onChange={(e) => updateItem(index, "dose", e.target.value)}
                      placeholder="1 cap"
                      disabled={readOnly}
                    />
                  </div>
                  <div>
                    <Label>Route</Label>
                    <select
                      value={item.route}
                      onChange={(e) => updateItem(index, "route", e.target.value)}
                      disabled={readOnly}
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                    >
                      {ROUTES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
                  <div>
                    <Label>Frequency</Label>
                    <Input
                      value={item.frequency}
                      onChange={(e) => updateItem(index, "frequency", e.target.value)}
                      placeholder="8-hourly"
                      disabled={readOnly}
                    />
                  </div>
                  <div>
                    <Label>Duration</Label>
                    <Input
                      value={item.duration}
                      onChange={(e) => updateItem(index, "duration", e.target.value)}
                      placeholder="5 days"
                      disabled={readOnly}
                    />
                  </div>
                  <div>
                    <Label>Qty</Label>
                    <Input
                      value={item.quantity}
                      onChange={(e) => updateItem(index, "quantity", e.target.value)}
                      placeholder="15"
                      disabled={readOnly}
                    />
                  </div>
                </div>
                <div>
                  <Label>Instructions</Label>
                  <Input
                    value={item.instructions}
                    onChange={(e) => updateItem(index, "instructions", e.target.value)}
                    placeholder="Take after meals"
                    disabled={readOnly}
                  />
                </div>
              </div>
            ))}
          </div>

          {!readOnly ? (
            <Button type="button" variant="outline" className="w-full" onClick={addItem}>
              <Plus className="mr-1 h-4 w-4" /> Add Another Medication
            </Button>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Signatures & Authorization</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-4 border-b border-border pb-4">
            <h4 className="font-semibold text-sm">Prescriber Details</h4>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="prescriber-name">Prescriber's Name</Label>
                <Input
                  id="prescriber-name"
                  value={data.prescriberName}
                  onChange={(e) => setData((d) => ({ ...d, prescriberName: e.target.value }))}
                  disabled={readOnly}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="prescriber-date">Date</Label>
                <Input
                  id="prescriber-date"
                  type="date"
                  value={data.prescriberDate}
                  onChange={(e) => setData((d) => ({ ...d, prescriberDate: e.target.value }))}
                  disabled={readOnly}
                  className="mt-1"
                />
              </div>
            </div>
            <SignaturePad
              value={data.prescriberSignature}
              onChange={(sig) => setData((d) => ({ ...d, prescriberSignature: sig }))}
              disabled={readOnly}
              savedSignatureUrl={initial.savedSignatureUrl}
            />
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm">Pharmacist Details (Optional)</h4>
              <span className="text-xs text-muted-foreground">
                Often signed manually at dispensing
              </span>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="pharmacist-name">Pharmacist's Name</Label>
                <Input
                  id="pharmacist-name"
                  value={data.pharmacistName}
                  onChange={(e) => setData((d) => ({ ...d, pharmacistName: e.target.value }))}
                  disabled={readOnly}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="pharmacist-date">Date</Label>
                <Input
                  id="pharmacist-date"
                  type="date"
                  value={data.pharmacistDate}
                  onChange={(e) => setData((d) => ({ ...d, pharmacistDate: e.target.value }))}
                  disabled={readOnly}
                  className="mt-1"
                />
              </div>
            </div>
            <SignaturePad
              value={data.pharmacistSignature}
              onChange={(sig) => setData((d) => ({ ...d, pharmacistSignature: sig }))}
              disabled={readOnly}
            />
          </div>
        </CardContent>
      </Card>

          {onServer ? (
            <>
              <ActiveShareLinks recordId={initial.recordId} refreshKey={shareRefreshKey} />
              <SharedWithLine recordId={initial.recordId} refreshKey={shareRefreshKey} />
            </>
          ) : null}
        </div>

        {/* RIGHT PANE: LIVE A4 LETTERHEAD PREVIEW */}
        <div className="lg:col-span-5 hidden lg:block sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
          <PrescriptionLetterheadPreview patient={patient} data={data} isDraft={!readOnly} />
        </div>
      </div>

      {onServer ? <MedicationChart recordId={initial.recordId} items={data.items} canRecord={initial.canAdminister} /> : null}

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

