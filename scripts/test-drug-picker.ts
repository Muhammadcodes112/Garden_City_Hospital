/**
 * Step 28: the prescription drug picker's ordering and search, run against the
 * real formulary (src/lib/formulary.ts) plus a few non-formulary drugs shaped
 * like the existing catalogue. No database.
 *
 *   npm run test:drug-picker
 */
import { FORMULARY, FORMULARY_GROUPS, drugDisplayName } from "../src/lib/formulary";
import { closestDrugs, groupCatalogue, searchCatalogue, type CatalogueDrug } from "../src/lib/drug-search";

let failed = 0;
function check(condition: boolean, message: string, detail?: unknown) {
  if (condition) console.log(`✓ PASS: ${message}`);
  else {
    failed++;
    console.error(`❌ FAIL: ${message}`, detail ?? "");
  }
}

const catalogue: CatalogueDrug[] = [
  ...FORMULARY.map((e, i) => ({
    id: `f${i}`,
    name: drugDisplayName(e),
    strength: e.strength ?? "",
    form: e.form,
    inFormulary: true,
    dispenseCount: 0,
    unitPrice: 0,
  })),
  { id: "o1", name: "Flagyl Syrup", strength: "", form: null, inFormulary: false, dispenseCount: 0, unitPrice: 1200 },
  { id: "o2", name: "Amoxycillin", strength: "", form: null, inFormulary: false, dispenseCount: 0, unitPrice: 1500 },
  { id: "o3", name: "Caregoline", strength: "", form: null, inFormulary: false, dispenseCount: 0, unitPrice: 26000 },
];
const byName = (name: string, strength = "") => catalogue.find((d) => d.name === name && (d.strength ?? "") === strength)!;

// --- Empty picker: formulary grouped by form, then everything else ------------
const groups = groupCatalogue(catalogue);
check(
  JSON.stringify(groups.map((g) => g.label)) === JSON.stringify([...FORMULARY_GROUPS.map((g) => g.label), "Other drugs"]),
  "groups in order: Tablets & capsules, Syrups, Suspensions, Injections, IV antibiotics, IV fluids, Other drugs",
  groups.map((g) => g.label),
);
check(groups[0]!.items.length === 45 && groups.at(-1)!.items.length === 3, "45 tablets & capsules; non-formulary drugs under Other drugs");
const losartans = groups[0]!.items.filter((d) => d.name === "Losartan");
check(
  losartans.map((d) => d.strength).join(",") === "25mg,50mg,100mg",
  "Losartan 25 / 50 / 100mg are three rows, in strength order",
  losartans.map((d) => d.strength),
);

// Prescribing teaches the order: most dispensed first, then alphabetical.
byName("Losartan", "50mg").dispenseCount = 7;
byName("Paracetamol", "500mg").dispenseCount = 3;
const learned = groupCatalogue(catalogue)[0]!.items;
check(
  learned[0]!.name === "Losartan" && learned[0]!.strength === "50mg" && learned[1]!.name === "Paracetamol",
  "most-dispensed drugs rise to the top of their group",
  learned.slice(0, 3).map((d) => `${d.name} ${d.strength}`),
);
check(learned[2]!.name.localeCompare(learned[3]!.name) <= 0, "the rest stay alphabetical");

// --- Typing searches the whole catalogue -----------------------------------------
const generic = searchCatalogue("metronidazole", catalogue).map((d) => `${d.name}|${d.form}`);
check(
  generic.includes("Metronidazole (Flagyl)|tablet") && generic.includes("IV Metronidazole (Flagyl)|iv_antibiotic"),
  'searching "metronidazole" finds Flagyl tablet and IV',
  generic,
);
const brand = searchCatalogue("flagyl", catalogue).map((d) => d.name);
check(
  brand.includes("Metronidazole (Flagyl)") && brand.includes("IV Metronidazole (Flagyl)") && brand.includes("Flagyl Syrup"),
  'searching "Flagyl" finds the formulary entries and the non-formulary Flagyl Syrup (no grouping)',
  brand,
);
check(searchCatalogue("losartan 100", catalogue).map((d) => d.strength).join() === "100mg", '"losartan 100" narrows to the 100mg row');
check(searchCatalogue("amoxicillin", catalogue).some((d) => d.name === "Amoxycillin"), "spelling variant Amoxycillin is found by amoxicillin");

// --- A name not in the list is never corrected: it gets choices --------------------
const typo = "metronidazle";
check(searchCatalogue(typo, catalogue).length === 0, `"${typo}" matches nothing directly`);
const offered = closestDrugs(typo, catalogue).map((d) => d.name);
check(offered.length > 0 && offered.every((n) => n.includes("Metronidazole")), `"${typo}" offers the Metronidazole entries to choose from`, offered);
check(closestDrugs("Zyrtec", catalogue).length === 0, "an unrelated name offers nothing, so it can only be kept as written");

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll drug picker checks passed.");
