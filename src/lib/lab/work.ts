import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountEntries, accounts, formRecords, labResults, labWork, patients, receiptLines, receipts, services, user } from "@/db/schema";
import { accountBalancesKobo, lagosToday, type Client } from "@/lib/accounts";
import { lagosTimeToUtc } from "@/lib/appointments/types";
import { logEvent, type ActorRole } from "@/lib/activity";
import { withDoctorTitle } from "@/lib/doctor-title";
import { LAB_TEST_BY_ID } from "@/lib/lab-tests/catalog";
import { frozenTestsFor } from "@/lib/lab/requests";
import { notify } from "@/lib/notifications/in-app";
import { labRequestDataSchema } from "@/lib/validators/lab-request";
import type { PaymentArrangement } from "@/lib/payment-arrangement";
import {
  ageOf,
  LAB_COMPLETED_DAYS,
  LAB_WAIT_WARN_MS,
  type LabHistoryItem,
  type LabPaymentChip,
  type LabQueueRow,
  type LabResultEntry,
  type LabTab,
} from "@/lib/lab/labels";

/**
 * Step 59: the laboratory's work on lab requests (docs/LAB.md).
 *
 *   Drafts       (Step 60) the lab's own requests, saved, not sent
 *   Awaiting     (Step 60) sent by the lab for a cash patient, not yet paid, unclaimed
 *   payment
 *   Waiting      a request the doctor completed, or the lab's own once paid or
 *                charged to the account: unclaimed, no results
 *   In progress  claimed by someone in the lab, no results yet
 *   Completed    results entered, the first entry in the last 7 days
 *
 * A claim is a signal, not a lock: anyone in the lab may enter the results.
 * Results are APPEND-ONLY (a DB trigger refuses any change): a correction is
 * a new entry pointing at the one it replaces, with a reason, so a result a
 * doctor may already have acted on is never overwritten.
 *
 * Payment is shown as a chip and NEVER blocks the work: an emergency sample
 * is run and the money sorted afterwards.
 */

export type LabActor = { id: string; name: string; role: ActorRole };
export type LabResult<T = undefined> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409; error: string };

const labelOf = (id: string) => LAB_TEST_BY_ID.get(id)?.label ?? id;
const testsOf = (data: unknown) => labRequestDataSchema.safeParse(data).data?.testsSelected ?? [];

type RequestTest = { id: string; label: string };

/**
 * The tests on each request: frozen catalogue tests on a lab-raised request
 * (Step 60), else the doctor's ticked checklist.
 */
async function requestTests(client: Client, records: { id: string; data: unknown }[]): Promise<Map<string, RequestTest[]>> {
  const frozen = await frozenTestsFor(client, records.map((r) => r.id));
  return new Map(
    records.map((r) => [r.id, frozen.get(r.id)?.map((t) => ({ id: t.id, label: t.name })) ?? testsOf(r.data).map((id) => ({ id, label: labelOf(id) }))]),
  );
}

// ---------------------------------------------------------------------------
// Payment chip
// ---------------------------------------------------------------------------

type PaymentInput = {
  id: string;
  patientId: string;
  accountId: string;
  arrangement: PaymentArrangement;
  createdAt: Date;
  /** Test names, as they'd be written on a receipt. */
  tests: string[];
  /** Step 60: a lab-raised request knows whether it was paid. */
  billingStatus?: string | null;
  paidReceiptId?: string | null;
};

/**
 * NHIS/KACHMA: Scheme. Billing and company accounts: On account. Cash: Paid
 * when every requested test is on an issued receipt for the patient since the
 * request was made, or, when the tests were posted to the account, when the
 * account owes nothing. Otherwise Not paid. A request the lab raised (Step 60)
 * is Paid once a receipt from its cashier queue paid it.
 */
export async function labPaymentChips(client: Client, reqs: PaymentInput[]): Promise<Map<string, LabPaymentChip>> {
  const out = new Map<string, LabPaymentChip>();
  const cash = reqs.filter((r) => {
    if (r.arrangement === "nhis" || r.arrangement === "kachma") {
      out.set(r.id, { status: "scheme", label: `Scheme · ${r.arrangement.toUpperCase()}` });
      return false;
    }
    if (r.arrangement === "billing" || r.arrangement === "corporate") {
      out.set(r.id, { status: "on_account", label: "On account" });
      return false;
    }
    if (r.billingStatus) {
      out.set(r.id, r.paidReceiptId ? { status: "paid", label: "Paid" } : { status: "not_paid", label: "Not paid" });
      return false;
    }
    return true;
  });
  if (!cash.length) return out;

  const posted = new Set(
    (
      await client
        .selectDistinct({ id: accountEntries.formRecordId })
        .from(accountEntries)
        .where(and(inArray(accountEntries.formRecordId, cash.map((r) => r.id)), isNull(accountEntries.voidedAt)))
    ).map((r) => r.id),
  );
  const balances = await accountBalancesKobo(client, [...new Set(cash.filter((r) => posted.has(r.id)).map((r) => r.accountId))]);
  const paidLines = await client
    .select({ patientId: receipts.patientId, issuedAt: receipts.issuedAt, name: sql<string>`lower(coalesce(${services.name}, ${receiptLines.description}))` })
    .from(receiptLines)
    .innerJoin(receipts, eq(receiptLines.receiptId, receipts.id))
    .leftJoin(services, eq(receiptLines.serviceId, services.id))
    .where(and(inArray(receipts.patientId, [...new Set(cash.map((r) => r.patientId))]), eq(receipts.status, "issued")));

  for (const r of cash) {
    const receipted = paidLines.filter((l) => l.patientId === r.patientId && l.issuedAt >= r.createdAt).map((l) => l.name);
    const everyTest = r.tests.length > 0 && r.tests.every((t) => receipted.includes(t.toLowerCase()));
    const accountClear = posted.has(r.id) && (balances.get(r.accountId) ?? 0) <= 0;
    out.set(r.id, everyTest || accountClear ? { status: "paid", label: "Paid" } : { status: "not_paid", label: "Not paid" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

const firstResult = db
  .select({ formRecordId: labResults.formRecordId, at: sql<Date>`min(${labResults.enteredAt})`.as("first_at") })
  .from(labResults)
  .groupBy(labResults.formRecordId)
  .as("first_result");

const claimer = sql<string | null>`(SELECT name FROM "user" WHERE id = ${labWork.claimedBy})`;

/** Lab requests with the lab's state (completed ones unless `drafts`), for the queue and the dashboard. */
function requestRows(where: ReturnType<typeof and> | ReturnType<typeof sql>, orderBy: ReturnType<typeof sql> | ReturnType<typeof asc>, drafts = false) {
  return db
    .select({
      id: formRecords.id,
      createdAt: formRecords.createdAt,
      completedAt: formRecords.completedAt,
      data: formRecords.data,
      creatorName: user.name,
      patientId: patients.id,
      surname: patients.surname,
      firstNames: patients.firstNames,
      hospitalNumber: patients.hospitalNumber,
      age: patients.age,
      dob: patients.dob,
      sex: patients.sex,
      accountId: patients.accountId,
      arrangement: accounts.paymentArrangement,
      raisedByLab: labWork.raisedByLab,
      billingStatus: labWork.billingStatus,
      paidReceiptId: labWork.paidReceiptId,
      claimedByName: claimer,
      claimedAt: labWork.claimedAt,
      resultsAt: firstResult.at,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .innerJoin(user, eq(formRecords.createdBy, user.id))
    .leftJoin(labWork, eq(labWork.formRecordId, formRecords.id))
    .leftJoin(firstResult, eq(firstResult.formRecordId, formRecords.id))
    .where(and(eq(formRecords.type, "lab"), eq(formRecords.status, drafts ? "draft" : "completed"), isNull(formRecords.deletedAt), where))
    .orderBy(orderBy);
}

type RequestRow = Awaited<ReturnType<typeof requestRows>>[number];

function requestedBy(r: { raisedByLab: boolean | null; data: unknown; creatorName: string }): string {
  if (r.raisedByLab) return "Laboratory";
  const doctor = labRequestDataSchema.safeParse(r.data).data?.referringDoctor;
  return doctor ? withDoctorTitle(doctor) : r.creatorName;
}

async function toQueueRows(rows: RequestRow[], now: Date, waiting: boolean): Promise<LabQueueRow[]> {
  const tests = await requestTests(db, rows);
  const chips = await labPaymentChips(
    db,
    rows.map((r) => ({
      id: r.id,
      patientId: r.patientId,
      accountId: r.accountId,
      arrangement: r.arrangement,
      createdAt: r.createdAt,
      tests: (tests.get(r.id) ?? []).map((t) => t.label),
      billingStatus: r.billingStatus,
      paidReceiptId: r.paidReceiptId,
    })),
  );
  return rows.map((r) => ({
    id: r.id,
    raisedAt: (r.completedAt ?? r.createdAt).toISOString(),
    patient: {
      id: r.patientId,
      name: `${r.firstNames} ${r.surname}`.trim() || "Unnamed patient",
      hospitalNumber: r.hospitalNumber,
      age: ageOf(r.age, r.dob),
      sex: r.sex ?? "",
    },
    tests: (tests.get(r.id) ?? []).map((t) => t.label),
    indication: labRequestDataSchema.safeParse(r.data).data?.provisionalDiagnosis ?? "",
    requestedBy: requestedBy(r),
    raisedByLab: Boolean(r.raisedByLab),
    billingStatus: r.billingStatus ?? null,
    claimedBy: r.claimedByName,
    claimedAt: r.claimedAt?.toISOString() ?? null,
    resultsAt: r.resultsAt ? new Date(r.resultsAt).toISOString() : null,
    payment: chips.get(r.id) ?? { status: "not_paid", label: "Not paid" },
    late: waiting && now.getTime() - (r.completedAt ?? r.createdAt).getTime() > LAB_WAIT_WARN_MS,
  }));
}

export async function labQueue(tab: LabTab, now = new Date()): Promise<LabQueueRow[]> {
  const since = new Date(now.getTime() - LAB_COMPLETED_DAYS * 86_400_000);
  const raised = sql`coalesce(${formRecords.completedAt}, ${formRecords.createdAt})`;
  // Unpaid: sent for a cash patient (by the lab or, Step 61, a doctor). Claimable all the same: payment never blocks the work.
  const unpaid = sql`${labWork.billingStatus} = 'awaiting_payment'`;
  const rows =
    tab === "drafts"
      ? // Step 61: the lab's own drafts; a doctor's unfinished request stays with the doctor.
        await requestRows(sql`${labWork.billingStatus} = 'draft' AND ${labWork.raisedByLab}`, desc(formRecords.updatedAt), true)
      : tab === "awaiting_payment"
        ? await requestRows(and(isNull(firstResult.at), isNull(labWork.claimedBy), unpaid), asc(labWork.sentAt))
        : tab === "waiting"
          ? await requestRows(and(isNull(firstResult.at), isNull(labWork.claimedBy), sql`${labWork.billingStatus} IS DISTINCT FROM 'awaiting_payment'`), asc(raised))
          : tab === "in_progress"
            ? await requestRows(and(isNull(firstResult.at), isNotNull(labWork.claimedBy)), asc(labWork.claimedAt))
            : await requestRows(sql`${firstResult.at} >= ${since.toISOString()}::timestamptz`, desc(firstResult.at));
  return toQueueRows(rows, now, tab === "waiting");
}

/** The dashboard's figures. */
export async function labCounts(now = new Date()) {
  const [waiting, inProgress, awaitingPayment] = await Promise.all([labQueue("waiting", now), labQueue("in_progress", now), labQueue("awaiting_payment", now)]);
  const startOfDay = lagosTimeToUtc(lagosToday(), "00:00");
  const [today] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(firstResult)
    .innerJoin(formRecords, eq(formRecords.id, firstResult.formRecordId))
    .where(and(sql`${firstResult.at} >= ${startOfDay.toISOString()}::timestamptz`, isNull(formRecords.deletedAt)));
  return { waiting, inProgress: inProgress.length, awaitingPayment: awaitingPayment.length, completedToday: today?.n ?? 0 };
}

// ---------------------------------------------------------------------------
// Claim, results, walk-in
// ---------------------------------------------------------------------------

async function requestFor(client: Client, recordId: string) {
  const [r] = await client
    .select({ id: formRecords.id, status: formRecords.status, data: formRecords.data, createdBy: formRecords.createdBy, patientId: formRecords.patientId, surname: patients.surname, firstNames: patients.firstNames, raisedByLab: labWork.raisedByLab })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .leftJoin(labWork, eq(labWork.formRecordId, formRecords.id))
    .where(and(eq(formRecords.id, recordId), eq(formRecords.type, "lab"), isNull(formRecords.deletedAt)));
  return r;
}

/** Claim a waiting request. Two people pressing Claim at once: the first wins, the second is told who. */
export async function claimLabRequest(actor: LabActor, recordId: string): Promise<LabResult> {
  const req = await requestFor(db, recordId);
  if (!req) return { ok: false, status: 404, error: "That lab request isn't there any more" };
  if (req.status !== "completed") return { ok: false, status: 409, error: "The doctor hasn't finished this request yet" };
  const now = new Date();
  const claimed = await db
    .insert(labWork)
    .values({ formRecordId: recordId, claimedBy: actor.id, claimedAt: now })
    .onConflictDoUpdate({ target: labWork.formRecordId, set: { claimedBy: actor.id, claimedAt: now }, setWhere: isNull(labWork.claimedBy) })
    .returning({ id: labWork.formRecordId });
  if (!claimed.length) {
    const [w] = await db.select({ name: claimer }).from(labWork).where(eq(labWork.formRecordId, recordId));
    return { ok: false, status: 409, error: `${w?.name ?? "Someone"} in the lab has already claimed this request` };
  }
  await logEvent({
    category: "records",
    action: "lab.claimed",
    summary: `${actor.name} claimed a lab request for ${req.firstNames} ${req.surname}`.trim(),
    actorId: actor.id,
    actorLabel: actor.name,
    actorRoleAtTime: actor.role,
    targetType: "form_record",
    targetId: recordId,
  });
  return { ok: true, value: undefined };
}

export type ResultsInput = { recordId: string; values: Record<string, string>; comment: string; correctsId?: string | null; reason?: string | null };

/** Results, or a correction of them. Never changes an entry already made. */
export async function enterLabResults(actor: LabActor, input: ResultsInput): Promise<LabResult<{ id: string }>> {
  const comment = (input.comment ?? "").trim().slice(0, 2000);
  const reason = (input.reason ?? "").trim().slice(0, 500);
  return db.transaction(async (tx): Promise<LabResult<{ id: string }>> => {
    const req = await requestFor(tx, input.recordId);
    if (!req) return { ok: false, status: 404, error: "That lab request isn't there any more" };
    if (req.status !== "completed") return { ok: false, status: 409, error: "The doctor hasn't finished this request yet" };
    const tests = (await requestTests(tx, [req])).get(req.id) ?? [];
    const results = tests.map((t) => ({ testId: t.id, label: t.label, value: String(input.values?.[t.id] ?? "").trim().slice(0, 500) }));
    if (!results.some((r) => r.value)) return { ok: false, status: 400, error: "Enter at least one result" };

    const entries = await tx.select({ id: labResults.id, correctsId: labResults.correctsId }).from(labResults).where(eq(labResults.formRecordId, input.recordId));
    const current = entries.find((e) => !entries.some((x) => x.correctsId === e.id));
    if (input.correctsId) {
      if (!reason) return { ok: false, status: 400, error: "Say why the result is being corrected" };
      if (!current || current.id !== input.correctsId) return { ok: false, status: 409, error: "These results were corrected meanwhile: reload to see the latest" };
    } else if (current) {
      return { ok: false, status: 409, error: "Results are already entered: enter a correction instead" };
    }

    const [row] = await tx
      .insert(labResults)
      .values({
        formRecordId: input.recordId,
        results,
        comment,
        enteredBy: actor.id,
        enteredByName: actor.name,
        correctsId: input.correctsId ?? null,
        correctionReason: input.correctsId ? reason : null,
      })
      .onConflictDoNothing()
      .returning({ id: labResults.id });
    if (!row) return { ok: false, status: 409, error: "Someone else entered these results a moment ago: reload to see them" };
    // Whoever enters results has, in effect, taken the request.
    await tx.insert(labWork).values({ formRecordId: input.recordId, claimedBy: actor.id, claimedAt: new Date() }).onConflictDoNothing();
    await tx.update(labWork).set({ claimedBy: actor.id, claimedAt: new Date() }).where(and(eq(labWork.formRecordId, input.recordId), isNull(labWork.claimedBy)));

    const patient = `${req.firstNames} ${req.surname}`.trim();
    const corrected = Boolean(input.correctsId);
    if (!req.raisedByLab) {
      await notify(tx, { users: [req.createdBy], except: actor.id }, {
        kind: "lab_result",
        title: `${corrected ? "Corrected lab results" : "Lab results in"}: ${patient || "a patient"}`,
        body: corrected ? `Corrected by ${actor.name}: ${reason}` : `Entered by ${actor.name} · ${tests.length} test${tests.length === 1 ? "" : "s"}`,
        link: `/lab?recordId=${input.recordId}`,
        relatedType: "form_record",
        relatedId: input.recordId,
      });
    }
    await logEvent({
      tx,
      category: "records",
      action: corrected ? "lab.results_corrected" : "lab.results_entered",
      summary: corrected ? `${actor.name} corrected the lab results for ${patient}: ${reason}` : `${actor.name} entered lab results for ${patient}`,
      actorId: actor.id,
      actorLabel: actor.name,
      actorRoleAtTime: actor.role,
      targetType: "form_record",
      targetId: input.recordId,
      metadata: { resultId: row.id, correctsId: input.correctsId ?? null },
    });
    return { ok: true, value: { id: row.id } };
  });
}

// ---------------------------------------------------------------------------
// Reading results
// ---------------------------------------------------------------------------

export async function labResultsFor(client: Client, recordIds: string[]): Promise<Map<string, LabResultEntry[]>> {
  const out = new Map<string, LabResultEntry[]>(recordIds.map((id) => [id, []]));
  if (!recordIds.length) return out;
  const rows = await client.select().from(labResults).where(inArray(labResults.formRecordId, recordIds)).orderBy(asc(labResults.enteredAt));
  for (const r of rows) {
    out.get(r.formRecordId)!.push({
      id: r.id,
      results: r.results,
      comment: r.comment,
      enteredByName: r.enteredByName,
      enteredAt: r.enteredAt.toISOString(),
      correctsId: r.correctsId,
      correctionReason: r.correctionReason,
      current: !rows.some((x) => x.correctsId === r.id),
    });
  }
  return out;
}

/** Whether the lab raised it (no doctor ordered it). */
export async function raisedByLab(client: Client, recordId: string): Promise<boolean> {
  const [w] = await client.select({ v: labWork.raisedByLab }).from(labWork).where(eq(labWork.formRecordId, recordId));
  return Boolean(w?.v);
}

/** A patient's completed lab requests with their results, newest first: what the lab sees of the patient's history. */
export async function labHistoryFor(patientId: string): Promise<LabHistoryItem[]> {
  const rows = await db
    .select({ id: formRecords.id, createdAt: formRecords.createdAt, completedAt: formRecords.completedAt, data: formRecords.data, creatorName: user.name, raisedByLab: labWork.raisedByLab })
    .from(formRecords)
    .innerJoin(user, eq(formRecords.createdBy, user.id))
    .leftJoin(labWork, eq(labWork.formRecordId, formRecords.id))
    .where(and(eq(formRecords.patientId, patientId), eq(formRecords.type, "lab"), eq(formRecords.status, "completed"), isNull(formRecords.deletedAt)))
    .orderBy(desc(sql`coalesce(${formRecords.completedAt}, ${formRecords.createdAt})`));
  const [results, tests] = await Promise.all([labResultsFor(db, rows.map((r) => r.id)), requestTests(db, rows)]);
  return rows.map((r) => ({
    id: r.id,
    raisedAt: (r.completedAt ?? r.createdAt).toISOString(),
    tests: (tests.get(r.id) ?? []).map((t) => t.label),
    indication: labRequestDataSchema.safeParse(r.data).data?.provisionalDiagnosis ?? "",
    requestedBy: requestedBy(r),
    raisedByLab: Boolean(r.raisedByLab),
    results: results.get(r.id) ?? [],
  }));
}

/** The payment chip for one request (the request page). */
export async function labPaymentFor(recordId: string): Promise<LabPaymentChip | null> {
  const [r] = await db
    .select({
      id: formRecords.id,
      patientId: patients.id,
      accountId: patients.accountId,
      arrangement: accounts.paymentArrangement,
      createdAt: formRecords.createdAt,
      data: formRecords.data,
      billingStatus: labWork.billingStatus,
      paidReceiptId: labWork.paidReceiptId,
    })
    .from(formRecords)
    .innerJoin(patients, eq(formRecords.patientId, patients.id))
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .leftJoin(labWork, eq(labWork.formRecordId, formRecords.id))
    .where(eq(formRecords.id, recordId));
  if (!r) return null;
  const tests = (await requestTests(db, [r])).get(r.id) ?? [];
  return (await labPaymentChips(db, [{ ...r, tests: tests.map((t) => t.label) }])).get(r.id) ?? null;
}

/**
 * What the printout adds to a lab request: the raised-by-lab line and the
 * results as they stand. `changedAt` is the later of the form's last change
 * and the latest result, so a cached PDF is never stale after results arrive.
 */
export async function labPrintExtras(recordId: string, formUpdatedAt: Date) {
  const [byLab, results, frozen] = await Promise.all([raisedByLab(db, recordId), labResultsFor(db, [recordId]), frozenTestsFor(db, [recordId])]);
  const entries = results.get(recordId) ?? [];
  const latest = entries.reduce((t, e) => Math.max(t, new Date(e.enteredAt).getTime()), formUpdatedAt.getTime());
  return {
    raisedByLab: byLab,
    results: entries.find((e) => e.current) ?? null,
    // Step 60: a lab-raised request lists its catalogue tests (the doctor's checklist is empty).
    tests: (frozen.get(recordId) ?? []).map((t) => ({ name: t.name, subTests: t.subTests })),
    changedAt: new Date(latest),
  };
}

/** The tests on one request, for its results panel. */
export async function labRequestTests(recordId: string, data: unknown): Promise<RequestTest[]> {
  return (await requestTests(db, [{ id: recordId, data }])).get(recordId) ?? [];
}
