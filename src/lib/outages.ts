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

/**
 * Step 54 E: receipt number blocks, newest first: who holds each, on which PC,
 * and where it has got to. "Used" counts only receipts that have arrived;
 * a PC offline may have printed more. null before the phase 3 migration.
 */
export type BlockRow = {
  id: string;
  who: string;
  deviceId: string;
  first: number;
  last: number;
  used: number;
  returned: number;
  /** Numbers after the last one seen, still on the PC (0 once closed). */
  left: number;
  reservedAt: Date;
  closedAt: Date | null;
  closeReason: string | null;
};

export async function receiptBlockRows(): Promise<BlockRow[] | null> {
  try {
    const rows = await db.execute<{
      id: string; who: string; device_id: string; first_no: string; last_no: string; used: number; returned: number; top: string | null;
      reserved_at: string; closed_at: string | null; close_reason: string | null;
    }>(sql`
      select b.id, coalesce(u.name, u.email) as who, b.device_id, b.first_no, b.last_no,
        (select count(*)::int from receipts r where r.block_id = b.id) as used,
        (select count(*)::int from receipt_number_returns x where x.block_id = b.id) as returned,
        greatest((select max(r.receipt_no) from receipts r where r.block_id = b.id), (select max(x.receipt_no) from receipt_number_returns x where x.block_id = b.id)) as top,
        b.reserved_at, b.closed_at, b.close_reason
      from receipt_blocks b join "user" u on u.id = b.cashier_id
      order by b.closed_at is not null, b.reserved_at desc
      limit 100`);
    return rows.map((r) => {
      const first = Number(r.first_no);
      const last = Number(r.last_no);
      const next = r.top === null ? first : Number(r.top) + 1;
      return {
        id: r.id,
        who: r.who,
        deviceId: r.device_id,
        first,
        last,
        used: r.used,
        returned: r.returned,
        left: r.closed_at ? 0 : Math.max(0, last - next + 1),
        reservedAt: new Date(r.reserved_at),
        closedAt: r.closed_at ? new Date(r.closed_at) : null,
        closeReason: r.close_reason,
      };
    });
  } catch (err) {
    if ((err as { cause?: { code?: string } }).cause?.code === "42P01") return null;
    throw err;
  }
}

/** Step 54 phase 3: receipts issued offline that arrived with differences, not yet reviewed. */
export type FlaggedReceipt = { id: string; receiptNo: number; who: string; payer: string; totalKobo: number; issuedAt: Date; flags: string[] };

export async function flaggedOfflineReceipts(): Promise<FlaggedReceipt[] | null> {
  try {
    const rows = await db.execute<{ id: string; receipt_no: string; who: string; payer_name: string; total_kobo: number; client_issued_at: string; offline_flags: string[] }>(sql`
      select r.id, r.receipt_no, coalesce(u.name, u.email) as who, r.payer_name, r.total_kobo, r.client_issued_at, r.offline_flags
      from receipts r join "user" u on u.id = r.issued_by
      where r.offline_flags is not null and r.flags_reviewed_at is null
      order by r.issued_at desc
      limit 200`);
    return rows.map((r) => ({
      id: r.id,
      receiptNo: Number(r.receipt_no),
      who: r.who,
      payer: r.payer_name,
      totalKobo: Number(r.total_kobo),
      issuedAt: new Date(r.client_issued_at),
      flags: r.offline_flags,
    }));
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    if (code === "42P01" || code === "42703") return null;
    throw err;
  }
}
