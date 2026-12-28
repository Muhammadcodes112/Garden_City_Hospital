import { PageHeader } from "@/components/layout/page-header";
import { outageMonths } from "@/lib/outages";

/**
 * Step 54: Settings → Offline. How often the internet went, per month, from
 * every PC's own record. After a month this says whether a server at the
 * hospital is justified. (Phase 5 adds the stuck-sync list here.)
 */

const monthName = (m: string) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function minutes(n: number) {
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  return `${h} h ${n % 60} min`;
}

export async function OfflineView({ nav }: { nav: React.ReactNode }) {
  const months = await outageMonths();

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" nav={nav} />
      <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
        <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
          <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Internet outages</h2>
          <p className="truncate text-[13px] text-[#4A524E] dark:text-muted-foreground">As each PC saw it. A PC that was switched off saw nothing.</p>
        </div>
        {months === null ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">The outage log isn&apos;t set up on this database yet (scripts/migrate-step54.ts).</p>
        ) : months.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">No outages recorded.</p>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
              <tr>
                <th className="col-name px-4 py-2.5">Month</th>
                <th className="col-fit px-3 py-2.5 text-right">Outages</th>
                <th className="col-fit px-3 py-2.5 text-right">PCs</th>
                <th className="col-fit px-3 py-2.5 text-right">Total</th>
                <th className="col-fit px-3 py-2.5 text-right">Longest</th>
                <th className="col-fit px-4 py-2.5">Longest began</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-name px-4 font-medium text-[#141917] dark:text-foreground">{monthName(m.month)}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{m.outages}</td>
                  <td className="col-fit px-3 text-right tabular-nums text-[#4A524E] dark:text-muted-foreground">{m.devices}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{minutes(m.totalMinutes)}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{minutes(m.longestMinutes)}</td>
                  <td className="col-fit px-4 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{when.format(m.longestAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
