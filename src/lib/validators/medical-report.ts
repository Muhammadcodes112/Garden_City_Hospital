import { z } from "zod";
import { stripDoctorTitle } from "@/lib/doctor-title";

export const sectionContentSchema = z.object({
  enabled: z.boolean().default(true),
  content: z.string().default(""),
});

export type SectionContent = z.infer<typeof sectionContentSchema>;

export const MEDICAL_REPORT_SECTIONS = [
  { key: "presentingComplaint", label: "Presenting Complaint / History" },
  { key: "examinationFindings", label: "Examination Findings" },
  { key: "investigationsResults", label: "Investigations & Results" },
  { key: "diagnosis", label: "Diagnosis" },
  { key: "treatmentManagement", label: "Treatment / Management" },
  { key: "currentConditionPrognosis", label: "Current Condition / Prognosis" },
  { key: "recommendations", label: "Recommendations" },
] as const;

export type SectionKey = (typeof MEDICAL_REPORT_SECTIONS)[number]["key"];

/** Step 62: the report type sets the title printed in the same place (reportTitle). */
export const REPORT_TYPES = [
  { value: "consultation", label: "Consultation report", title: "CONSULTATION REPORT" },
  { value: "discharge", label: "Discharge summary", title: "DISCHARGE SUMMARY" },
  { value: "referral", label: "Referral letter", title: "REFERRAL LETTER" },
  { value: "fitness", label: "Fitness note", title: "FITNESS NOTE" },
] as const;

/** Step 62: the sections a report can't be completed without. */
export const REQUIRED_SECTIONS: SectionKey[] = ["presentingComplaint", "diagnosis", "treatmentManagement"];

export const medicalReportDataSchema = z.object({
  refNo: z.string().default(""),
  reportDate: z.string().default(""),
  addressee: z.string().default("To Whom It May Concern"),
  reportTitle: z.string().default("MEDICAL REPORT"),
  admissionDate: z.string().default(""),
  dischargeDate: z.string().default(""),
  sections: z
    .object({
      presentingComplaint: sectionContentSchema.default({ enabled: true, content: "" }),
      examinationFindings: sectionContentSchema.default({ enabled: true, content: "" }),
      investigationsResults: sectionContentSchema.default({ enabled: true, content: "" }),
      diagnosis: sectionContentSchema.default({ enabled: true, content: "" }),
      treatmentManagement: sectionContentSchema.default({ enabled: true, content: "" }),
      currentConditionPrognosis: sectionContentSchema.default({ enabled: true, content: "" }),
      recommendations: sectionContentSchema.default({ enabled: true, content: "" }),
    })
    .default({
      presentingComplaint: { enabled: true, content: "" },
      examinationFindings: { enabled: true, content: "" },
      investigationsResults: { enabled: true, content: "" },
      diagnosis: { enabled: true, content: "" },
      treatmentManagement: { enabled: true, content: "" },
      currentConditionPrognosis: { enabled: true, content: "" },
      recommendations: { enabled: true, content: "" },
    }),
  doctorName: z.string().default("").transform(stripDoctorTitle),
  doctorDesignation: z.string().default("Medical Officer"),
  doctorSignature: z
    .object({
      mode: z.enum(["draw", "type", "image"]).default("draw"),
      data: z.string().default(""),
    })
    .default({ mode: "draw", data: "" }),
  hospitalStamp: z.string().default(""),
  // Step 62. Empty on a report made before Step 62, which keeps its own title.
  reportType: z.string().optional(),
  history: z.string().optional(),
  followUp: z.string().optional(),
  reviewDate: z.string().optional(),
});

export type MedicalReportData = z.infer<typeof medicalReportDataSchema>;

export function defaultMedicalReportData(refNo = ""): MedicalReportData {
  return {
    refNo,
    reportDate: new Date().toISOString().split("T")[0]!,
    addressee: "To Whom It May Concern",
    // Step 62: a new report starts as a consultation report (REPORT_TYPES).
    reportTitle: "CONSULTATION REPORT",
    admissionDate: "",
    dischargeDate: "",
    sections: {
      presentingComplaint: { enabled: true, content: "" },
      examinationFindings: { enabled: true, content: "" },
      investigationsResults: { enabled: true, content: "" },
      diagnosis: { enabled: true, content: "" },
      treatmentManagement: { enabled: true, content: "" },
      currentConditionPrognosis: { enabled: true, content: "" },
      recommendations: { enabled: true, content: "" },
    },
    doctorName: "",
    doctorDesignation: "Medical Officer",
    doctorSignature: { mode: "draw", data: "" },
    hospitalStamp: "",
    reportType: "consultation",
    history: "",
    followUp: "",
    reviewDate: "",
  };
}

function printDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Step 62: the report as the paper shows it. The printed sections and layout are
 * unchanged: History prints in "Presenting Complaint / History" after the complaint,
 * and the follow-up instructions and review date print in Recommendations.
 */
export function medicalReportForPrint(data: MedicalReportData): MedicalReportData {
  const history = (data.history ?? "").trim();
  const followUp = (data.followUp ?? "").trim();
  const review = data.reviewDate ? `Review: ${printDate(data.reviewDate)}.` : "";
  if (!history && !followUp && !review) return data;
  const join = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join("\n");
  const pc = data.sections.presentingComplaint;
  const rec = data.sections.recommendations;
  return {
    ...data,
    sections: {
      ...data.sections,
      presentingComplaint: history ? { enabled: true, content: join(pc.enabled ? pc.content : "", `History: ${history}`) } : pc,
      recommendations: followUp || review ? { enabled: true, content: join(rec.enabled ? rec.content : "", followUp, review) } : rec,
    },
  };
}

export const medicalReportCompleteSchema = medicalReportDataSchema.superRefine((val, ctx) => {
  if (!val.doctorName.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Doctor's name is required to complete the report",
      path: ["doctorName"],
    });
  }
  if (!val.reportDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Report date is required",
      path: ["reportDate"],
    });
  }
  // Step 62: Presenting complaint, Diagnosis and Treatment and plan are required.
  for (const key of REQUIRED_SECTIONS) {
    if (!val.sections[key].content.trim()) {
      const label = { presentingComplaint: "Presenting complaint", diagnosis: "Diagnosis", treatmentManagement: "Treatment and plan" }[key as string];
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is required`, path: ["sections", key] });
    }
  }
  const hasActiveSection = Object.values(val.sections).some(
    (sec) => sec.enabled && sec.content.trim().length > 0,
  );
  if (!hasActiveSection) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "At least one section must be enabled and have content",
      path: ["sections"],
    });
  }
});
