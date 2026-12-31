"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/authz";
import type { ActorRole } from "@/lib/activity";
import { claimLabRequest, enterLabResults, type ResultsInput } from "@/lib/lab/work";
import { labDraft, labPatientCover, mayFinishDraft, saveLabRequest, type LabRequestInput, type SentRequest } from "@/lib/lab/requests";
import { addLabTest, confirmLabTestPrice, priceHistoryOf, setLabTestActive, updateLabTest, type LabPriceChange } from "@/lib/lab/catalogue-server";

type Result<T = undefined> = { success: true; value: T } | { success: false; error: string };

/** Step 59: the lab's actions. Every one is the lab's (or a super admin's) and nobody else's. */
async function labActor() {
  const session = await requireCan("lab.work");
  return { id: session.user.id, name: session.user.name, role: session.role as ActorRole };
}

export async function claimLabRequestAction(recordId: string): Promise<Result> {
  const actor = await labActor();
  const res = await claimLabRequest(actor, String(recordId));
  revalidatePath("/lab-requests");
  revalidatePath("/dashboard");
  return res.ok ? { success: true, value: undefined } : { success: false, error: res.error };
}

export async function enterLabResultsAction(input: ResultsInput): Promise<Result<{ id: string }>> {
  const actor = await labActor();
  const res = await enterLabResults(actor, {
    recordId: String(input.recordId),
    values: Object.fromEntries(Object.entries(input.values ?? {}).map(([k, v]) => [String(k), String(v ?? "")])),
    comment: String(input.comment ?? ""),
    correctsId: input.correctsId ? String(input.correctsId) : null,
    reason: input.reason ? String(input.reason) : null,
  });
  revalidatePath("/lab-requests");
  revalidatePath("/lab");
  return res.ok ? { success: true, value: res.value } : { success: false, error: res.error };
}

/** Step 60: save the lab's own request as a draft, or send it (to the cashier, or to the account). */
export async function saveLabRequestAction(input: LabRequestInput): Promise<Result<SentRequest>> {
  // Step 61: a doctor or the lab, through the same form. A doctor's request is marked as theirs.
  const session = await requireCan("lab.order");
  const actor = { id: session.user.id, name: session.user.name, role: session.role as ActorRole };
  if (input.draftId) {
    const d = await labDraft(String(input.draftId));
    if (d && !mayFinishDraft(session.role, session.user.id, d)) return { success: false, error: "That draft belongs to someone else" };
  }
  const w = input.walkIn;
  const res = await saveLabRequest(actor, {
    draftId: input.draftId ? String(input.draftId) : null,
    patientId: input.patientId ? String(input.patientId) : null,
    walkIn: w ? { surname: String(w.surname ?? ""), firstNames: String(w.firstNames ?? ""), age: String(w.age ?? ""), sex: String(w.sex ?? "") } : null,
    indication: String(input.indication ?? ""),
    collectionTime: String(input.collectionTime ?? ""),
    testIds: Array.isArray(input.testIds) ? input.testIds.map(String) : [],
    send: input.send === true,
    by: session.role === "doctor" ? "doctor" : "laboratory",
  });
  revalidatePath("/lab-requests");
  revalidatePath("/lab");
  revalidatePath("/dashboard");
  return res.ok ? { success: true, value: res.value } : { success: false, error: res.error };
}

/** Step 60: whether a request for this patient goes to the cashier or to their account. */
export async function labPatientCoverAction(patientId: string): Promise<{ route: "cashier" | "account"; label: string } | null> {
  await requireCan("lab.order");
  return labPatientCover(String(patientId));
}

// ---------------------------------------------------------------------------
// Step 60: Tests & prices. The lab reads it; only a super admin changes it.
// ---------------------------------------------------------------------------

async function catalogueEditor() {
  const session = await requireCan("lab.catalogue.edit");
  return { id: session.user.id, name: session.user.name, role: session.role as ActorRole };
}

function done(res: { ok: true } | { ok: false; error: string }): Result {
  revalidatePath("/lab-tests");
  revalidatePath("/dashboard");
  return res.ok ? { success: true, value: undefined } : { success: false, error: res.error };
}

export async function updateLabTestAction(input: { id: string; name?: string; priceKobo?: number; reason?: string }): Promise<Result> {
  const actor = await catalogueEditor();
  return done(
    await updateLabTest(actor, {
      id: String(input.id),
      name: input.name === undefined ? undefined : String(input.name),
      priceKobo: input.priceKobo === undefined ? undefined : Number(input.priceKobo),
      reason: String(input.reason ?? ""),
    }),
  );
}

export async function confirmLabTestPriceAction(id: string): Promise<Result> {
  const actor = await catalogueEditor();
  return done(await confirmLabTestPrice(actor, String(id)));
}

export async function addLabTestAction(input: { name: string; category: string; priceKobo: number; subTests?: string | null }): Promise<Result> {
  const actor = await catalogueEditor();
  return done(await addLabTest(actor, { name: String(input.name ?? ""), category: String(input.category ?? ""), priceKobo: Number(input.priceKobo), subTests: input.subTests ? String(input.subTests) : null }));
}

export async function setLabTestActiveAction(id: string, active: boolean): Promise<Result> {
  const actor = await catalogueEditor();
  return done(await setLabTestActive(actor, String(id), active === true));
}

/** Every price a test has had. The lab may read it too. */
export async function labTestPriceHistoryAction(id: string): Promise<LabPriceChange[]> {
  await requireCan("lab.catalogue");
  return priceHistoryOf(String(id));
}
