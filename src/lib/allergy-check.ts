import { allergyState } from "@/lib/allergies";

/**
 * Step 62 (the allergy block the Step 62 spec calls "Step 50"): the drugs on a
 * prescription that the patient's recorded allergies rule out. Allergies are free
 * text ("Penicillin, sulfa"), so each allergy is read as a drug class when it names
 * one, and otherwise matched by name. A match blocks Sign & send until the doctor
 * gives a reason (checked in the editor and again on the server, src/lib/forms/form-sync.ts).
 */
type DrugClass = { name: string; allergy: RegExp; drug: RegExp };

const CLASSES: DrugClass[] = [
  { name: "penicillin", allergy: /penicil|amoxi|ampicil|augmentin|cloxacil|ampiclox|co-?amoxiclav/i, drug: /penicil|amoxi|ampicil|augmentin|co-?amoxiclav|cloxacil|ampiclox|piperacil|tazocin|benzathine/i },
  { name: "cephalosporin", allergy: /cephalo|\bcef|ceph/i, drug: /^cef|\bcef|ceph|rocephin|zinnat/i },
  { name: "sulfonamide", allergy: /sulf|sulph|septrin|co-?trimox|cotrimox|fansidar/i, drug: /sulf|sulph|septrin|co-?trimox|cotrimox|fansidar/i },
  { name: "NSAID", allergy: /nsaid|ibuprofen|diclofenac|aspirin|naproxen|piroxicam|indomet|ketoprofen|mefenamic|meloxicam/i, drug: /ibuprofen|diclofenac|aspirin|naproxen|piroxicam|indomet|ketoprofen|mefenamic|meloxicam|celecoxib|ketorolac/i },
  { name: "quinolone", allergy: /quinolone|ciproflox|levoflox|oflox|norflox|moxiflox/i, drug: /ciproflox|levoflox|oflox|norflox|moxiflox/i },
  { name: "macrolide", allergy: /macrolide|erythromycin|azithro|clarithro/i, drug: /erythromycin|azithro|clarithro/i },
  { name: "opioid", allergy: /opioid|opiate|codeine|morphine|tramadol|pethidine|pentazocine/i, drug: /codeine|morphine|tramadol|pethidine|pentazocine|fentanyl/i },
];

export type AllergyConflict = { drug: string; allergy: string };

export function allergyConflicts(items: { drugName: string }[], allergies: string | null | undefined): AllergyConflict[] {
  if (allergyState(allergies) !== "allergic") return [];
  const named = allergies!
    .split(/[,;/\n]|\band\b/i)
    .map((a) => a.trim())
    .filter(Boolean);
  const out: AllergyConflict[] = [];
  for (const { drugName } of items) {
    const drug = drugName.trim();
    if (!drug) continue;
    const hit = named.find((a) => {
      const cls = CLASSES.find((c) => c.allergy.test(a));
      if (cls) return cls.drug.test(drug);
      const word = a.toLowerCase().replace(/[^a-z]/g, "");
      return word.length >= 4 && drug.toLowerCase().replace(/[^a-z]/g, "").includes(word);
    });
    if (hit) out.push({ drug, allergy: hit });
  }
  return out;
}

/** True when every conflicting drug is covered by the doctor's override and a reason is given. */
export function overrideCovers(conflicts: AllergyConflict[], override: { reason: string; drugs: string[] } | undefined): boolean {
  if (!conflicts.length) return true;
  if (!override || override.reason.trim().length < 5) return false;
  return conflicts.every((c) => override.drugs.includes(c.drug));
}
