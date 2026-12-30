/**
 * Step 60: the laboratory's priced test catalogue: groups, the hospital's
 * price sheet (the seed), and the shape of the request form. No server-only
 * import: the request form and the migration read it.
 */

export const LAB_CATEGORIES = [
  "haematology",
  "microbiology",
  "chemistry",
  "diabetes",
  "hormones",
  "serology",
  "molecular",
  "urine_pregnancy",
  "other",
] as const;
export type LabCategory = (typeof LAB_CATEGORIES)[number];

export const LAB_CATEGORY_LABELS: Record<LabCategory, string> = {
  haematology: "Haematology",
  microbiology: "Microbiology",
  chemistry: "Chemistry",
  diabetes: "Diabetes",
  hormones: "Hormones",
  serology: "Serology",
  molecular: "Molecular",
  urine_pregnancy: "Urine & pregnancy",
  other: "Other",
};

export const isLabCategory = (v: string): v is LabCategory => (LAB_CATEGORIES as readonly string[]).includes(v);

/**
 * The request form's three columns, as the paper form staff already read:
 * Haematology and Microbiology head the first two, so both are on screen
 * without scrolling. Two columns or one on a narrower screen.
 */
export const LAB_FORM_LAYOUT: LabCategory[][] = [
  ["haematology", "chemistry", "diabetes"],
  ["microbiology", "molecular", "other"],
  ["hormones", "serology", "urine_pregnancy"],
];

/** A test as the request form and the price list show it. */
export type LabCatalogueTest = {
  id: string;
  name: string;
  category: LabCategory;
  priceKobo: number;
  subTests: string | null;
  isActive: boolean;
  /** Why the price needs checking; null once confirmed or corrected. */
  priceCheck: string | null;
};

// ---------------------------------------------------------------------------
// The seed: the hospital's price sheet, in naira. Exactly these 71.
// ---------------------------------------------------------------------------

const THIRTY_K =
  "₦30,000 on the sheet. A full blood count is ₦4,500 and already includes platelets: very likely ₦3,000. Confirm or correct.";
const THYROID = "Hard to read on the sheet: ₦18,000 for each of T3, T4 and TSH, or for the three together? Confirm or correct.";
const FERTILITY = "Hard to read on the sheet: ₦12,000 for each fertility hormone, or for the panel? Confirm or correct.";

type Seed = { name: string; naira: number; sub?: string; check?: string };

export const LAB_SEED: Record<LabCategory, Seed[]> = {
  haematology: [
    { name: "Full blood count", naira: 4500 },
    { name: "Hb/PCV", naira: 2000 },
    { name: "Malaria parasite", naira: 2500 },
    { name: "ESR", naira: 2000 },
    { name: "RBC indices", naira: 2000 },
    { name: "Blood group + rhesus", naira: 2000 },
    { name: "Genotype", naira: 3000 },
    { name: "Bleeding time", naira: 30000, check: THIRTY_K },
    { name: "Clotting time", naira: 30000, check: THIRTY_K },
    { name: "Platelet count", naira: 30000, check: THIRTY_K },
    { name: "Reticulocyte count", naira: 30000, check: THIRTY_K },
    { name: "Prothrombin time", naira: 30000, check: THIRTY_K },
    { name: "Coagulation time", naira: 30000, check: THIRTY_K },
    { name: "Sickling time", naira: 30000, check: THIRTY_K },
  ],
  microbiology: [
    { name: "Urine M/C/S", naira: 4500 },
    { name: "HVS/endocervical M/C/S", naira: 4500 },
    { name: "Urethral swab", naira: 4500 },
    { name: "Eye swab", naira: 4500 },
    { name: "Ear swab", naira: 4500 },
    { name: "Nasal swab", naira: 4500 },
    { name: "High vaginal swab", naira: 4500 },
    { name: "Intracervical swab", naira: 4500 },
    { name: "Skin snips", naira: 4500 },
    { name: "Throat swab", naira: 4500 },
    { name: "Sputum M/C/S", naira: 4500 },
    { name: "Wound M/C/S", naira: 4500 },
    { name: "Stool microscopy", naira: 2000 },
    { name: "Stool M/C/S", naira: 4500 },
    { name: "Semen analysis", naira: 8000 },
    { name: "Semen M/C/S", naira: 8000 },
    { name: "Blood culture", naira: 5000 },
    { name: "Acid fast bacilli (ZN)", naira: 5000 },
  ],
  chemistry: [
    { name: "Liver function test", naira: 8500, sub: "Bilirubin, ALP, AST, ALT, protein, albumin" },
    { name: "Electrolytes, urea & creatinine", naira: 10000, sub: "K, Na, Cl, HCO3, urea, creatinine" },
    { name: "Uric acid", naira: 5000 },
    { name: "Calcium", naira: 5000 },
    { name: "Cardiac enzymes", naira: 35000, sub: "AST, LDH, CK, CKMB" },
    { name: "Lipid profile", naira: 18000, sub: "Total cholesterol, HDL, LDL, triglycerides" },
  ],
  diabetes: [
    { name: "FBS/RBS", naira: 4000 },
    { name: "2hr post-prandial", naira: 4000 },
    { name: "HbA1c", naira: 20000 },
  ],
  hormones: [
    { name: "T3", naira: 18000, check: THYROID },
    { name: "T4", naira: 18000, check: THYROID },
    { name: "TSH", naira: 18000, check: THYROID },
    { name: "LH", naira: 12000, check: FERTILITY },
    { name: "FSH", naira: 12000, check: FERTILITY },
    { name: "Prolactin", naira: 12000, check: FERTILITY },
    { name: "Progesterone", naira: 12000, check: FERTILITY },
    { name: "Oestrogen", naira: 12000, check: FERTILITY },
    { name: "Testosterone", naira: 12000, check: FERTILITY },
    { name: "AMH", naira: 35000 },
  ],
  serology: [
    { name: "HIV 1 & 2", naira: 5000 },
    { name: "VDRL", naira: 5000 },
    { name: "Widal test", naira: 5000 },
    { name: "Rheumatoid factor", naira: 5000 },
    { name: "Mantoux test", naira: 5000 },
    { name: "Helicobacter pylori", naira: 5000 },
    { name: "HBsAg", naira: 5000 },
    { name: "Hepatitis C virus", naira: 5000 },
    { name: "PSA", naira: 20000 },
  ],
  molecular: [
    { name: "HBsAg viral load", naira: 35000 },
    { name: "HIV viral load", naira: 45000 },
    { name: "GeneXpert", naira: 10000 },
    { name: "CD4 count", naira: 15000 },
  ],
  urine_pregnancy: [
    { name: "Urinalysis", naira: 2000 },
    { name: "Urine microscopy", naira: 2000 },
    { name: "Urine pregnancy test", naira: 2000 },
    { name: "Blood pregnancy test", naira: 2000 },
  ],
  other: [
    { name: "Pap smear", naira: 45000 },
    { name: "Vitamin D", naira: 25000 },
    { name: "ANC investigation", naira: 25000 },
  ],
};

/** The seed as rows, in sheet order, prices in kobo. */
export function labSeedRows() {
  return LAB_CATEGORIES.flatMap((category, c) =>
    LAB_SEED[category].map((t, i) => ({
      name: t.name,
      category,
      priceKobo: t.naira * 100,
      subTests: t.sub ?? null,
      priceCheck: t.check ?? null,
      sortOrder: (c + 1) * 100 + i,
    })),
  );
}
