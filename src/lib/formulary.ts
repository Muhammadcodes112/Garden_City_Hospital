/**
 * Garden City's formulary (Step 28): the drugs the pharmacy stocks, as
 * supplied by the pharmacy. Client-safe: the prescription picker uses the
 * form order and labels; scripts/seed-formulary.ts seeds FORMULARY.
 *
 * Names are stored generic first with the brand in brackets, e.g.
 * "Metronidazole (Flagyl)", so a search for either finds it. Strength is
 * always its own field, never part of the name. Two rows that differ only
 * by strength stay two rows.
 */

export const DRUG_FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "iv_antibiotic", "iv_fluid"] as const;
export type DrugForm = (typeof DRUG_FORMS)[number];

/** Picker headings, in picker order. Tablets and capsules share one group. */
export const FORMULARY_GROUPS: { label: string; forms: DrugForm[] }[] = [
  { label: "Tablets & capsules", forms: ["tablet", "capsule"] },
  { label: "Syrups", forms: ["syrup"] },
  { label: "Suspensions", forms: ["suspension"] },
  { label: "Injections", forms: ["injection"] },
  { label: "IV antibiotics", forms: ["iv_antibiotic"] },
  { label: "IV fluids", forms: ["iv_fluid"] },
];

export const DRUG_FORM_LABELS: Record<DrugForm, string> = {
  tablet: "Tablet",
  capsule: "Capsule",
  syrup: "Syrup",
  suspension: "Suspension",
  injection: "Injection",
  iv_antibiotic: "IV antibiotic",
  iv_fluid: "IV fluid",
};

/** "Metronidazole (Flagyl)"; prefix/suffix keep the pharmacy's wording ("IV …", "… syrup"). */
export function drugDisplayName(d: { generic: string; brand?: string; prefix?: string; suffix?: string }): string {
  return [d.prefix, d.brand ? `${d.generic} (${d.brand})` : d.generic, d.suffix].filter(Boolean).join(" ");
}

export type FormularyEntry = {
  generic: string;
  brand?: string;
  prefix?: string;
  suffix?: string;
  strength?: string;
  form: DrugForm;
};

const t = (generic: string, strength?: string, brand?: string): FormularyEntry => ({ generic, brand, strength, form: "tablet" });
const c = (generic: string, strength?: string, brand?: string): FormularyEntry => ({ generic, brand, strength, form: "capsule" });
const syr = (generic: string, brand?: string): FormularyEntry => ({ generic, brand, suffix: "syrup", form: "syrup" });
const sus = (generic: string, brand?: string): FormularyEntry => ({ generic, brand, suffix: "suspension", form: "suspension" });
const inj = (generic: string, strength?: string, brand?: string, suffix = "inj."): FormularyEntry => ({
  generic,
  brand,
  strength,
  suffix: suffix || undefined,
  form: "injection",
});
const iva = (generic: string, strength: string, brand?: string): FormularyEntry => ({ generic, brand, strength, prefix: "IV", form: "iv_antibiotic" });
const ivf = (generic: string, strength?: string): FormularyEntry => ({ generic, strength, form: "iv_fluid" });

export const FORMULARY: FormularyEntry[] = [
  // TABLETS & CAPSULES
  t("Artemether/lumefantrine", "80/480mg", "ACT"),
  t("Artemether/lumefantrine", "20/120mg", "ACT"),
  t("Paracetamol", "500mg"),
  t("Prednisolone", "5mg"),
  t("Loratadine", "10mg"),
  t("Nifedipine", "20mg"),
  t("Nifedipine", "30mg"),
  t("Amlodipine", "5mg"),
  t("Amlodipine", "10mg"),
  t("Methyldopa", "250mg", "Aldomet"),
  t("Aspirin", "75mg", "Vasoprin"),
  t("Losartan", "25mg"),
  t("Losartan", "50mg"),
  t("Losartan", "100mg"),
  t("Glibenclamide", "5mg", "Daonil"),
  t("Metformin", "500mg", "Glucophage"),
  t("Bendroflumethiazide", "5mg"),
  t("Clopidogrel", "75mg"),
  t("Calcium"),
  t("Ciprofloxacin", "500mg"),
  t("Levofloxacin", "500mg"),
  t("Ofloxacin", "200mg"),
  t("Ofloxacin", "400mg"),
  t("Cefuroxime", "500mg"),
  t("Cefixime", "400mg"),
  t("Cimetidine", "200mg"),
  t("Cimetidine", "400mg"),
  t("Gelusil"),
  t("Diclofenac", "50mg"),
  t("Amoxiclav", "625mg"),
  c("Amoxicillin", "250mg", "Amoxil"),
  c("Amoxicillin", "500mg", "Amoxil"),
  c("Doxycycline", "100mg"),
  c("Vitamin E"),
  t("Vitamin C"),
  t("Vitamin B-Complex"),
  t("Multivitamin"),
  t("Folic acid"),
  t("Ferrous sulphate", "200mg", "Fersolate"),
  t("Metronidazole", "200mg", "Flagyl"),
  t("Amitriptyline", "25mg"),
  t("Proguanil", "100mg", "Paludrine"),
  t("Hyoscine butylbromide", "10mg", "Buscopan"),
  t("Bisacodyl", undefined, "Dulcolax"),
  t("Furosemide", "40mg"),

  // SYRUPS
  { generic: "Cough mixture", form: "syrup" },
  syr("Chlorpheniramine", "Piriton"),
  syr("Loratadine"),
  syr("Co-trimoxazole", "Septrin"),
  syr("Vitamin C"),
  syr("Vitamin B-Complex"),
  syr("Multivitamin"),
  syr("Griseofulvin", "Fulcin"),
  syr("Promethazine"),
  syr("Paracetamol"),
  syr("Ibuprofen"),
  syr("Quinine"),

  // SUSPENSIONS
  sus("Ampiclox"),
  sus("Amoxicillin", "Amoxil"),
  sus("Cefuroxime"),
  sus("Cefixime"),
  sus("Erythromycin"),

  // INJECTIONS
  inj("Paracetamol", "300mg"),
  inj("Artemether", "80mg"),
  inj("Cimetidine", "200mg"),
  inj("Hyoscine", "10mg", "Buscopan"),
  inj("Gentamicin", "80mg"),
  inj("Metoclopramide", "10mg", "Plasil", ""),
  inj("Promethazine", "50mg"),
  inj("Hydrocortisone", "100mg"),
  inj("Ondansetron", "8mg"),
  inj("Vitamin B-Complex"),
  inj("Streptomycin"),
  inj("Procaine penicillin"),
  inj("Crystalline penicillin"),
  inj("Pentazocine", "30mg"),
  inj("Nefopam", "30mg", "Acupan"),
  inj("Ketorolac", "30mg"),
  inj("Diazepam"),

  // IV ANTIBIOTICS
  iva("Metronidazole", "500mg", "Flagyl"),
  iva("Ceftriaxone", "1g"),
  iva("Amoxicillin", "500mg", "Amoxil"),
  iva("Ciprofloxacin", "500mg"),
  iva("Cefuroxime", "750mg"),
  iva("Amoxiclav", "1g"),

  // IV FLUIDS
  ivf("Normal saline", "500ml"),
  ivf("Dextrose saline", "500ml"),
  ivf("Ringer's lactate", "500ml"),
  ivf("4.3% dextrose / 0.18% saline"),
  ivf("Darrow's solution full strength", "500ml"),
  ivf("Darrow's solution half strength", "500ml"),
  ivf("5% Dextrose in water", "500ml"),
  ivf("10% Dextrose in water", "500ml"),
  ivf("50% Dextrose in water"),
];

/** What the price is per, and the old free-text dosage_form, for each form. */
export const FORM_DEFAULTS: Record<DrugForm, { unit: string; dosageForm: string }> = {
  tablet: { unit: "Tablet", dosageForm: "Oral" },
  capsule: { unit: "Capsule", dosageForm: "Oral" },
  syrup: { unit: "Bottle", dosageForm: "Oral" },
  suspension: { unit: "Bottle", dosageForm: "Oral" },
  injection: { unit: "Ampoule", dosageForm: "Injection" },
  iv_antibiotic: { unit: "Vial", dosageForm: "IV" },
  iv_fluid: { unit: "Bag", dosageForm: "IV" },
};
