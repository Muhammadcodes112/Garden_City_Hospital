"use client";

import { findMismatch } from "@/lib/patient-guard";
import { RecordMismatch } from "@/components/patients/record-mismatch";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, Eye, Upload, Bold, Italic, List, Check, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PatientPicker, type PatientFields } from "@/components/lab/patient-picker";
import { SignaturePad } from "@/components/forms/signature-pad";
import { SaveStatus } from "@/components/forms/save-status";
import { FindingsSuggestField } from "@/components/forms/findings-suggest";
import { saveToClinicalHistory } from "@/lib/clinical-history-storage";
import { useFormAutosave } from "@/hooks/use-form-autosave";
import { MedicalReportLetterheadPreview } from "./medical-report-letterhead-preview";
import {
  type MedicalReportFormBundle,
} from "@/lib/actions/medical-report-form";
import { medicalReportPdfFilename } from "@/lib/pdf-templates/medical-report";
import {
  MEDICAL_REPORT_SECTIONS,
  type MedicalReportData,
  type SectionKey,
} from "@/lib/validators/medical-report";
import { ShareDialog } from "@/components/forms/share-dialog";
import { ActiveShareLinks } from "@/components/forms/active-share-links";
import { SharedWithLine } from "@/components/forms/shared-with-line";
import { logFormDownload, reopenFormRecord } from "@/lib/actions/share";
import { Download, Share2, Unlock } from "lucide-react";
import { toast } from "sonner";

type AutosavePayload = {
  patient: PatientFields;
  data: MedicalReportData;
};

type Props = {
  initial: MedicalReportFormBundle;
};

export function MedicalReportEditor({ initial }: Props) {
  const router = useRouter();
  // Step 37: a nurse reads the form; only a doctor (or super admin) edits, completes, shares or reopens it.
  const canEdit = initial.canEdit;
  const locked = initial.status === "completed" || !canEdit;
  const [patient, setPatient] = useState<PatientFields>(initial.patient);
  const [data, setData] = useState<MedicalReportData>(initial.data);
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
    formType: "medical_report",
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

  function updateSection(key: SectionKey, field: "enabled" | "content", value: boolean | string) {
    setData((prev) => ({
      ...prev,
      sections: {
        ...prev.sections,
        [key]: {
          ...prev.sections[key],
          [field]: value,
        },
      },
    }));
  }

  function handleStampUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      if (base64) {
        setData((d) => ({ ...d, hospitalStamp: base64 }));
      }
    };
    reader.readAsDataURL(file);
  }

  function insertFormatting(key: SectionKey, formatType: "bold" | "italic" | "list") {
    const sec = data.sections[key];
    const content = sec?.content || "";
    let added = "";
    if (formatType === "bold") added = " **Bold Text** ";
    else if (formatType === "italic") added = " *Italic Text* ";
    else if (formatType === "list") added = "\n- Bullet point 1\n- Bullet point 2\n";

    updateSection(key, "content", content + added);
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
      if (data.sections.diagnosis?.content?.trim()) {
        saveToClinicalHistory(data.sections.diagnosis.content);
      }
      if (data.sections.examinationFindings?.content?.trim()) {
        saveToClinicalHistory(data.sections.examinationFindings.content);
      }
      if (res.queued) {
        toast.success("Completed on this PC. It goes online when the internet returns.");
        return;
      }
      toast.success("Medical report marked as completed!");
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not complete report";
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

  const pdfFilename = medicalReportPdfFilename(patient, data.reportDate);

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
          <MedicalReportLetterheadPreview patient={patient} data={data} isDraft={!readOnly} />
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
        <p className="text-sm font-medium text-destructive" role="alert">
          {completeError}
        </p>
      ) : null}

      {/* TWO-PANE LAYOUT: EDITOR LEFT, LIVE PREVIEW RIGHT */}
      <div className="grid gap-6 grid-cols-1 lg:grid-cols-12 items-start">
        {/* LEFT PANE: EDITOR */}
        <div className="lg:col-span-7 flex flex-col gap-6">
          {/* REPORT METADATA */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileText className="h-5 w-5 text-primary" /> Report Information
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="ref-no">Ref No.</Label>
                  <Input
                    id="ref-no"
                    value={data.refNo}
                    onChange={(e) => setData((d) => ({ ...d, refNo: e.target.value }))}
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="report-date">Report Date</Label>
                  <Input
                    id="report-date"
                    type="date"
                    value={data.reportDate}
                    onChange={(e) => setData((d) => ({ ...d, reportDate: e.target.value }))}
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="addressee">Addressee</Label>
                  <Input
                    id="addressee"
                    value={data.addressee}
                    onChange={(e) => setData((d) => ({ ...d, addressee: e.target.value }))}
                    placeholder="To Whom It May Concern"
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="report-title">Report Title</Label>
                  <Input
                    id="report-title"
                    value={data.reportTitle}
                    onChange={(e) => setData((d) => ({ ...d, reportTitle: e.target.value }))}
                    placeholder="MEDICAL REPORT"
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* PATIENT SELECTION */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Patient Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <PatientPicker patient={patient} onPatientChange={setPatient} disabled={readOnly} />
              <div className="grid gap-4 sm:grid-cols-2 border-t border-border pt-3">
                <div>
                  <Label htmlFor="adm-date">First Visit / Admission Date</Label>
                  <Input
                    id="adm-date"
                    type="date"
                    value={data.admissionDate}
                    onChange={(e) => setData((d) => ({ ...d, admissionDate: e.target.value }))}
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="dis-date">Discharge Date (Optional)</Label>
                  <Input
                    id="dis-date"
                    type="date"
                    value={data.dischargeDate}
                    onChange={(e) => setData((d) => ({ ...d, dischargeDate: e.target.value }))}
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* REPORT SECTIONS */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Report Sections</CardTitle>
              <span className="text-xs text-muted-foreground">Toggle sections on/off as needed</span>
            </CardHeader>
            <CardContent className="space-y-6">
              {MEDICAL_REPORT_SECTIONS.map(({ key, label }) => {
                const sec = data.sections[key] || { enabled: true, content: "" };
                return (
                  <div key={key} className="rounded-lg border border-border p-4 space-y-2 bg-card">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Label htmlFor={`sec-toggle-${key}`} className="font-semibold text-sm cursor-pointer">
                          {label}
                        </Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={sec.enabled ? "default" : "outline"}
                          className="h-7 text-xs"
                          disabled={readOnly}
                          onClick={() => updateSection(key, "enabled", !sec.enabled)}
                        >
                          {sec.enabled ? (
                            <>
                              <Check className="mr-1 h-3 w-3" /> Included
                            </>
                          ) : (
                            <>
                              <X className="mr-1 h-3 w-3" /> Excluded
                            </>
                          )}
                        </Button>
                      </div>
                    </div>

                    {sec.enabled ? (
                      <div className="space-y-2 pt-1">
                        {!readOnly ? (
                          <div className="flex items-center gap-1 pb-1 border-b border-border">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Add bold formatting"
                              onClick={() => insertFormatting(key, "bold")}
                            >
                              <Bold className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Add italic formatting"
                              onClick={() => insertFormatting(key, "italic")}
                            >
                              <Italic className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              title="Add bullet list"
                              onClick={() => insertFormatting(key, "list")}
                            >
                              <List className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ) : null}
                        {key === "examinationFindings" ? (
                          <FindingsSuggestField
                            value={sec.content}
                            onChange={(val) => updateSection(key, "content", val)}
                            placeholder={`Enter ${label.toLowerCase()} details...`}
                            disabled={readOnly}
                            rows={4}
                            mode="findings"
                            className="w-full rounded-md border border-input bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        ) : key === "diagnosis" ? (
                          <FindingsSuggestField
                            value={sec.content}
                            onChange={(val) => updateSection(key, "content", val)}
                            placeholder={`Enter ${label.toLowerCase()} details (e.g. Hypertension, Diabetes Mellitus)...`}
                            disabled={readOnly}
                            rows={4}
                            mode="diagnosis"
                            className="w-full rounded-md border border-input bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        ) : key === "presentingComplaint" ? (
                          <FindingsSuggestField
                            value={sec.content}
                            onChange={(val) => updateSection(key, "content", val)}
                            placeholder={`Enter ${label.toLowerCase()} details...`}
                            disabled={readOnly}
                            rows={4}
                            mode="all"
                            className="w-full rounded-md border border-input bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        ) : (
                          <textarea
                            rows={4}
                            value={sec.content}
                            onChange={(e) => updateSection(key, "content", e.target.value)}
                            placeholder={`Enter ${label.toLowerCase()} details...`}
                            disabled={readOnly}
                            className="w-full rounded-md border border-input bg-background p-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                          />
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground italic">
                        Section excluded from report and PDF output.
                      </p>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          {/* DOCTOR SIGN-OFF & STAMP */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Doctor Sign-off & Stamp</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="doctor-name">Doctor's Name</Label>
                  <Input
                    id="doctor-name"
                    value={data.doctorName}
                    onChange={(e) => setData((d) => ({ ...d, doctorName: e.target.value }))}
                    placeholder="Dr. John Doe"
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="doctor-desig">Designation</Label>
                  <Input
                    id="doctor-desig"
                    value={data.doctorDesignation}
                    onChange={(e) => setData((d) => ({ ...d, doctorDesignation: e.target.value }))}
                    placeholder="Medical Officer / Consultant"
                    disabled={readOnly}
                    className="mt-1"
                  />
                </div>
              </div>

              <div className="space-y-2 border-t border-border pt-3">
                <Label>Doctor's Signature</Label>
                <SignaturePad
                  value={data.doctorSignature}
                  onChange={(sig) =>
                    setData((d) => ({
                      ...d,
                      doctorSignature: sig ?? { mode: "draw", data: "" },
                    }))
                  }
                  disabled={readOnly}
                  savedSignatureUrl={initial.savedSignatureUrl}
                />
              </div>

              <div className="space-y-2 border-t border-border pt-3">
                <Label htmlFor="stamp-upload">Hospital Stamp (Optional)</Label>
                <div className="flex items-center gap-3">
                  {!readOnly ? (
                    <div className="relative">
                      <Button type="button" variant="outline" className="h-9 gap-1.5 text-xs">
                        <Upload className="h-3.5 w-3.5" /> Upload Stamp Image
                      </Button>
                      <input
                        id="stamp-upload"
                        type="file"
                        accept="image/*"
                        onChange={handleStampUpload}
                        className="absolute inset-0 opacity-0 cursor-pointer"
                      />
                    </div>
                  ) : null}
                  {data.hospitalStamp ? (
                    <div className="flex items-center gap-2">
                      <img
                        src={data.hospitalStamp}
                        alt="Stamp Preview"
                        className="h-10 w-16 object-contain rounded border border-border bg-white"
                      />
                      {!readOnly ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs text-destructive"
                          onClick={() => setData((d) => ({ ...d, hospitalStamp: "" }))}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground italic">No stamp uploaded</span>
                  )}
                </div>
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

        {/* RIGHT PANE: LIVE LETTERHEAD PREVIEW (DESKTOP STICKY) */}
        <div className="hidden lg:block lg:col-span-5 sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground flex items-center justify-between">
                <span>Live Letterhead Preview</span>
                <Badge variant="default" className="text-[10px] font-normal">
                  A4 Realtime
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 bg-muted/20">
              <MedicalReportLetterheadPreview
                patient={patient}
                data={data}
                isDraft={initial.status === "draft"}
              />
            </CardContent>
          </Card>
        </div>
      </div>

      {/* MOBILE LIVE PREVIEW */}
      {mobilePreviewOpen ? (
        <div className="lg:hidden mt-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Live Letterhead Preview</CardTitle>
            </CardHeader>
            <CardContent className="p-3 bg-muted/20">
              <MedicalReportLetterheadPreview
                patient={patient}
                data={data}
                isDraft={initial.status === "draft"}
              />
            </CardContent>
          </Card>
        </div>
      ) : null}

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
