import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Step 54 H: the internet outages the PCs reported (device_outages), by month
 * in Lagos time, so a month's data says whether a local server is worth it.
 */
export type OutageMonth = { month: string; outages: number; devices: number; totalMinutes: number; longestMinutes: number; longestAt: Date };

/** The last 12 months with an outage, newest first; null if scripts/migrate-step54.ts hasn't run here. */
export async function outageMonths(): Promise<OutageMonth[] | null> {
  try {
    const rows = await db.execute<{ month: string; outages: number; devices: number; total_s: number; longest_s: number; longest_at: string }>(sql`
      select to_char(started_at at time zone 'Africa/Lagos', 'YYYY-MM') as month,
             count(*)::int as outages,
             count(distinct device_id)::int as devices,
             coalesce(sum(extract(epoch from ended_at - started_at)), 0)::float as total_s,
             coalesce(max(extract(epoch from ended_at - started_at)), 0)::float as longest_s,
             (array_agg(started_at order by ended_at - started_at desc))[1] as longest_at
      from device_outages
      where started_at > now() - interval '12 months'
      group by 1
      order by 1 desc`);
    return rows.map((r) => ({
      month: r.month,
      outages: r.outages,
      devices: r.devices,
      totalMinutes: Math.round(r.total_s / 60),
      longestMinutes: Math.round(r.longest_s / 60),
      longestAt: new Date(r.longest_at),
    }));
  } catch (err) {
    if ((err as { cause?: { code?: string } }).cause?.code === "42P01") return null; // table not created yet
    throw err;
  }
}

/**
 * Step 54 D: work a PC gave up sending (5 tries, or refused), still open: the
 * work itself is on that PC, this is who, which PC, and why. null before the
 * phase 2 migration.
 */
export type StuckSync = { key: string; who: string; deviceId: string; kind: string; recordId: string | null; reason: string; attempts: number; createdAt: Date; reportedAt: Date };

export async function stuckSyncs(): Promise<StuckSync[] | null> {
  try {
    const rows = await db.execute<{ key: string; who: string; device_id: string; kind: string; record_id: string | null; reason: string; attempts: number; created_at: string; reported_at: string }>(sql`
      select f.key, coalesce(u.name, u.email) as who, f.device_id, f.kind, f.record_id, f.reason, f.attempts, f.created_at, f.reported_at
      from sync_failures f join "user" u on u.id = f.user_id
      where f.resolved_at is null
      order by f.reported_at desc
      limit 200`);
    return rows.map((r) => ({
      key: r.key,
      who: r.who,
      deviceId: r.device_id,
      kind: r.kind,
      recordId: r.record_id,
      reason: r.reason,
      attempts: r.attempts,
      createdAt: new Date(r.created_at),
      reportedAt: new Date(r.reported_at),
    }));
  } catch (err) {
    if ((err as { cause?: { code?: string } }).cause?.code === "42P01") return null;
    throw err;
  }
}
