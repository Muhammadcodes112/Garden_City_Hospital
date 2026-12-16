import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { db } from "@/db";
import { requireSuperAdmin } from "@/lib/authz";
import { getFinanceComparison, logFinanceView } from "@/lib/finance";
import { resolvePeriod } from "@/lib/finance-period";
import { FinanceView } from "@/components/admin/finance-view";

export const metadata: Metadata = { title: "Money | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

// The page is set in IBM Plex Sans, figures with tabular numbers; Plex Mono only for the footer timestamp (Step 35).
const plex = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "600", "700"], variable: "--font-plex" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400"], variable: "--font-plex-mono" });

/** Step 34: money in and out. Super admin only (403 otherwise), and every view is logged with its period. */
export default async function FinancePage(props: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  const session = await requireSuperAdmin();
  const q = await props.searchParams;
  const period = resolvePeriod(q.period, q.from, q.to);
  const cmp = await getFinanceComparison(db, period);
  await logFinanceView({ id: session.user.id, name: session.user.name, role: "super_admin" }, period, "page");
  const generatedAt = new Date().toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " WAT";
  return (
    <div className={`${plex.variable} ${plexMono.variable}`}>
      <FinanceView {...cmp} generatedAt={generatedAt} />
    </div>
  );
}
