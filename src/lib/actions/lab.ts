"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/authz";
import type { ActorRole } from "@/lib/activity";
import { claimLabRequest, enterLabResults, raiseWalkInLabRequest, type ResultsInput, type WalkInInput } from "@/lib/lab/work";

type Result<T = undefined> = { success: true; value: T } | { success: false; error: string };

/** Step 59: the lab's three actions. Every one is the lab's (or a super admin's) and nobody else's. */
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

export async function raiseWalkInLabRequestAction(input: WalkInInput): Promise<Result<{ id: string }>> {
  const actor = await labActor();
  const res = await raiseWalkInLabRequest(actor, {
    patientId: String(input.patientId ?? ""),
    testIds: Array.isArray(input.testIds) ? input.testIds.map(String) : [],
    indication: String(input.indication ?? ""),
  });
  revalidatePath("/lab-requests");
  return res.ok ? { success: true, value: res.value } : { success: false, error: res.error };
}
