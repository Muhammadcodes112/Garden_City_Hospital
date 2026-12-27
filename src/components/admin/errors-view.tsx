import { PageHeader } from "@/components/layout/page-header";
import { databaseAnswers, errorsInLastDay, recentErrors } from "@/lib/error-report";

/**
 * Step 48: Settings → Errors. The last 50 errors, so management can see at a
 * glance whether the system is healthy without a Sentry account. Only the shape
 * of each error is stored (src/lib/sentry-scrub.ts), never patient data.
 */

const KIND_LABEL: Record<string, string> = {
  server: "Server error",
  payment: "Payment",
  transaction: "Database",
  test: "Test",
};

const KIND_CHIP: Record<string, string> = {
  server: "bg-[#FDECEC] text-[#B12121]",
  payment: "bg-[#FDECEC] text-[#B12121]",
  transaction: "bg-[#FFF4E5] text-[#8A5A00]",
  test: "bg-[#EEF0EF] text-[#4A524E]",
};

const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export async function ErrorsView({ nav }: { nav: React.ReactNode }) {
  const errors = await recentErrors(50).catch(() => undefined);
  // The list's own query answering is proof enough; only ask again when it failed.
  const dbUp = errors !== undefined || (await databaseAnswers());
  const today = errorsInLastDay(errors ?? []);
  const healthy = dbUp && today === 0;

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" nav={nav} />

      <section className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded-xl border border-[#E3E6E4] bg-card px-4 py-3 dark:border-border">
        <p className="flex items-center gap-2 text-[14px] font-semibold text-[#141917] dark:text-foreground">
          <span className={`h-2.5 w-2.5 rounded-full ${healthy ? "bg-[#086639]" : dbUp ? "bg-[#C2600C]" : "bg-[#B12121]"}`} aria-hidden />
          {!dbUp ? "Database not answering" : today === 0 ? "No errors in the last 24 hours" : `${today} error${today === 1 ? "" : "s"} in the last 24 hours`}
        </p>
        <p className="text-[13px] text-[#4A524E] dark:text-muted-foreground">Database: {dbUp ? "answering" : "down"}</p>
        <p className="text-[13px] text-[#767E7A] dark:text-muted-foreground">Details and stack traces are in Sentry.</p>
      </section>

      <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
        {errors === null ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">The error log isn&apos;t set up on this database yet (scripts/migrate-step48.ts). Errors still go to Sentry and email.</p>
        ) : errors === undefined ? (
          <p className="px-4 py-6 text-[13px] text-[#B12121]">The error log can&apos;t be read right now.</p>
        ) : errors.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">No errors recorded.</p>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
              <tr>
                <th className="col-fit px-4 py-2.5">Time</th>
                <th className="col-fit px-3 py-2.5">Kind</th>
                <th className="col-fit px-3 py-2.5">Route</th>
                <th className="col-fit px-3 py-2.5">Role</th>
                <th className="col-name px-3 py-2.5">Message</th>
              </tr>
            </thead>
            <tbody>
              {errors.map((e) => (
                <tr key={e.id} className="h-[45px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-fit px-4 tabular-nums text-[#4A524E] dark:text-muted-foreground">{when.format(e.occurredAt)}</td>
                  <td className="col-fit px-3">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${KIND_CHIP[e.kind] ?? KIND_CHIP.test}`}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                  </td>
                  <td className="col-fit max-w-[260px] truncate px-3 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground" title={e.route ?? ""}>{e.route ?? "—"}</td>
                  <td className="col-fit px-3 text-[#4A524E] dark:text-muted-foreground">{e.role ?? "—"}</td>
                  <td className="col-name truncate px-3 text-[#141917] dark:text-foreground" title={e.message}>{e.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
