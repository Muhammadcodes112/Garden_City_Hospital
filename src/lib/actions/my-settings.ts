"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { user, userPreferences } from "@/db/schema";
import { requireRole } from "@/lib/authz";
import { ROLES } from "@/lib/permissions";
import { logEvent, type ActorRole } from "@/lib/activity";
import { kindsFor, TEXT_SIZES, type NotificationKind, type TextSize } from "@/lib/notification-kinds";
import { isValidNigerianPhone, NIGERIAN_PHONE_MESSAGE } from "@/lib/validators/phone";
import { WARDS } from "@/lib/validators/patient";

type Result = { success: true } | { success: false; error: string };

/**
 * Step 57, Settings → Profile: one's own name and phone. The email is the
 * sign-in name and isn't changed here (no verification email can be sent yet).
 */
export async function updateMyProfile(input: { name: string; phone: string }): Promise<Result> {
  const session = await requireRole(...ROLES);
  const name = input.name.trim().replace(/\s+/g, " ");
  const phone = input.phone.replace(/\D/g, "");
  if (name.length < 2 || name.length > 100) return { success: false, error: "Enter your full name" };
  if (phone && !isValidNigerianPhone(phone)) return { success: false, error: NIGERIAN_PHONE_MESSAGE };
  await db.update(user).set({ name, phone: phone || null, updatedAt: new Date() }).where(eq(user.id, session.user.id));
  await logEvent({
    category: "auth",
    action: "user.profile_updated",
    summary: `${name} updated their own profile`,
    actorId: session.user.id,
    actorLabel: name,
    actorRoleAtTime: session.role as ActorRole,
    targetType: "user",
    targetId: session.user.id,
  });
  revalidatePath("/", "layout");
  return { success: true };
}

/** Step 57, Settings → Notifications and Appearance. Only kinds the role may receive are kept. */
export async function saveMyPreferences(input: { mutedKinds: string[]; sound: boolean; wards: string[]; textSize: string }): Promise<Result> {
  const session = await requireRole(...ROLES);
  const allowed = kindsFor(session.role);
  const mutedKinds = [...new Set(input.mutedKinds)].filter((k): k is NotificationKind => allowed.includes(k as NotificationKind));
  const wards = session.role === "nurse" ? [...new Set(input.wards)].filter((w) => (WARDS as readonly string[]).includes(w)) : [];
  if (!(input.textSize in TEXT_SIZES)) return { success: false, error: "Choose a text size" };
  const values = { mutedKinds, sound: Boolean(input.sound), wards, textSize: input.textSize as TextSize, updatedAt: new Date() };
  await db
    .insert(userPreferences)
    .values({ userId: session.user.id, ...values })
    .onConflictDoUpdate({ target: userPreferences.userId, set: values });
  revalidatePath("/", "layout");
  return { success: true };
}
