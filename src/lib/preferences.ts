import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import type { Role } from "@/lib/permissions";
import { kindsFor, soundByDefault, type NotificationKind, type TextSize } from "@/lib/notification-kinds";

/** Step 57: a person's settings with the defaults for their role filled in. */
export type Preferences = { mutedKinds: NotificationKind[]; sound: boolean; soundChosen: boolean; wards: string[]; textSize: TextSize };

export async function getPreferences(userId: string, role: Role): Promise<Preferences> {
  let row: typeof userPreferences.$inferSelect | undefined;
  try {
    [row] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  } catch (err) {
    // Before scripts/migrate-step57.ts: everyone has the defaults.
    if ((err as { cause?: { code?: string } }).cause?.code !== "42P01") throw err;
  }
  const allowed = kindsFor(role);
  return {
    mutedKinds: (row?.mutedKinds ?? []).filter((k): k is NotificationKind => allowed.includes(k as NotificationKind)),
    sound: row?.sound ?? soundByDefault(role),
    soundChosen: row?.sound !== null && row?.sound !== undefined,
    wards: row?.wards ?? [],
    textSize: row?.textSize ?? "normal",
  };
}
