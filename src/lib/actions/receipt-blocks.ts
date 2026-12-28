"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { receiptBlocks, receipts } from "@/db/schema";
import { requireRole } from "@/lib/authz";
import { logEvent } from "@/lib/activity";
import { formatReceiptNo } from "@/lib/validators/cashier";

type Result = { success: true } | { success: false; error: string };

/**
 * Step 54 E, Settings → Offline: withdraw a PC's receipt numbers (a PC lost
 * or replaced). Its unused numbers are never issued online; a receipt the PC
 * already printed offline with one is still accepted when it arrives, flagged.
 */
export async function closeReceiptBlock(input: { blockId: string; reason: string }): Promise<Result> {
  const session = await requireRole("super_admin");
  const reason = input.reason.trim().slice(0, 300);
  if (reason.length < 3) return { success: false, error: "Say why the numbers are being withdrawn" };
  const [b] = await db
    .update(receiptBlocks)
    .set({ closedAt: new Date(), closedBy: session.user.id, closeReason: reason })
    .where(and(eq(receiptBlocks.id, input.blockId), isNull(receiptBlocks.closedAt)))
    .returning({ first: receiptBlocks.firstNo, last: receiptBlocks.lastNo, deviceId: receiptBlocks.deviceId });
  if (!b) return { success: false, error: "That block is already closed" };
  await logEvent({
    category: "billing",
    action: "receipt.block_closed",
    summary: `${session.user.name} closed receipt block ${formatReceiptNo(b.first)}–${formatReceiptNo(b.last)}: ${reason}`,
    actorId: session.user.id,
    actorLabel: session.user.name,
    actorRoleAtTime: "super_admin",
    targetType: "receipt_block",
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
