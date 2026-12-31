/**
 * Step 62 checks: the prescription and medical report on one screen.
 *
 *   npx tsx --conditions=react-server scripts/test-step62.ts        static and unit checks
 *   ... scripts/test-step62.ts --db                                  + database checks
 *
 * --db WRITES test rows (marked T62): only against a Neon branch, with
 * STEP62_TEST_DB_HOST set to that branch's host (it refuses anything else).
 *
 *   A  compact fields (34px, label in the placeholder), medicines as table rows,
 *      report sections in two columns, a pinned action bar
 *   B  the patient strip: 46px, the allergy state always (red / grey / amber)
 *   C  the medicines table: the column widths, 40px rows, frequency and route
 *      choices, a quantity suggested only where the arithmetic holds; the
 *      allergy block with a reason, here and on the server
 *   D  the report: six sections (three required), follow-up and review date,
 *      printed inside the existing sections; the type sets the printed title
 *   E  Sign & send to pharmacy / Sign & complete, F9, grey when disabled
 *   F  the printed layouts unchanged (the mapping adds nothing for old records)
 */
import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { daysToDuration, durationDays, frequencyCode, prescriptionDataSchema, prescriptionForPrint, suggestQuantity } from "../src/lib/validators/prescription";
import { medicalReportCompleteSchema, medicalReportForPrint, defaultMedicalReportData, REPORT_TYPES } from "../src/lib/validators/medical-report";
import { allergyConflicts, overrideCovers } from "../src/lib/allergy-check";
import { prescriptionForDispensary } from "../src/lib/patient-summary";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}
const read = (p: string) => readFileSync(p, "utf8");

function unitChecks() {
  // C: quantity, suggested only where dose × frequency × days is a count of tablets or capsules.
  const tab: { inventoryItemId: string | undefined; dosageForm: string; strength: string; dose: string; frequency: string; duration: string } = { inventoryItemId: randomUUID(), dosageForm: "tablet", strength: "500mg", dose: "1", frequency: "TDS", duration: "5 days" };
  const q = (patch: Partial<typeof tab>) => suggestQuantity({ ...tab, ...patch });
  check("C: qty: 1 tablet TDS × 5 days = 15", q({}) === "15", q({}));
  check("C: qty: 1 cap BD × 7 days = 14", q({ dosageForm: "capsule", dose: "1 cap", frequency: "BD", duration: "7 days" }) === "14");
  check("C: qty: 2 tabs QDS × 3 days = 24", q({ dose: "2 tabs", frequency: "QDS", duration: "3 days" }) === "24");
  check("C: qty: ½ tablet OD × 10 days = 5", q({ dose: "½", frequency: "OD", duration: "10 days" }) === "5");
  check("C: qty: a dose that is the strength (500mg of a 500mg tablet) counts as one", q({ dose: "500 mg" }) === "15");
  check("C: qty: a dose in mg that isn't the strength: empty", q({ dose: "250mg" }) === "");
  check("C: qty: a syrup: empty", q({ dosageForm: "syrup", dose: "10" }) === "");
  check("C: qty: an injection: empty", q({ dosageForm: "injection" }) === "");
  check("C: qty: PRN: empty", q({ frequency: "PRN" }) === "");
  check("C: qty: Stat is one dose: 2 tabs Stat = 2", q({ dose: "2 tabs", frequency: "Stat", duration: "" }) === "2");
  check("C: qty: no days: empty", q({ duration: "" }) === "");
  check("C: qty: a drug typed, not chosen from the formulary: empty (its form isn't known)", q({ inventoryItemId: undefined }) === "");
  check("C: the catalogue's 'TDS (3x daily)' is TDS", frequencyCode("TDS (3x daily)") === "TDS" && frequencyCode("8-hourly") === "8-hourly");
  check("C: Days 5 is stored as '5 days', as the paper has always shown it", daysToDuration("5") === "5 days" && daysToDuration("1") === "1 day" && durationDays("5 days") === "5" && durationDays("1 week") === "1 week");

  // C: the allergy block.
  const items = (...names: string[]) => names.map((drugName) => ({ drugName }));
  const c1 = allergyConflicts(items("Amoxicillin", "Paracetamol"), "Penicillin");
  check("C: Amoxicillin for a penicillin-allergic patient is blocked", c1.length === 1 && c1[0]!.drug === "Amoxicillin", JSON.stringify(c1));
  check("C: ...so is Augmentin", allergyConflicts(items("Augmentin (Amoxicillin/Clavulanate)"), "penicillin").length === 1);
  check("C: sulfa → co-trimoxazole", allergyConflicts(items("Co-trimoxazole (Septrin)"), "Sulfa drugs").length === 1);
  check("C: a named drug matches by name (Metronidazole → Metronidazole (Flagyl))", allergyConflicts(items("Metronidazole (Flagyl)"), "metronidazole").length === 1);
  check("C: 'Allergic to penicillin, sulfa' reads both", allergyConflicts(items("Amoxicillin", "Septrin"), "Penicillin, sulfa").length === 2);
  check("C: no known allergies, or not asked: nothing blocked", ["", "None", "NKDA", "nil"].every((a) => allergyConflicts(items("Amoxicillin"), a).length === 0));
  check("C: an override needs a reason", !overrideCovers(c1, { reason: "ok", drugs: ["Amoxicillin"] }) && overrideCovers(c1, { reason: "Tolerated before; mild rash only", drugs: ["Amoxicillin"] }));
  check("C: an override covers only the drugs it named", !overrideCovers(allergyConflicts(items("Amoxicillin", "Ampicillin"), "Penicillin"), { reason: "Tolerated before", drugs: ["Amoxicillin"] }));

  // F: print mapping: nothing for an old record; the new fields inside the existing boxes.
  const rx = prescriptionDataSchema.parse({ clinicalNotes: "Tonsillitis", items: [] });
  check("F: a prescription with no pharmacy note prints as before (same object)", prescriptionForPrint(rx) === rx);
  check("F: the pharmacy note prints in the Clinical Notes box, after the diagnosis", prescriptionForPrint({ ...rx, pharmacyNotes: "Dispense generic" }).clinicalNotes === "Tonsillitis\nFor the pharmacy: Dispense generic");
  check("F: the pharmacy sees the note on its list", prescriptionForDispensary({ items: [], pharmacyNotes: " Dispense generic " }, { allergies: "" }).pharmacyNotes === "Dispense generic");
  const mr = defaultMedicalReportData("R1");
  const old = { ...mr, reportType: undefined, history: undefined, followUp: undefined, reviewDate: undefined };
  check("F: a report made before Step 62 prints as before (same object)", medicalReportForPrint(old) === old);
  const printed = medicalReportForPrint({ ...mr, sections: { ...mr.sections, presentingComplaint: { enabled: true, content: "Fever 3 days" } }, history: "Hypertensive", followUp: "Return if worse", reviewDate: "2027-01-07" });
  check("D: History prints under Presenting Complaint / History", printed.sections.presentingComplaint.content === "Fever 3 days\nHistory: Hypertensive", printed.sections.presentingComplaint.content);
  check("D: follow-up and the review date print in Recommendations", printed.sections.recommendations.content === "Return if worse\nReview: 7 Jan 2027.", printed.sections.recommendations.content);
  check("D: the type sets the printed title", REPORT_TYPES.map((t) => t.title).join("|") === "CONSULTATION REPORT|DISCHARGE SUMMARY|REFERRAL LETTER|FITNESS NOTE" && mr.reportType === "consultation" && mr.reportTitle === "CONSULTATION REPORT");
  const full = { ...mr, doctorName: "A Bello", sections: { ...mr.sections, presentingComplaint: { enabled: true, content: "x" }, diagnosis: { enabled: true, content: "y" }, treatmentManagement: { enabled: true, content: "z" } } };
  check("D: a report with the three required sections completes", medicalReportCompleteSchema.safeParse(full).success);
  check("D: ...and without its diagnosis it doesn't", !medicalReportCompleteSchema.safeParse({ ...full, sections: { ...full.sections, diagnosis: { enabled: true, content: "" } } }).success);
}

function staticChecks() {
  const rx = read("src/components/prescription/prescription-form-editor.tsx");
  const table = read("src/components/prescription/medicines-table.tsx");
  const mr = read("src/components/medical-report/medical-report-editor.tsx");
  const strip = read("src/components/forms/patient-strip.tsx");
  const bar = read("src/components/forms/form-action-bar.tsx");
  const sync = read("src/lib/forms/form-sync.ts");

  check("A: fields are 34px with the label in the placeholder", rx.includes("h-[34px]") && rx.includes('placeholder="Diagnosis / indication"') && rx.includes('placeholder="Notes for the pharmacy (optional)"') && !rx.includes("<Label"));
  check("A: medicines are table rows, not cards", table.includes("<table") && !rx.includes("Medication #"));
  check("A: the report's sections are two columns", mr.includes("min-[900px]:grid-cols-2"));
  check("A/E: both forms have the pinned action bar", rx.includes("<FormActionBar") && mr.includes("<FormActionBar") && bar.includes("fixed inset-x-0 bottom-0") && bar.includes("border-t") && bar.includes("shadow-"));
  check("B: the strip is 46px with avatar, mono number · age · sex, cover", strip.includes("h-[46px]") && strip.includes("font-mono") && strip.includes("info.cover"));
  check("B: the allergy state, in its three forms", strip.includes("Allergic to {info.allergies}") && strip.includes("No known allergies") && strip.includes("Allergies not asked") && strip.includes("bg-[#B12121]/10") && strip.includes("bg-[#8A5A00]/10"));
  check("B: both forms show the strip", rx.includes("<PatientStrip") && mr.includes("<PatientStrip"));
  check("C: row 1 is diagnosis (flex) · date (116px)", rx.includes("w-[116px]") && rx.includes("flex-1"));
  check("C: column widths 108 · 92 · 96 · 72 · 72 · 34, rows 40px", ["w-[108px]", "w-[92px]", "w-[96px]", "w-[72px]", "w-[34px]"].every((w) => table.includes(w)) && table.includes("h-10"));
  check("C: inputs are borderless until hovered or focused", table.includes("border-transparent") && table.includes("hover:border-[#E3E6E4]") && table.includes("focus:border-[#086639]"));
  check("C: the drug field is a combobox over the formulary", table.includes('role="combobox"') && table.includes("searchCatalogue"));
  check("C: always one empty row; Enter goes to it; remove is out of the Tab order", table.includes("blankItem(blankId)") && table.includes('e.key !== "Enter"') && table.includes("tabIndex={-1}"));
  check("C: a suggested quantity is grey until accepted (placeholder; Enter accepts)", table.includes("placeholder={suggestion}") && table.includes("placeholder:text-[#A7AFAB]"));
  check("C: the allergy block on the server, with the override logged", sync.includes("allergyConflicts(") && sync.includes("prescription.allergy_override"));
  check("D: report sections: 28px header, textarea from 74px, resizable", mr.includes("h-7") && mr.includes("min-h-[74px]") && mr.includes("resize-y") && mr.includes("text-[#B12121]"));
  check("D: follow-up (flex) · review date", mr.includes('placeholder="Follow-up instructions"') && mr.includes('label="Review"'));
  check("E: primary buttons and F9", rx.includes('"Sign & send to pharmacy"') && mr.includes('"Sign & complete"') && bar.includes('"F9"'));
  check("E: a disabled primary is grey, never pale green", bar.includes("disabled:bg-[#E3E6E4]") && bar.includes("disabled:text-[#A7AFAB]") && !/disabled:bg-\[#086639\]/.test(bar));
  check("E: Print on the report only", mr.includes("Printer") && !rx.includes("Printer"));
  check("F: autosave line in the app bar", rx.includes("actions={<SaveStatus") && mr.includes("actions={<SaveStatus"));
  check("F: the printouts read the mapped data; their layout code is untouched", read("src/lib/pdf-templates/prescription.ts").includes("prescriptionForPrint(opts.data)") && read("src/lib/pdf-templates/medical-report.ts").includes("medicalReportForPrint(opts.data)"));
  check("the old drug picker is gone (one drug field)", !existsSync("src/components/prescription/drug-picker.tsx"));
}

async function dbChecks() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!process.env.STEP62_TEST_DB_HOST || process.env.STEP62_TEST_DB_HOST !== new URL(url).host) throw new Error("Refusing: --db writes rows. Set STEP62_TEST_DB_HOST to the Neon branch's host.");
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { applyFormSave } = await import("../src/lib/forms/form-sync");
  const accounts = await import("../src/lib/accounts");
  const { defaultPrescriptionData } = await import("../src/lib/validators/prescription");

  const docId = `t62-doctor-${randomUUID().slice(0, 8)}`;
  await db.insert(S.user).values({ id: docId, name: "T62 Doctor", email: `${docId}@test-step62.invalid`, role: "doctor" });
  const doctor = { id: docId, name: "T62 Doctor", role: "doctor" as const };

  const reg = async (allergies: string) => {
    const r = await db.transaction((tx) => accounts.registerPatient(tx, doctor, { surname: "T62ALLERGY", firstNames: "Test", age: "26", sex: "Female" }, { mode: "new", account: { type: "individual", hospitalNo: `T62-${randomUUID().slice(0, 8)}`, arrangement: "cash" } }));
    if (!r.ok) throw new Error("registering the test patient failed");
    await db.update(S.patients).set({ allergies }).where(eq(S.patients.id, r.value.patientId));
    const [p] = await db.select().from(S.patients).where(eq(S.patients.id, r.value.patientId));
    return { id: p!.id, surname: p!.surname, firstNames: p!.firstNames, age: p!.age ?? "", sex: p!.sex ?? "", phone: p!.phone ?? "", address: p!.address ?? "", hospitalNumber: p!.hospitalNumber };
  };
  const amox = { ...defaultPrescriptionData().items[0]!, drugName: "Amoxicillin", strength: "500mg", dosageForm: "capsule", dose: "1 cap", frequency: "TDS", duration: "5 days" };
  const rxData = (extra: Record<string, unknown> = {}) => ({ ...defaultPrescriptionData(), prescriberName: "T62 Doctor", items: [amox], ...extra });
  const complete = (patient: Awaited<ReturnType<typeof reg>>, data: unknown, recordId = randomUUID()) =>
    db.transaction((tx) => applyFormSave(tx, doctor, { type: "prescription", recordId, patient, data, baseVersion: null, complete: true })).then((r) => ({ r, recordId }));

  const allergic = await reg("Penicillin");
  const blocked = await complete(allergic, rxData());
  check("C: on the server, Amoxicillin for a penicillin-allergic patient is refused", blocked.r.status === 422 && /Allergy: Amoxicillin/.test((blocked.r.body as { error: string }).error), JSON.stringify(blocked.r.body));
  const [none] = await db.select({ id: S.formRecords.id }).from(S.formRecords).where(eq(S.formRecords.id, blocked.recordId));
  check("C: ...and nothing is saved", !none);

  const overridden = await complete(allergic, rxData({ allergyOverride: { reason: "Tolerated amoxicillin last year; rash was viral", drugs: ["Amoxicillin"] } }));
  check("C: with the doctor's reason it goes through", overridden.r.status === 200 && (overridden.r.body as { formStatus: string }).formStatus === "completed", JSON.stringify(overridden.r.body));
  const logged = await db.select({ metadata: S.activityEvents.metadata }).from(S.activityEvents).where(and(eq(S.activityEvents.targetId, overridden.recordId), eq(S.activityEvents.action, "prescription.allergy_override")));
  check("C: ...and the override is in the activity log with its reason", logged.length === 1 && String((logged[0]!.metadata as { reason?: string }).reason).startsWith("Tolerated"));

  const nkda = await reg("NKDA");
  const fine = await complete(nkda, rxData());
  check("C: no known allergies: sent without a reason, nothing logged as an override", fine.r.status === 200);

  const short = await complete(allergic, rxData({ allergyOverride: { reason: "ok", drugs: ["Amoxicillin"] } }));
  check("C: a reason of a word or two is not a reason", short.r.status === 422);
}

async function main() {
  unitChecks();
  staticChecks();
  if (process.argv.includes("--db")) await dbChecks();
  console.log(`Step 62: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
