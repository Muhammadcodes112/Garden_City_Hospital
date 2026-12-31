import { z } from "zod";
import { stripDoctorTitle } from "@/lib/doctor-title";
import { doctorSignatureSchema } from "@/lib/validators/lab-request";

export const DOSAGE_FORMS = [
  "tablet",
  "capsule",
  "syrup",
  "injection",
  "cream",
  "drops",
  "suspension",
  "ointment",
  "inhaler",
  "other",
] as const;

export const ROUTES = [
  "oral",
  "IV",
  "IM",
  "topical",
  "sublingual",
  "inhalation",
  "rectal",
  "eye drops",
  "ear drops",
  "other",
] as const;

/** Step 62: the frequency and route choices on the medicines table. A value stored before Step 62 that isn't one of these is kept and shown as written. */
export const FREQUENCIES = ["OD", "BD", "TDS", "QDS", "PRN", "Nocte", "Stat"] as const;
export const RX_ROUTES = ["Oral", "IM", "IV", "SC", "Topical", "PR", "Inhaled"] as const;

/** Doses a day for each frequency; PRN has no fixed count, Stat is one dose in all. */
const PER_DAY: Record<string, number | null> = { OD: 1, BD: 2, TDS: 3, QDS: 4, Nocte: 1, PRN: null };

/** The frequency code a catalogue default like "TDS (3x daily)" starts with, or the text unchanged. */
export function frequencyCode(value: string): string {
  const head = value.trim().split(/[\s(]/)[0] ?? "";
  return FREQUENCIES.find((f) => f.toLowerCase() === head.toLowerCase()) ?? value;
}

/** "5 days" → "5"; anything else as written. The table's Days column shows a number. */
export function durationDays(duration: string): string {
  const m = duration.trim().match(/^(\d+)\s*days?$/i);
  return m ? m[1]! : duration;
}

/** Step 62: Days typed as a number is stored as "5 days", as the paper has always shown it. */
export function daysToDuration(days: string): string {
  const t = days.trim();
  return /^\d+$/.test(t) ? `${t} day${t === "1" ? "" : "s"}` : t;
}

/**
 * Step 62: a quantity to suggest, never to impose. Only for a tablet or capsule whose
 * dose is a count of them ("1", "2 tabs", "½") or is the drug's strength (one unit),
 * times the doses a day, times the days. Syrups, injections, PRN, a dose in mg that
 * isn't the strength: no suggestion — a wrong quantity is worse than an empty box.
 * The form is only trusted when the drug was chosen from the catalogue: a typed name
 * keeps the default "tablet" whatever it really is.
 */
export function suggestQuantity(item: Pick<PrescriptionItem, "inventoryItemId" | "dosageForm" | "dose" | "strength" | "frequency" | "duration">): string {
  if (!item.inventoryItemId) return "";
  if (item.dosageForm !== "tablet" && item.dosageForm !== "capsule") return "";
  const dose = item.dose.trim().toLowerCase().replace(/\s+/g, " ");
  if (!dose) return "";
  let units: number | null = null;
  const count = dose.match(/^(\d+(?:\.\d+)?|½|1\/2)\s*(tabs?|tablets?|caps?|capsules?)?$/);
  if (count) units = count[1] === "½" || count[1] === "1/2" ? 0.5 : Number(count[1]);
  else if (item.strength && dose.replace(/\s/g, "") === item.strength.trim().toLowerCase().replace(/\s/g, "")) units = 1;
  if (!units) return "";
  const freq = frequencyCode(item.frequency);
  if (freq === "Stat") return String(Math.ceil(units));
  const perDay = PER_DAY[freq];
  const days = Number(durationDays(item.duration));
  if (!perDay || !Number.isInteger(days) || days <= 0) return "";
  return String(Math.ceil(units * perDay * days));
}

export const prescriptionItemSchema = z.object({
  id: z.string().optional(),
  // The catalogue drug the doctor chose (Step 28). Absent when the name was typed
  // as written; cleared if the name is edited after choosing.
  inventoryItemId: z.string().uuid().optional(),
  drugName: z.string().optional().default(""),
  strength: z.string().optional().default(""),
  dosageForm: z.string().optional().default("tablet"),
  dose: z.string().optional().default(""),
  route: z.string().optional().default("oral"),
  frequency: z.string().optional().default(""),
  duration: z.string().optional().default(""),
  quantity: z.string().optional().default(""),
  unitPrice: z.union([z.number(), z.string()]).optional().default(0),
  instructions: z.string().optional().default(""),
});

export const prescriptionDataSchema = z.object({
  items: z.array(prescriptionItemSchema).default([]),
  clinicalNotes: z.string().optional().default(""),
  // Step 47: stored without a title; shown with one (src/lib/doctor-title.ts).
  prescriberName: z.string().optional().default("").transform(stripDoctorTitle),
  prescriberSignature: doctorSignatureSchema.optional(),
  prescriberDate: z.string().optional().default(""),
  pharmacistName: z.string().optional().default(""),
  pharmacistSignature: doctorSignatureSchema.optional(),
  pharmacistDate: z.string().optional().default(""),
  // Step 62: one line for the pharmacy; on paper it follows the clinical notes (prescriptionForPrint).
  pharmacyNotes: z.string().optional(),
  // Step 62: the doctor's reason for prescribing despite a recorded allergy, and the drugs it covers (src/lib/allergy-check.ts).
  allergyOverride: z.object({ reason: z.string(), drugs: z.array(z.string()) }).optional(),
});

export type PrescriptionData = z.infer<typeof prescriptionDataSchema>;
export type PrescriptionItem = z.infer<typeof prescriptionItemSchema>;

export const prescriptionCompleteSchema = prescriptionDataSchema.extend({
  items: z
    .array(prescriptionItemSchema)
    .min(1, "At least one prescription item is required")
    .refine(
      (items) =>
        items.every(
          (item) => item.drugName.trim() && item.dose.trim() && item.frequency.trim(),
        ),
      {
        message:
          "Each prescription item must have a Drug Name, Dose, and Frequency filled in",
      },
    ),
  prescriberName: z.string().min(1, "Prescriber name is required").transform(stripDoctorTitle),
});

/**
 * Step 62: the prescription as the paper shows it. The layout is unchanged: the note for
 * the pharmacy prints in the same Clinical Notes box, after the diagnosis.
 */
export function prescriptionForPrint(data: PrescriptionData): PrescriptionData {
  const note = (data.pharmacyNotes ?? "").trim();
  if (!note) return data;
  return { ...data, clinicalNotes: [data.clinicalNotes.trim(), `For the pharmacy: ${note}`].filter(Boolean).join("\n") };
}

export function defaultPrescriptionData(): PrescriptionData {
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");
  const formattedDate = `${yyyy}-${mm}-${dd}`;

  return prescriptionDataSchema.parse({
    items: [
      {
        id: crypto.randomUUID(),
        drugName: "",
        strength: "",
        dosageForm: "tablet",
        dose: "",
        route: "Oral",
        frequency: "",
        duration: "",
        quantity: "",
        unitPrice: 0,
        instructions: "",
      },
    ],
    prescriberDate: formattedDate,
  });
}
