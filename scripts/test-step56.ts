/**
 * Step 56: a patient view never shows another patient's data.
 *   1. The guard: a deliberately wrong record is caught (and right ones pass).
 *   2. The fixes are in place: the case file is keyed and re-seeded per patient,
 *      every form editor is keyed by its record, the API stamps patient ids,
 *      drafts restore only into their own record.
 *
 *   npx tsx scripts/test-step56.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findMismatch, historyMismatch } from "../src/lib/patient-guard";

let failed = 0;
let passed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const good = {
  patient: { id: A },
  records: [{ patientId: A }, { patientId: A }],
  vitals: [{ patientId: A }],
  receipts: [{ patientId: A }],
  payments: [{ patientId: A }],
};

console.log("\nThe guard");
check("a patient's own history passes", historyMismatch(A, good) === null);
check("an empty history passes", historyMismatch(A, { patient: { id: A } }) === null);
for (const list of ["records", "vitals", "receipts", "payments"] as const) {
  const injected = { ...good, [list]: [...good[list], { patientId: B }] };
  const m = historyMismatch(A, injected);
  check(`a wrong record injected into ${list} is caught`, m !== null && m.expected === A && m.found === B, m ? m.where : "not caught");
}
const wrongPatient = historyMismatch(A, { ...good, patient: { id: B } });
check("a history for another patient is caught", wrongPatient?.found === B);
check("a record with no patient id is caught", historyMismatch(A, { ...good, records: [{}] })?.found === "(none)");
check("the case file's body for B under A's header is caught", findMismatch(A, [B], "case file")?.found === B);
check("the case file's own body passes", findMismatch(A, [A], "case file") === null);

console.log("\nThe fixes");
const view = read("src/components/patients/patients-view.tsx");
check("the case file is keyed by patient id", /<PatientCaseFileModal\s+key=\{selectedPatient\.id\}/.test(view));
const modal = read("src/components/patients/patient-case-file-modal.tsx");
check("the case file body is seeded per patient and stamped with the id", /function caseFileForm\(patient: PatientRecord\)[\s\S]{0,80}patientId: patient\.id/.test(modal));
check("the case file re-seeds when the patient changes", /if \(seededFor !== patient\.id\)[\s\S]{0,200}setFormData\(caseFileForm\(patient\)\)/.test(modal));
check("the case file refuses to draw or save on a mismatch", modal.includes("{mismatch ? <RecordMismatch") && /handleSave = async \(\) => \{\s+if \(mismatch\)/.test(modal));
check("the case file header shows the patient's own hospital number", !/\{formData\.hospitalNumber\}\n\s+<\/span>/.test(modal.slice(0, modal.indexOf("PHYSICAL PINK"))));

const history = read("src/components/patients/patient-history.tsx");
check("the history hook checks every answer", history.includes("historyMismatch(patientId, data)"));
check("the history hook drops the last patient's lists on a switch", /if \(loadedFor !== patientId\)[\s\S]{0,300}setRecords\(\[\]\)/.test(history));
check("history, records and vitals each refuse on a mismatch", (history.match(/if \(mismatch\) return <RecordMismatch/g) ?? []).length === 3);

const api = read("src/app/api/patients/[id]/route.ts");
check("the patient API stamps records and receipts with their patient id", api.includes("patientId: formRecords.patientId") && api.includes("patientId: receipts.patientId"));

for (const page of ["lab/page.tsx", "prescription/page.tsx", "medical-report/page.tsx", "prescription/[id]/page.tsx", "medical-report/[id]/page.tsx"]) {
  const src = read(`src/app/(staff)/${page}`);
  const mounts = src.match(/<(LabFormEditor|PrescriptionFormEditor|MedicalReportEditor)\b[^>]*>/g) ?? [];
  check(`${page}: every editor is keyed by its record`, mounts.length > 0 && mounts.every((m) => /key=\{(record|initial)\.recordId\}/.test(m)), mounts.join(" "));
}
for (const f of ["prescription/prescription-form-editor.tsx", "lab/lab-form-editor.tsx", "medical-report/medical-report-editor.tsx"]) {
  const src = read(`src/components/${f}`);
  check(`${f}: refuses state loaded for another record`, src.includes('findMismatch(initial.recordId, [loadedRecord], "form editor")') && src.includes("if (mismatch) return <RecordMismatch"));
}
check("a saved draft restores only into its own record", read("src/hooks/use-form-autosave.ts").includes("found.record_id !== recordId ? null : found"));

console.log(`\n${failed ? `${failed} FAILED, ` : "All "}${passed} passed.`);
process.exit(failed ? 1 : 0);
