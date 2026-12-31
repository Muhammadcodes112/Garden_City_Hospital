import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, formRecords, labRequestTests, labTests, labWork, patients } from "@/db/schema";
import { lagosToday, postEntries, registerPatient, type Client } from "@/lib/accounts";
import { logEvent, type ActorRole } from "@/lib/activity";
import { formatHospitalNo } from "@/lib/hospital-number-blocks";
import { formatKobo } from "@/lib/money";
import { buildSearchText } from "@/lib/search";
import { labRequestDataSchema } from "@/lib/validators/lab-request";
import { isLabCategory, type LabCatalogueTest } from "@/lib/lab/catalogue";
import { getSavedSignatureUrl } from "@/lib/signature";
import { notify } from "@/lib/notifications/in-app";

/**
 * Step 60: a lab request raised from the priced catalogue (docs/LAB.md).
 * Step 61: the one lab request form, with two callers: the laboratory (marked
 * raised by the laboratory) and a doctor (marked raised by that doctor, with
 * their name and saved signature on the printout). On sending, in one transaction:
 *   Cash                     awaiting payment: in the cashier's queue
 *   Billing/NHIS/KACHMA/Corp each test posted to the account as a 'lab' charge,
 *                            straight to awaiting sample (the Waiting queue)
 * The prices are FROZEN onto the request when it is sent: a later price
 * change never alters it. Nothing here refuses to run an unpaid test.
 */

type Actor = { id: string; name: string; role: ActorRole };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type RequestResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409; error: string };
const fail = (status: 400 | 404 | 409, error: string) => ({ ok: false, status, error }) as const;

export type WalkInPatient = { surname: string; firstNames: string; age: string; sex: string };

export type LabRequestInput = {
  /** A draft being finished or sent. */
  draftId?: string | null;
  /** A registered patient, or a walk-in with no record (one is made). */
  patientId?: string | null;
  walkIn?: WalkInPatient | null;
  indication: string;
  collectionTime: string;
  testIds: string[];
  send: boolean;
  /** Step 61: who raises it. A doctor's request is theirs; anyone else's is the laboratory's. */
  by?: "doctor" | "laboratory";
};

export type SentRequest = { id: string; route: "cashier" | "account" | "draft"; tests: number; totalKobo: number; patientId: string };

const SEXES = new Set(["Male", "Female"]);

/**
 * A walk-in: a private patient who did not come from a doctor. A real
 * hospital number on a Cash account, marked registered by the lab for
 * reception to complete; no folder fee is asked of them.
 */
async function walkInPatient(tx: Tx, actor: Actor, w: WalkInPatient): Promise<RequestResult<{ id: string }>> {
  const surname = w.surname.trim().slice(0, 80);
  const firstNames = w.firstNames.trim().slice(0, 120);
  const age = w.age.trim().slice(0, 12);
  if (!surname || !firstNames) return fail(400, "Enter the walk-in's surname and first names");
  if (!age) return fail(400, "Enter the walk-in's age: reference ranges depend on it");
  if (!SEXES.has(w.sex)) return fail(400, "Choose the walk-in's sex: reference ranges depend on it");
  const [row] = await tx.execute<{ n: string }>(sql`select reserve_hospital_block(1)::text as n`);
  const n = Number(row!.n);
  const res = await registerPatient(tx, actor, { surname: surname.toUpperCase(), firstNames, age, sex: w.sex }, { mode: "new", account: { type: "individual", hospitalNo: formatHospitalNo(n), arrangement: "cash" } });
  if (!res.ok) return fail(res.status === 403 ? 400 : res.status, res.error);
  await tx.update(accounts).set({ hospitalNoN: n, registeredByLab: true, registrationPaid: true }).where(eq(accounts.id, res.value.accountId));
  await logEvent({
    tx,
    category: "records",
    action: "patient.registered_by_lab",
    summary: `${actor.name} in the lab registered walk-in ${firstNames} ${surname.toUpperCase()} (${res.value.hospitalNo}) for a lab test; reception to complete the record`,
    actorId: actor.id,
    actorLabel: actor.name,
    actorRoleAtTime: actor.role,
    targetType: "patient",
    targetId: res.value.patientId,
    metadata: { accountId: res.value.accountId, hospitalNo: res.value.hospitalNo },
  });
  return { ok: true, value: { id: res.value.patientId } };
}

/** Save as draft, or send: to the cashier (cash) or to the account (everyone else). */
export async function saveLabRequest(actor: Actor, input: LabRequestInput): Promise<RequestResult<SentRequest>> {
  const ids = [...new Set((input.testIds ?? []).filter((x) => typeof x === "string"))];
  if (!ids.length) return fail(400, "Tick at least one test");
  const byDoctor = input.by === "doctor";
  // A walk-in is the lab's own customer: a doctor's patient is registered by reception.
  if (byDoctor && input.walkIn) return fail(400, "Find the patient: walk-ins are registered by the lab or reception");
  if (!input.walkIn && !input.patientId) return fail(400, byDoctor ? "Find the patient" : "Find the patient, or tick Walk-in");
  const indication = (input.indication ?? "").trim().slice(0, 500);
  const collectionTime = /^\d{2}:\d{2}$/.test(input.collectionTime ?? "") ? input.collectionTime : "";

  const signature = byDoctor ? await getSavedSignatureUrl(actor.id) : null;

  return db.transaction(async (tx): Promise<RequestResult<SentRequest>> => {
    const tests = await tx
      .select({ id: labTests.id, name: labTests.name, category: labTests.category, subTests: labTests.subTests, priceKobo: labTests.priceKobo, isActive: labTests.isActive })
      .from(labTests)
      .where(inArray(labTests.id, ids))
      .orderBy(asc(labTests.sortOrder));
    if (tests.length !== ids.length || tests.some((t) => !t.isActive)) return fail(409, "A test you ticked was removed from the catalogue meanwhile: reload the form");

    let draft: { id: string; patientId: string } | null = null;
    if (input.draftId) {
      const [d] = await tx
        .select({ id: formRecords.id, patientId: formRecords.patientId, status: labWork.billingStatus })
        .from(formRecords)
        .innerJoin(labWork, eq(labWork.formRecordId, formRecords.id))
        .where(and(eq(formRecords.id, input.draftId), eq(formRecords.type, "lab"), isNull(formRecords.deletedAt)))
        .for("update");
      if (!d) return fail(404, "That draft isn't there any more");
      if (d.status !== "draft") return fail(409, "This request was already sent");
      draft = { id: d.id, patientId: d.patientId };
    }

    let patientId: string;
    if (input.walkIn) {
      const made = await walkInPatient(tx, actor, input.walkIn);
      if (!made.ok) return made;
      patientId = made.value.id;
    } else patientId = input.patientId!;
    const [patient] = await tx
      .select({ id: patients.id, surname: patients.surname, firstNames: patients.firstNames, hospitalNumber: patients.hospitalNumber, accountId: patients.accountId, arrangement: accounts.paymentArrangement, phone: patients.phone })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(eq(patients.id, patientId));
    if (!patient || patient.hospitalNumber.startsWith("DRAFT-")) return fail(404, "Choose a registered patient, or tick Walk-in");

    const today = lagosToday();
    const data = labRequestDataSchema.parse({
      testsSelected: [],
      provisionalDiagnosis: indication,
      referringDoctor: byDoctor ? actor.name : "",
      ...(signature ? { doctorSignature: { mode: "image", data: signature } } : {}),
      formDate: today,
      collectionDate: today,
      collectionTime,
    });
    const now = new Date();
    const status = input.send ? ("completed" as const) : ("draft" as const);
    const searchText = `${buildSearchText(patient, data, "lab")} ${tests.map((t) => t.name).join(" ")}`.toLowerCase();
    let recordId: string;
    if (draft) {
      await tx
        .update(formRecords)
        .set({ patientId, data, status, completedAt: input.send ? now : null, searchText, updatedAt: now })
        .where(eq(formRecords.id, draft.id));
      await tx.delete(labRequestTests).where(eq(labRequestTests.formRecordId, draft.id));
      recordId = draft.id;
    } else {
      const [r] = await tx
        .insert(formRecords)
        .values({ type: "lab", patientId, status, completedAt: input.send ? now : null, data, searchText, createdBy: actor.id })
        .returning({ id: formRecords.id });
      recordId = r!.id;
    }
    // The prices as they stand now. Once sent they never change (lab_request_tests can't be updated).
    await tx.insert(labRequestTests).values(
      tests.map((t, i) => ({ formRecordId: recordId, testId: t.id, name: t.name, category: t.category, subTests: t.subTests, priceKobo: t.priceKobo, position: i })),
    );
    const totalKobo = tests.reduce((s, t) => s + t.priceKobo, 0);
    const cash = patient.arrangement === "cash";
    const billingStatus = !input.send ? "draft" : cash ? "awaiting_payment" : "awaiting_sample";
    const work = { raisedByLab: !byDoctor, raisedBy: actor.id, patientId, billingStatus, totalKobo: input.send ? totalKobo : null, sentAt: input.send ? now : null } as const;
    await tx.insert(labWork).values({ formRecordId: recordId, ...work }).onConflictDoUpdate({ target: labWork.formRecordId, set: work });

    const name = `${patient.firstNames} ${patient.surname}`.trim();
    if (input.send && !cash) {
      const posted = await postEntries(
        tx,
        actor,
        patient.accountId,
        tests.map((t) => ({ kind: "charge" as const, category: "lab" as const, description: `Laboratory: ${t.name}`, amountKobo: t.priceKobo, patientId, formRecordId: recordId, entryDate: today })),
        "form",
      );
      // Rolls the request back with it: a request that couldn't be charged isn't sent.
      if (!posted.ok) throw new PostRefused(posted.error);
    }
    await logEvent({
      tx,
      category: "records",
      action: !input.send ? "lab.request_drafted" : cash ? "lab.request_sent_to_cashier" : "lab.request_charged_to_account",
      summary: !input.send
        ? `${actor.name} saved a draft lab request for ${name} (${patient.hospitalNumber}): ${tests.length} test${tests.length === 1 ? "" : "s"}`
        : `${actor.name} raised a lab request for ${name} (${patient.hospitalNumber}): ${tests.length} test${tests.length === 1 ? "" : "s"}, ${formatKobo(totalKobo)}, ${cash ? "sent to the cashier" : "charged to the account"}`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "form_record",
      targetId: recordId,
      metadata: { formType: "lab", raisedByLab: !byDoctor, tests: tests.map((t) => t.name), totalKobo, arrangement: patient.arrangement, billingStatus },
    });
    // Step 59/61: the lab hears of a doctor's request when it is sent (its own needs no telling).
    if (input.send && byDoctor) {
      await notify(tx, { roles: ["laboratory"] }, {
        kind: "lab_request_waiting",
        title: `New lab request: ${name}`,
        body: `From ${actor.name} · ${tests.length} test${tests.length === 1 ? "" : "s"}${cash ? " · awaiting payment at the cashier" : ""}`,
        link: cash ? "/lab-requests?tab=awaiting_payment" : "/lab-requests",
        relatedType: "form_record",
        relatedId: recordId,
      });
    }
    return { ok: true, value: { id: recordId, route: !input.send ? "draft" : cash ? "cashier" : "account", tests: tests.length, totalKobo, patientId } };
  }).catch((e) => {
    if (e instanceof PostRefused) return fail(409, `The account refused the charge, so nothing was sent: ${e.message}`);
    throw e;
  });
}

class PostRefused extends Error {}

/** A draft, to finish on the request form. */
export type LabDraft = {
  id: string;
  /** Step 61: who started it, and whether it is the lab's own (who may finish it). */
  createdBy: string | null;
  raisedByLab: boolean;
  patient: { id: string; name: string; hospitalNumber: string; age: string; sex: string; arrangement: string };
  indication: string;
  collectionTime: string;
  testIds: string[];
};

export async function labDraft(recordId: string): Promise<LabDraft | null> {
  const [r] = await db
    .select({
      id: formRecords.id,
      data: formRecords.data,
      patientId: patients.id,
      surname: patients.surname,
      firstNames: patients.firstNames,
      hospitalNumber: patients.hospitalNumber,
      age: patients.age,
      sex: patients.sex,
      arrangement: accounts.paymentArrangement,
      billingStatus: labWork.billingStatus,
      createdBy: formRecords.createdBy,
      raisedByLab: labWork.raisedByLab,
    })
    .from(formRecords)
    .innerJoin(labWork, eq(labWork.formRecordId, formRecords.id))
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .where(and(eq(formRecords.id, recordId), isNull(formRecords.deletedAt)));
  if (!r || r.billingStatus !== "draft") return null;
  const tests = await db.select({ id: labRequestTests.testId }).from(labRequestTests).where(eq(labRequestTests.formRecordId, recordId)).orderBy(asc(labRequestTests.position));
  const data = labRequestDataSchema.safeParse(r.data).data;
  return {
    id: r.id,
    createdBy: r.createdBy,
    raisedByLab: r.raisedByLab,
    patient: { id: r.patientId, name: `${r.firstNames} ${r.surname}`.trim(), hospitalNumber: r.hospitalNumber, age: r.age ?? "", sex: r.sex ?? "", arrangement: r.arrangement },
    indication: data?.provisionalDiagnosis ?? "",
    collectionTime: data?.collectionTime ?? "",
    testIds: tests.map((t) => t.id),
  };
}

/** Step 61: a doctor finishes their own drafts, the lab its own; a super admin any. */
export function mayFinishDraft(role: string, userId: string, d: Pick<LabDraft, "createdBy" | "raisedByLab">): boolean {
  if (role === "super_admin") return true;
  if (role === "doctor") return !d.raisedByLab && d.createdBy === userId;
  return d.raisedByLab;
}

/** The tests frozen on a catalogue request (none on a doctor's request from before Step 61). */
export async function frozenTestsFor(client: Client, recordIds: string[]): Promise<Map<string, (Pick<LabCatalogueTest, "id" | "name" | "subTests" | "priceKobo"> & { category: string })[]>> {
  const out = new Map<string, (Pick<LabCatalogueTest, "id" | "name" | "subTests" | "priceKobo"> & { category: string })[]>();
  if (!recordIds.length) return out;
  const rows = await client.select().from(labRequestTests).where(inArray(labRequestTests.formRecordId, recordIds)).orderBy(asc(labRequestTests.position));
  for (const r of rows) {
    const list = out.get(r.formRecordId) ?? [];
    list.push({ id: r.testId, name: r.name, subTests: r.subTests, priceKobo: r.priceKobo, category: isLabCategory(r.category) ? r.category : "other" });
    out.set(r.formRecordId, list);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The cashier's side. On the cashier connection: lab_work and lab_request_tests
// only (scripts/setup-cashier-role.ts), never the clinical record.
// ---------------------------------------------------------------------------

export type AwaitingLabPayment = {
  id: string;
  patientId: string;
  patientName: string;
  hospitalNo: string;
  sentAt: string;
  tests: { name: string; priceKobo: number }[];
  totalKobo: number;
};

export async function awaitingLabPayment(client: Client, limit = 50): Promise<AwaitingLabPayment[]> {
  const rows = await client
    .select({
      id: labWork.formRecordId,
      patientId: patients.id,
      name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})`,
      hospitalNo: patients.hospitalNumber,
      sentAt: labWork.sentAt,
      totalKobo: labWork.totalKobo,
    })
    .from(labWork)
    .innerJoin(patients, eq(labWork.patientId, patients.id))
    .where(eq(labWork.billingStatus, "awaiting_payment"))
    .orderBy(asc(labWork.sentAt))
    .limit(limit);
  if (!rows.length) return [];
  const tests = await client
    .select({ id: labRequestTests.formRecordId, name: labRequestTests.name, priceKobo: labRequestTests.priceKobo })
    .from(labRequestTests)
    .where(inArray(labRequestTests.formRecordId, rows.map((r) => r.id)))
    .orderBy(asc(labRequestTests.position));
  return rows.map((r) => ({
    id: r.id,
    patientId: r.patientId,
    patientName: r.name,
    hospitalNo: r.hospitalNo,
    sentAt: (r.sentAt ?? new Date()).toISOString(),
    tests: tests.filter((t) => t.id === r.id).map((t) => ({ name: t.name, priceKobo: t.priceKobo })),
    totalKobo: r.totalKobo ?? 0,
  }));
}

/**
 * Called in the receipt's transaction: a receipt for the request's patient
 * that names every test on it pays the request, which moves to the lab's
 * Waiting queue. A receipt that leaves a test off pays nothing here (the
 * cashier takes it from the queue again); nothing is ever refused.
 */
export async function payLabRequest(
  tx: Client,
  input: { labRequestId: string; receiptId: string; patientId: string | null; lineDescriptions: string[] },
): Promise<{ paid: boolean; reason?: string }> {
  const [w] = await tx
    .select({ status: labWork.billingStatus, patientId: labWork.patientId })
    .from(labWork)
    .where(eq(labWork.formRecordId, input.labRequestId));
  if (!w || w.status !== "awaiting_payment") return { paid: false, reason: "That lab request was not waiting for payment" };
  if (w.patientId !== input.patientId) return { paid: false, reason: "The receipt is for a different patient from the lab request" };
  const tests = await tx.select({ name: labRequestTests.name }).from(labRequestTests).where(eq(labRequestTests.formRecordId, input.labRequestId));
  const named = new Set(input.lineDescriptions.map((d) => d.trim().toLowerCase()));
  if (!tests.every((t) => named.has(t.name.toLowerCase()))) return { paid: false, reason: "Not every test on the lab request is on the receipt" };
  await tx
    .update(labWork)
    .set({ billingStatus: "awaiting_sample", paidReceiptId: input.receiptId, paidAt: new Date() })
    .where(and(eq(labWork.formRecordId, input.labRequestId), eq(labWork.billingStatus, "awaiting_payment")));
  return { paid: true };
}

/** A voided receipt un-pays the lab request it paid: back in the cashier's queue. Work already begun on it carries on (never blocked). */
export async function unpayLabRequests(tx: Client, receiptId: string): Promise<void> {
  await tx
    .update(labWork)
    .set({ billingStatus: "awaiting_payment", paidReceiptId: null, paidAt: null })
    .where(and(eq(labWork.paidReceiptId, receiptId), eq(labWork.billingStatus, "awaiting_sample")));
}

/** Where a request for this patient goes when sent: the cashier (cash) or the account. No amount. */
export async function labPatientCover(patientId: string): Promise<{ route: "cashier" | "account"; label: string } | null> {
  const [r] = await db
    .select({ arrangement: accounts.paymentArrangement })
    .from(patients)
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .where(eq(patients.id, patientId));
  if (!r) return null;
  if (r.arrangement === "cash") return { route: "cashier", label: "Cash" };
  const label = r.arrangement === "nhis" || r.arrangement === "kachma" ? r.arrangement.toUpperCase() : r.arrangement === "corporate" ? "Corporate" : "Billing";
  return { route: "account", label };
}
