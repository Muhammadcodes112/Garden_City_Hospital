import "server-only";
import { notify } from "@/lib/notifications/in-app";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import type { db } from "@/db";
import { activityEvents, formRecords, inventoryItems, patients } from "@/db/schema";
import { countChangedFields, logEvent, type ActorRole } from "@/lib/activity";
import { autopostCompletedForm, registerPatient } from "@/lib/accounts";
import { buildSearchText } from "@/lib/search";
import { personName } from "@/lib/person-name";
import { allergyConflicts, overrideCovers } from "@/lib/allergy-check";
import { labRequestCompleteSchema, labRequestDataSchema } from "@/lib/validators/lab-request";
import { prescriptionCompleteSchema, prescriptionDataSchema } from "@/lib/validators/prescription";
import { medicalReportCompleteSchema, medicalReportDataSchema } from "@/lib/validators/medical-report";
import { draftPatientSchema, patientSchema } from "@/lib/validators/patient";
import type { FormType } from "@/lib/validators/form-data";

/**
 * Step 54: every save and completion of a lab request, prescription or medical
 * report, online or offline, arrives here from the PC's sync queue
 * (src/app/api/offline/sync). One path, so the offline one is the one used
 * every day.
 *
 * A save names the version it was made from. If the record has moved since
 * (another PC, another doctor), it is a conflict: nothing is written, both
 * versions go back to the PC, and the person chooses. The one exception is a
 * save identical to what is already stored: that is a retry of a save that
 * went through, and it is answered as a success.
 *
 * A form made offline doesn't exist here yet: its first save creates it, with
 * the id the PC gave it (and its new patient, with the id the PC gave that).
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Config = {
  label: string;
  incomplete: string;
  draft: z.ZodTypeAny;
  complete: z.ZodTypeAny;
};

const CONFIG: Record<FormType, Config> = {
  lab: { label: "lab request", incomplete: "Lab Request Incomplete", draft: labRequestDataSchema, complete: labRequestCompleteSchema },
  prescription: { label: "prescription", incomplete: "Prescription Incomplete", draft: prescriptionDataSchema, complete: prescriptionCompleteSchema },
  medical_report: { label: "medical report", incomplete: "Report Incomplete", draft: medicalReportDataSchema, complete: medicalReportCompleteSchema },
};

export type FormPatient = { id: string; surname: string; firstNames: string; age: string; sex: string; phone: string; address: string; hospitalNumber: string };

export type FormSyncInput = {
  type: FormType;
  recordId: string;
  patient: FormPatient;
  data: unknown;
  /** The version this save was made from; null for a form made on the PC and never sent. */
  baseVersion: number | null;
  complete: boolean;
  /** Set when the person has just chosen between their version and the online one. */
  resolution?: "mine" | "theirs" | "merge";
};

export type FormState = { version: number; updatedAt: string; status: "draft" | "completed"; patient: FormPatient; data: unknown };

export type FormSyncResult =
  | { status: 200; body: { version: number; updatedAt: string; formStatus: "draft" | "completed"; hospitalNumber: string; refNo?: string } }
  | { status: 409; body: { error: string; conflict: FormState & { updatedBy: string | null } } }
  | { status: 422; body: { error: string } };

type Actor = { id: string; name: string; role: ActorRole };

/** Key order doesn't matter: two saves with the same content compare equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const PATIENT_KEYS = ["surname", "firstNames", "age", "sex", "phone", "address"] as const;
const samePatient = (a: FormPatient, b: FormPatient) => a.id === b.id && PATIENT_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));

/** Fields the server owns: a save from the PC never blanks them. */
function keepServerFields(type: FormType, incoming: Record<string, unknown>, stored: Record<string, unknown> | null) {
  if (type === "medical_report" && !incoming.refNo && stored?.refNo) incoming.refNo = stored.refNo;
  return incoming;
}

async function nextMedicalReportRef(tx: Tx): Promise<string> {
  const year = new Date().getFullYear();
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(formRecords).where(eq(formRecords.type, "medical_report"));
  return `GCSH/MR/${year}/${String((row?.n ?? 0) + 1).padStart(4, "0")}`;
}

async function loadPatient(tx: Tx, id: string): Promise<FormPatient | null> {
  const [p] = await tx
    .select({ id: patients.id, surname: patients.surname, firstNames: patients.firstNames, age: patients.age, sex: patients.sex, phone: patients.phone, address: patients.address, hospitalNumber: patients.hospitalNumber })
    .from(patients)
    .where(eq(patients.id, id))
    .limit(1);
  return p ? { ...p, age: p.age ?? "", sex: p.sex ?? "", phone: p.phone ?? "", address: p.address ?? "" } : null;
}

async function lastEditor(tx: Tx, recordId: string): Promise<string | null> {
  const [e] = await tx
    .select({ who: activityEvents.actorLabel })
    .from(activityEvents)
    .where(and(eq(activityEvents.targetId, recordId), inArray(activityEvents.action, ["record.created", "record.edited", "record.completed", "record.reopened"])))
    .orderBy(desc(activityEvents.occurredAt))
    .limit(1);
  return e?.who ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function applyFormSave(tx: Tx, actor: Actor, input: FormSyncInput): Promise<FormSyncResult> {
  const cfg = CONFIG[input.type];
  if (!cfg) return { status: 422, body: { error: "Unknown form type" } };
  if (!UUID.test(input.recordId) || !UUID.test(input.patient?.id ?? "")) return { status: 422, body: { error: "The form or patient id is not valid" } };

  const draftData = cfg.draft.safeParse(input.data);
  if (!draftData.success) return { status: 422, body: { error: `This ${cfg.label} has a field the server can't read: ${draftData.error.issues[0]?.message ?? "invalid data"}` } };

  const [existing] = await tx
    .select({ type: formRecords.type, version: formRecords.version, status: formRecords.status, data: formRecords.data, patientId: formRecords.patientId, deletedAt: formRecords.deletedAt, updatedAt: formRecords.updatedAt })
    .from(formRecords)
    .where(eq(formRecords.id, input.recordId))
    .for("update")
    .limit(1);

  if (existing && existing.type !== input.type) return { status: 422, body: { error: "That id belongs to a different kind of form" } };
  if (!existing && input.baseVersion !== null) return { status: 422, body: { error: `This ${cfg.label} is no longer online (deleted and emptied from the bin). Your copy stays on this PC.` } };
  if (existing?.deletedAt) return { status: 422, body: { error: `This ${cfg.label} was deleted online. Your copy stays on this PC; restore it from the bin to keep working on it.` } };

  const stored = existing ? (existing.data as Record<string, unknown>) : null;
  const data = keepServerFields(input.type, { ...(draftData.data as Record<string, unknown>) }, stored);
  const storedPatient = existing ? await loadPatient(tx, existing.patientId) : null;
  const incomingPatient: FormPatient = { ...input.patient, surname: personName(input.patient.surname), firstNames: personName(input.patient.firstNames) };
  const sameContent = Boolean(existing && storedPatient && stable(data) === stable(stored) && samePatient(incomingPatient, storedPatient));

  if (existing?.status === "completed") {
    if (sameContent) return ok(existing.version, existing.updatedAt, "completed", storedPatient!.hospitalNumber, data);
    return { status: 422, body: { error: `This ${cfg.label} was completed online while this PC had changes. Your version stays on this PC; reopen the form online to add them.` } };
  }

  if (existing && input.baseVersion !== existing.version && !(sameContent && !input.complete)) {
    if (!sameContent) {
      await logEvent({
        tx,
        category: "records",
        action: "record.sync_conflict",
        summary: `${actor.name}'s offline changes to a ${cfg.label} met newer changes made online; nothing was overwritten, ${actor.name} chooses`,
        actorId: actor.id,
        actorRoleAtTime: actor.role,
        actorLabel: actor.name,
        targetType: "form_record",
        targetId: input.recordId,
        metadata: { formType: input.type, baseVersion: input.baseVersion, serverVersion: existing.version },
      });
      return {
        status: 409,
        body: {
          error: "Changed online since this PC's copy",
          conflict: { version: existing.version, updatedAt: existing.updatedAt.toISOString(), status: existing.status, patient: storedPatient!, data: stored, updatedBy: await lastEditor(tx, input.recordId) },
        },
      };
    }
  }

  // The patient: the one on file, or a new one the PC made (a draft until registered).
  let patientRow = storedPatient?.id === incomingPatient.id ? storedPatient : await loadPatient(tx, incomingPatient.id);
  if (!patientRow) {
    const made = await registerPatient(
      tx,
      { id: actor.id, name: actor.name, role: actor.role },
      { surname: "", firstNames: "", age: "", sex: "", phone: "", address: "" },
      { mode: "new", account: { type: "individual", hospitalNo: `DRAFT-${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}` } },
      incomingPatient.id,
    );
    if (!made.ok) return { status: 422, body: { error: made.error } };
    patientRow = await loadPatient(tx, incomingPatient.id);
  }
  const patientValues = draftPatientSchema.safeParse({ ...incomingPatient, hospitalNumber: incomingPatient.hospitalNumber || patientRow!.hospitalNumber });
  if (!patientValues.success) return { status: 422, body: { error: `Patient: ${patientValues.error.issues[0]?.message ?? "invalid details"}` } };

  let finalData = data;
  if (input.complete) {
    const p = patientSchema.safeParse(patientValues.data);
    if (!p.success) return { status: 422, body: { error: `Patient Info Required: ${p.error.issues[0]?.message ?? "Please fill in all required patient info"}` } };
    const d = cfg.complete.safeParse(data);
    if (!d.success) return { status: 422, body: { error: `${cfg.incomplete}: ${d.error.issues[0]?.message ?? "required fields are missing"}` } };
    finalData = d.data as Record<string, unknown>;
    if (input.type === "prescription") {
      // Step 62: a drug the patient's recorded allergies rule out needs the doctor's reason, here as in the editor.
      const [a] = await tx.select({ allergies: patients.allergies }).from(patients).where(eq(patients.id, incomingPatient.id)).limit(1);
      const rx = finalData as { items: { drugName: string }[]; allergyOverride?: { reason: string; drugs: string[] } };
      const conflicts = allergyConflicts(rx.items, a?.allergies);
      if (!overrideCovers(conflicts, rx.allergyOverride)) {
        const list = conflicts.map((c) => `${c.drug} (allergic to ${c.allergy})`).join(", ");
        return { status: 422, body: { error: `Allergy: ${list}. Give a reason to prescribe it anyway, or change the drug.` } };
      }
      if (conflicts.length) {
        await log(tx, actor, "prescription.allergy_override", `${actor.name} prescribed despite a recorded allergy: ${conflicts.map((c) => `${c.drug} (allergic to ${c.allergy})`).join(", ")}`, input, {
          formType: input.type,
          drugs: conflicts.map((c) => c.drug),
          allergies: conflicts.map((c) => c.allergy),
          reason: rx.allergyOverride!.reason.trim().slice(0, 500),
        });
      }
    }
  }

  if (input.type === "medical_report" && !finalData.refNo) finalData = { ...finalData, refNo: await nextMedicalReportRef(tx) };

  // As the old save did: a hospital number typed on the form reaches the account through the
  // patients trigger (scripts/step29-accounts.ts). A form made offline has none yet: keep the draft's.
  await tx.update(patients).set({ ...patientValues.data, updatedAt: new Date() }).where(eq(patients.id, incomingPatient.id));
  const searchText = buildSearchText(patientValues.data, finalData, input.type);
  const now = new Date();

  if (!existing) {
    await tx.insert(formRecords).values({ id: input.recordId, type: input.type, patientId: incomingPatient.id, status: "draft", data: finalData, searchText, createdBy: actor.id });
    await log(tx, actor, "record.created", `${actor.name} created a new ${cfg.label}`, input, { formType: input.type });
  }
  if (existing || input.complete) {
    await tx
      .update(formRecords)
      .set({ patientId: incomingPatient.id, data: finalData, searchText, updatedAt: now, ...(input.complete ? { status: "completed" as const, completedAt: now } : {}) })
      .where(eq(formRecords.id, input.recordId));
  }

  if (existing) {
    const changedFields = countChangedFields(stored ?? {}, finalData);
    if (changedFields > 0) {
      await log(tx, actor, "record.edited", `${actor.name} edited a ${cfg.label} (${changedFields} field${changedFields === 1 ? "" : "s"} changed)`, input, { formType: input.type, changedFields });
    }
  }

  if (input.complete) {
    if (input.type === "prescription") {
      // Each catalogue drug on the prescription counts once, so the picker learns what the hospital prescribes.
      const items = (finalData.items ?? []) as { inventoryItemId?: string | null }[];
      const drugIds = [...new Set(items.map((i) => i.inventoryItemId).filter((id): id is string => Boolean(id)))];
      if (drugIds.length) await tx.update(inventoryItems).set({ dispenseCount: sql`${inventoryItems.dispenseCount} + 1` }).where(inArray(inventoryItems.id, drugIds));
      // Step 57: the pharmacy has a new prescription to dispense.
      const p = patientValues.data as { firstNames?: string; surname?: string };
      await notify(tx, { roles: ["pharmacist"] }, {
        kind: "prescription_to_dispense",
        title: `New prescription: ${`${p.firstNames ?? ""} ${p.surname ?? ""}`.trim() || "a patient"}`,
        body: `From ${actor.name} · ${items.length} item${items.length === 1 ? "" : "s"}`,
        link: "/prescriptions",
        relatedType: "form_record",
        relatedId: input.recordId,
      });
    }
    if (input.type === "lab") {
      // Step 59: the laboratory has a new request waiting.
      const p = patientValues.data as { firstNames?: string; surname?: string };
      const tests = ((finalData.testsSelected ?? []) as string[]).length;
      await notify(tx, { roles: ["laboratory"] }, {
        kind: "lab_request_waiting",
        title: `New lab request: ${`${p.firstNames ?? ""} ${p.surname ?? ""}`.trim() || "a patient"}`,
        body: `From ${actor.name} · ${tests} test${tests === 1 ? "" : "s"}`,
        link: "/lab-requests",
        relatedType: "form_record",
        relatedId: input.recordId,
      });
    }
    // Step 29: the charge on the patient's account, when the hospital has turned it on (not for a report).
    if (input.type !== "medical_report") {
      await autopostCompletedForm(tx, { id: actor.id, name: actor.name, role: actor.role }, { recordId: input.recordId, type: input.type, patientId: incomingPatient.id, data: finalData });
    }
    await log(tx, actor, "record.completed", `${actor.name} completed a ${cfg.label}`, input, { formType: input.type });
  }

  if (input.resolution) {
    const how = { mine: "kept their own version", theirs: "kept the online version", merge: "merged the two field by field" }[input.resolution];
    await log(tx, actor, "record.sync_conflict_resolved", `${actor.name} resolved a conflict on a ${cfg.label}: ${how}`, input, { formType: input.type, resolution: input.resolution });
  }

  const [after] = await tx.select({ version: formRecords.version, updatedAt: formRecords.updatedAt, status: formRecords.status }).from(formRecords).where(eq(formRecords.id, input.recordId));
  return ok(after!.version, after!.updatedAt, after!.status, patientRow!.hospitalNumber, finalData);
}

function ok(version: number, updatedAt: Date, formStatus: "draft" | "completed", hospitalNumber: string, data: Record<string, unknown>): FormSyncResult {
  return { status: 200, body: { version, updatedAt: updatedAt.toISOString(), formStatus, hospitalNumber, ...(typeof data.refNo === "string" && data.refNo ? { refNo: data.refNo } : {}) } };
}

function log(tx: Tx, actor: Actor, action: string, summary: string, input: FormSyncInput, metadata: Record<string, unknown>) {
  return logEvent({ tx, category: "records", action, summary, actorId: actor.id, actorRoleAtTime: actor.role, actorLabel: actor.name, targetType: "form_record", targetId: input.recordId, metadata });
}
