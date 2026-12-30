import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/schema";
import { getStockOverview, stockAlerts } from "@/lib/stock";
import { emailProvider } from "@/lib/notifications/email";
import { formatKobo } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { cronRoute } from "@/lib/authz";
import { notify } from "@/lib/notifications/in-app";

export const dynamic = "force-dynamic";

/**
 * Vercel Cron, 06:00 WAT (05:00 UTC): the pharmacy's daily digest (Step 33) to
 * the pharmacists and super admins. Reorder, expiry (30/60/90 days, with the
 * value at risk) and negative balances. Nothing to report sends nothing.
 * Step 57: also tells the pharmacy in the app of each batch expiring within 30 days.
 */
export async function GET(req: NextRequest) {
  cronRoute(req);

  const rows = await getStockOverview(db, { withCost: true });
  const a = stockAlerts(rows);

  // Step 57: each batch expiring within 30 days, told once, in the app.
  const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  for (const r of rows) {
    for (const b of r.batches.filter((x) => x.remaining > 0 && x.expiryDate >= today && x.expiryDate <= in30)) {
      await notify(db, { roles: ["pharmacist"] }, {
        kind: "batch_expiring",
        title: `Expires soon: ${[r.name, r.strength].filter(Boolean).join(" ")}`,
        body: `Batch ${b.batchNo} · ${b.remaining} left · expires ${formatDate(b.expiryDate)}`,
        link: "/pharmacy",
        relatedType: "batch",
        relatedId: b.id,
        dedupeKey: `expiry:${b.id}`,
      });
    }
  }
  const expiring90 = a.expiring.find((e) => e.days === 90)!;
  if (a.low.length + a.negative.length + expiring90.batches + a.expired.length === 0) {
    return NextResponse.json({ sent: 0, reason: "nothing to report" });
  }

  const lines: string[] = [];
  if (a.negative.length) {
    lines.push(`NEEDS RECONCILIATION — negative stock (${a.negative.length}):`, ...a.negative.map((n) => `  ${n.name}: ${n.onHand}`), "");
  }
  if (a.expired.length) {
    lines.push(
      `Expired and still on the shelf (${a.expired.length} batch(es), ${formatKobo(a.expired.reduce((s, b) => s + (b.valueKobo ?? 0), 0))} at cost):`,
      ...a.expired.map((b) => `  ${b.name}, batch ${b.batchNo}, expired ${formatDate(b.expiryDate)}: ${b.remaining}`),
      "",
    );
  }
  if (expiring90.batches) {
    lines.push("Expiring soon (value at cost):", ...a.expiring.map((e) => `  within ${e.days} days: ${e.batches} batch(es), ${e.units} units, ${formatKobo(e.valueKobo ?? 0)}`), "");
  }
  if (a.low.length) {
    lines.push(`At or below reorder level (${a.low.length}):`, ...a.low.map((l) => `  ${l.name}: ${l.onHand} (reorder at ${l.reorderLevel})`), "");
  }
  const base = process.env.BETTER_AUTH_URL || "https://gardencityhospital.vercel.app";
  lines.push(`Open the pharmacy page: ${base}/pharmacy`);

  const recipients = await db
    .select({ email: user.email })
    .from(user)
    .where(and(inArray(user.role, ["pharmacist", "super_admin"]), isNull(user.deletedAt), eq(user.banned, false)));
  const subject = `Pharmacy: ${[
    a.negative.length ? `${a.negative.length} negative` : "",
    a.expired.length ? `${a.expired.length} expired` : "",
    expiring90.batches ? `${expiring90.batches} expiring` : "",
    a.low.length ? `${a.low.length} to reorder` : "",
  ]
    .filter(Boolean)
    .join(", ")}`;
  let sent = 0;
  for (const r of recipients) {
    const res = await emailProvider.sendEmail(r.email, subject, lines.join("\n"));
    if (res.success) sent++;
    else console.error("Pharmacy digest email failed:", res.error);
  }
  return NextResponse.json({ sent, recipients: recipients.length });
}
