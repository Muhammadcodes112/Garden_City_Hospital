import "server-only";
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { notificationChecks, notifications, user, userPreferences } from "@/db/schema";
import type { Client } from "@/lib/accounts";
import type { Role } from "@/lib/permissions";
import { mayReceive, type NotificationKind, type NotificationView } from "@/lib/notification-kinds";

/** Read notifications stay in the bell this long, then go (the daily cron). */
export const KEEP_READ_DAYS = 30;

export type Notice = {
  kind: NotificationKind;
  title: string;
  body?: string;
  link?: string | null;
  relatedType?: string;
  relatedId?: string;
  /** Set by a timed check, so the same thing is never told twice. */
  dedupeKey?: string;
  /** For a nurse: the ward this is about. A nurse who chose wards hears only of those. */
  ward?: string;
};

/**
 * Step 57: tells people something. `users`: these people; `roles`: everyone in
 * these roles; `except`: never this person (whoever did the thing). A super admin hears every staff kind too (spec: "anything
 * above"), except a message, which is only ever its recipient's.
 *
 * Who actually gets it: the kind must be one their role may receive (so a
 * patient never gets anything clinical), they haven't turned it off, and the
 * account is live. Never throws: telling people must not undo the work it is
 * about. Inside a transaction it runs in a savepoint for the same reason.
 */
export async function notify(client: Client, to: { users?: string[]; roles?: Role[]; except?: string | null }, n: Notice): Promise<number> {
  try {
    const roles = [...(to.roles ?? []), ...(n.kind === "message" ? [] : (["super_admin"] as Role[]))];
    const ids = [...new Set(to.users ?? [])];
    const people = await client
      .select({ id: user.id, role: user.role, muted: userPreferences.mutedKinds, wards: userPreferences.wards })
      .from(user)
      .leftJoin(userPreferences, eq(userPreferences.userId, user.id))
      .where(
        and(
          isNull(user.deletedAt),
          or(eq(user.banned, false), isNull(user.banned)),
          or(ids.length ? inArray(user.id, ids) : sql`false`, roles.length ? inArray(user.role, roles) : sql`false`),
        ),
      );
    const rows = people
      .filter((p) => p.id !== to.except)
      .filter((p) => mayReceive((p.role ?? "patient") as Role, n.kind))
      .filter((p) => !(p.muted ?? []).includes(n.kind))
      .filter((p) => !(n.ward && p.role === "nurse" && (p.wards ?? []).length && !(p.wards ?? []).includes(n.ward)))
      .map((p) => ({
        userId: p.id,
        kind: n.kind,
        title: n.title.slice(0, 200),
        body: (n.body ?? "").slice(0, 500),
        link: n.link ?? null,
        relatedType: n.relatedType ?? null,
        relatedId: n.relatedId ?? null,
        dedupeKey: n.dedupeKey ?? null,
      }));
    if (!rows.length) return 0;
    const inserted = await client.transaction((t) => t.insert(notifications).values(rows).onConflictDoNothing().returning({ id: notifications.id }));
    return inserted.length;
  } catch (err) {
    console.error("notify failed", n.kind, err);
    return 0;
  }
}

const view = (r: typeof notifications.$inferSelect): NotificationView => ({
  id: r.id,
  kind: r.kind as NotificationKind,
  title: r.title,
  body: r.body,
  link: r.link,
  createdAt: r.createdAt.toISOString(),
  readAt: r.readAt ? r.readAt.toISOString() : null,
});

/** The bell: newest first, unread plus what was read in the last 30 days. */
export async function listNotifications(userId: string, limit = 50): Promise<{ items: NotificationView[]; unread: number }> {
  const keep = sql`now() - make_interval(days => ${KEEP_READ_DAYS})`;
  const [rows, [count]] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), or(isNull(notifications.readAt), gt(notifications.readAt, keep))))
      .orderBy(desc(notifications.createdAt))
      .limit(limit),
    db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt))),
  ]);
  return { items: rows.map(view), unread: count?.n ?? 0 };
}

/** New since the poll's cursor, oldest first: what the toasts show. */
export async function notificationsSince(userId: string, since: Date): Promise<NotificationView[]> {
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), gt(notifications.createdAt, since)))
    .orderBy(notifications.createdAt)
    .limit(50);
  return rows.map(view);
}

export async function unreadCount(userId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return r?.n ?? 0;
}

/** One, or all of them (`id` null). Only ever the person's own. */
export async function markRead(userId: string, id: string | null): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), id ? eq(notifications.id, id) : undefined));
}

/** Step 61: opening something marks the person's own notices about it read (a doctor opening a request with results). */
export async function markReadFor(userId: string, relatedId: string, kind: NotificationKind): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), eq(notifications.relatedId, relatedId), eq(notifications.kind, kind), isNull(notifications.readAt)));
}

/** Daily: read notifications older than 30 days go. */
export async function pruneNotifications(): Promise<number> {
  const gone = await db
    .delete(notifications)
    .where(lt(notifications.readAt, sql`now() - make_interval(days => ${KEEP_READ_DAYS})`))
    .returning({ id: notifications.id });
  return gone.length;
}

/**
 * The timed kinds (medication due, observations overdue), worked out on the
 * poll: Vercel Hobby runs scheduled jobs only once a day. The one-row gate
 * lets one request a minute through, whichever server answers; the dedupe
 * keys make a second pass harmless anyway.
 */
export async function runTimedChecks(now = new Date()): Promise<void> {
  try {
    const gate = await db
      .update(notificationChecks)
      .set({ checkedAt: now })
      .where(and(eq(notificationChecks.id, 1), lt(notificationChecks.checkedAt, new Date(now.getTime() - 60_000))))
      .returning({ id: notificationChecks.id });
    if (!gate.length) return;
    const { wardDoses, wardList } = await import("@/lib/ward");
    const ward = await wardList(now);
    for (const w of ward.filter((x) => x.obsOverdue)) {
      await notify(db, { roles: ["nurse"] }, {
        kind: "observations_overdue",
        title: `Observations overdue: ${w.patientName}`,
        body: `${w.ward}${w.bed ? `, bed ${w.bed}` : ""} · ${w.lastObservedAt ? "no vitals for over 6 hours" : "no vitals since admission"}`,
        link: "/vitals",
        relatedType: "admission",
        relatedId: w.admissionId,
        // Once per gap: a new reading starts a new one.
        dedupeKey: `obs:${w.admissionId}:${w.lastObservedAt ?? w.admittedAt}`,
        ward: w.ward,
      });
    }
    const due = (await wardDoses(ward, now)).filter((d) => d.state === "due");
    const byRound = new Map<string, typeof due>();
    for (const d of due) byRound.set(`${d.patientId}:${d.slot}`, [...(byRound.get(`${d.patientId}:${d.slot}`) ?? []), d]);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(now);
    for (const doses of byRound.values()) {
      const d = doses[0]!;
      await notify(db, { roles: ["nurse"] }, {
        kind: "medication_due",
        title: `Medication due: ${d.patientName}`,
        body: `${d.slot[0]!.toUpperCase()}${d.slot.slice(1)} round · ${doses.map((x) => x.drug).join(", ")}`,
        link: "/medication",
        relatedType: "patient",
        relatedId: d.patientId,
        dedupeKey: `med:${d.patientId}:${day}:${d.slot}`,
        ward: d.ward,
      });
    }
  } catch (err) {
    console.error("timed notification checks failed", err);
  }
}
