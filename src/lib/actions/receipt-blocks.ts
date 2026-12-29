"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { accounts, hospitalNumberBlocks, offlineDispenses, receiptBlocks, receipts } from "@/db/schema";
import { requireRole } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import { formatReceiptNo } from "@/lib/validators/cashier";

type Result = { success: true } | { success: false; error: string };

/**
 * Step 54 E, Settings → Offline: withdraw a PC's receipt or hospital numbers
 * (a PC lost or replaced). Its unused numbers are never used online; work the
 * PC already did offline with one is still accepted when it arrives, flagged.
 */
export async function closeReceiptBlock(input: { blockId: string; reason: string; kind?: "receipt" | "hospital" }): Promise<Result> {
  const session = await requireRole("super_admin");
  const reason = input.reason.trim().slice(0, 300);
  if (reason.length < 3) return { success: false, error: "Say why the numbers are being withdrawn" };
  const hospital = input.kind === "hospital";
  const t = hospital ? hospitalNumberBlocks : receiptBlocks;
  const [b] = await db
    .update(t)
    .set({ closedAt: new Date(), closedBy: session.user.id, closeReason: reason })
    .where(and(eq(t.id, input.blockId), isNull(t.closedAt)))
    .returning({ first: t.firstNo, last: t.lastNo, deviceId: t.deviceId });
  if (!b) return { success: false, error: "That block is already closed" };
  await logEvent({
    category: hospital ? "records" : "billing",
    action: hospital ? "patient.number_block_closed" : "receipt.block_closed",
    summary: hospital
      ? `${session.user.name} closed hospital number block ${b.first}–${b.last}: ${reason}`
      : `${session.user.name} closed receipt block ${formatReceiptNo(b.first)}–${formatReceiptNo(b.last)}: ${reason}`,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "super_admin",
    targetType: hospital ? "hospital_number_block" : "receipt_block",
    targetId: input.blockId,
    metadata: { ...b, reason },
  });
  revalidatePath("/settings");
  return { success: true };
}

/** Step 54 phase 3: a receipt issued offline with differences, looked at. */
export async function markOfflineReceiptReviewed(receiptId: string): Promise<Result> {
  const session = await requireRole("super_admin");
  const [r] = await db
    .update(receipts)
    .set({ flagsReviewedAt: new Date(), flagsReviewedBy: session.user.id })
    .where(and(eq(receipts.id, receiptId), isNull(receipts.flagsReviewedAt)))
    .returning({ receiptNo: receipts.receiptNo });
  if (!r) return { success: false, error: "Already reviewed" };
  await logEvent({
    category: "billing",
    action: "receipt.offline_reviewed",
    summary: `${session.user.name} reviewed the differences on receipt ${formatReceiptNo(r.receiptNo)}, issued offline`,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "super_admin",
    targetType: "receipt",
    targetId: receiptId,
  });
  revalidatePath("/settings");
  return { success: true };
}

/** Step 54 phase 4: a patient registered offline with differences, looked at. */
export async function markOfflineRegistrationReviewed(accountId: string): Promise<Result> {
  const session = await requireRole("super_admin");
  const [a] = await db
    .update(accounts)
    .set({ flagsReviewedAt: new Date(), flagsReviewedBy: session.user.id })
    .where(and(eq(accounts.id, accountId), isNull(accounts.flagsReviewedAt)))
    .returning({ hospitalNo: accounts.hospitalNo });
  if (!a) return { success: false, error: "Already reviewed" };
  await logEvent({
    category: "records",
    action: "patient.offline_reviewed",
    summary: `${session.user.name} reviewed the differences on ${a.hospitalNo}, registered offline`,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "super_admin",
    targetType: "account",
    targetId: accountId,
  });
  revalidatePath("/settings");
  return { success: true };
}

/** Step 54 phase 5: the stock has been counted since a prescription was dispensed offline. */
export async function markOfflineDispenseReconciled(id: string): Promise<Result> {
  const session = await requireRole("super_admin");
  const [d] = await db
    .update(offlineDispenses)
    .set({ reconciledAt: new Date(), reconciledBy: session.user.id })
    .where(and(eq(offlineDispenses.id, id), isNull(offlineDispenses.reconciledAt)))
    .returning({ patientName: offlineDispenses.patientName, prescriptionId: offlineDispenses.prescriptionId });
  if (!d) return { success: false, error: "Already reconciled" };
  await logEvent({
    category: "billing",
    action: "stock.offline_dispense_reconciled",
    summary: `${session.user.name} reconciled the stock for a prescription dispensed offline to ${d.patientName}`,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "super_admin",
    targetType: d.prescriptionId ? "form_record" : "offline_dispense",
    targetId: d.prescriptionId ?? id,
  });
  revalidatePath("/settings");
  return { success: true };
}
