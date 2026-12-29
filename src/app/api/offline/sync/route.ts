import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { syncFailures } from "@/db/schema";
import { allows, requireRole, STAFF_ROLES } from "@/lib/authz";
import type { ActorRole } from "@/lib/activity";
import { runOnce } from "@/lib/offline/idempotency";
import { applyFormSave, type FormSyncInput } from "@/lib/forms/form-sync";
import { applyOfflineDispense } from "@/lib/offline/dispense-sync";
import { parseOfflineDispense } from "@/lib/offline/dispense-input";
import { FORM_TYPES } from "@/lib/validators/form-data";

export const dynamic = "force-dynamic";

/**
 * Step 54: where a PC's queue sends its work (src/lib/offline/sync.ts), one
 * item at a time, oldest first. Every item carries `key`, made on the PC: the
 * idempotency key. A retry with the same key gets the first answer back and
 * writes nothing (src/lib/offline/idempotency.ts).
 *
 * Answers: 200 done · 409 conflict (both versions in the body; nothing written)
 * · 422 refused for good, with the reason · 401/403 the person or role can't.
 */
export async function POST(req: Request) {
  const session = await requireRole(...STAFF_ROLES);
  const body = (await req.json().catch(() => null)) as ({ key?: unknown; kind?: unknown } & Partial<FormSyncInput>) | null;
  const key = typeof body?.key === "string" && body.key.length >= 36 && body.key.length <= 80 ? body.key : null;
  if (!key || !body) return NextResponse.json({ error: "Expected a key" }, { status: 400 });

  if (body.kind === "form") {
    if (!allows(session.role, "clinical.write")) return NextResponse.json({ error: "Your role can't write clinical forms" }, { status: 403 });
    if (!FORM_TYPES.includes(body.type as never)) return NextResponse.json({ error: "Unknown form type" }, { status: 400 });
    const input: FormSyncInput = {
      type: body.type!,
      recordId: String(body.recordId ?? ""),
      patient: body.patient!,
      data: body.data,
      baseVersion: typeof body.baseVersion === "number" ? body.baseVersion : null,
      complete: body.complete === true,
      resolution: body.resolution === "mine" || body.resolution === "theirs" || body.resolution === "merge" ? body.resolution : undefined,
    };
    const actor = { id: session.user.id, name: session.user.name, role: session.role as ActorRole };
    const result = await runOnce(key, session.user.id, "form", (tx) => applyFormSave(tx, actor, input));
    if (result.status === 200) await resolveFailures(session.user.id, input.recordId);
    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { "Idempotent-Replayed": "true" } : undefined });
  }

  // Step 54 phase 5: a prescription handed over with no internet.
  if (body.kind === "dispense") {
    if (!allows(session.role, "pharmacy.dispense")) return NextResponse.json({ error: "Your role can't dispense" }, { status: 403 });
    const input = parseOfflineDispense(body as Record<string, unknown>);
    if (!input) return NextResponse.json({ error: "This dispense is incomplete: it can't be recorded" }, { status: 400 });
    const actor = { id: session.user.id, name: session.user.name, role: session.role as ActorRole };
    const result = await runOnce(key, session.user.id, "dispense", (tx) => applyOfflineDispense(tx, actor, input));
    if (result.status === 200) await resolveFailures(session.user.id, input.prescriptionId);
    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { "Idempotent-Replayed": "true" } : undefined });
  }

  return NextResponse.json({ error: "Unknown kind of work" }, { status: 400 });
}

/** The record went through: any earlier report of it being stuck is settled. */
async function resolveFailures(userId: string, recordId: string) {
  await db
    .update(syncFailures)
    .set({ resolvedAt: new Date() })
    .where(and(eq(syncFailures.userId, userId), eq(syncFailures.recordId, recordId), isNull(syncFailures.resolvedAt)));
}
