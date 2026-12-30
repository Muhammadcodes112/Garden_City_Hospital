import "server-only";
import { desc, eq, gt, and } from "drizzle-orm";
import { db } from "@/db";
import { session as sessions, user } from "@/db/schema";
import type { Role } from "@/lib/permissions";
import { getPreferences, type Preferences } from "@/lib/preferences";
import { kindsFor, NOTIFICATION_KINDS, type NotificationKind } from "@/lib/notification-kinds";
import { WARDS } from "@/lib/validators/patient";

/** Step 57: what Settings shows a person about themselves. Never anyone else's. */
export type MyAccount = {
  role: Role;
  profile: { name: string; email: string; phone: string };
  prefs: Preferences;
  kinds: { kind: NotificationKind; label: string }[];
  wards: string[];
  devices: { id: string; device: string; ip: string | null; signedInAt: string; lastActiveAt: string; current: boolean }[];
};

/** "Chrome on Windows", from the browser's user agent; enough to tell PCs apart. */
export function describeDevice(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone or iPad" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "an unknown system";
  return `${browser} on ${os}`;
}

export async function getMyAccount(userId: string, role: Role, currentSessionId: string): Promise<MyAccount> {
  const [[me], prefs, devices] = await Promise.all([
    db.select({ name: user.name, email: user.email, phone: user.phone }).from(user).where(eq(user.id, userId)),
    getPreferences(userId, role),
    db
      .select({ id: sessions.id, ua: sessions.userAgent, ip: sessions.ipAddress, createdAt: sessions.createdAt, updatedAt: sessions.updatedAt })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.updatedAt)),
  ]);
  return {
    role,
    profile: { name: me?.name ?? "", email: me?.email ?? "", phone: me?.phone ?? "" },
    prefs,
    kinds: kindsFor(role).map((k) => ({ kind: k, label: NOTIFICATION_KINDS[k].label })),
    wards: role === "nurse" ? [...WARDS] : [],
    devices: devices.map((d) => ({
      id: d.id,
      device: describeDevice(d.ua),
      ip: d.ip,
      signedInAt: d.createdAt.toISOString(),
      lastActiveAt: d.updatedAt.toISOString(),
      current: d.id === currentSessionId,
    })),
  };
}
