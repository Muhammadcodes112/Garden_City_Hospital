import type { Metadata } from "next";
import Link from "next/link";
import { requireCan } from "@/lib/authz";
import { labQueue } from "@/lib/lab/work";
import { LAB_TAB_LABELS, LAB_TABS, ageSex, type LabTab } from "@/lib/lab/labels";
import { PageHeader } from "@/components/layout/page-header";
import { HEADER_TAB, HEADER_TAB_OFF, HEADER_TAB_ON } from "@/components/layout/header-tab";
import { ClaimButton, PaymentChip } from "@/components/lab/lab-bits";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Lab requests | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:text-muted-foreground";
const TD = "px-3 py-2 align-middle";
const EMPTY: Record<LabTab, string> = {
  drafts: "No draft requests.",
  awaiting_payment: "No request is waiting for payment.",
  waiting: "No lab request is waiting.",
  in_progress: "Nothing is being run just now.",
  completed: "No results entered in the last 7 days.",
};
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Step 59: the laboratory's working page. Waiting (oldest first), In
 * progress (claimed), Completed (results in the last 7 days). Each row shows
 * whether it is paid, as a chip; nothing here stops an unpaid test being run.
 * Step 60: the lab's own requests add Drafts and Awaiting payment (a cash
 * patient not yet at the cashier: claimable all the same), and New request.
 */
export default async function LabRequestsPage(props: { searchParams: Promise<{ tab?: string }> }) {
  await requireCan("lab.work");
  const { tab: requested } = await props.searchParams;
  const tab: LabTab = (LAB_TABS as readonly string[]).includes(requested ?? "") ? (requested as LabTab) : "waiting";
  const rows = await labQueue(tab);

  const nav = LAB_TABS.map((t) => (
    <Link key={t} href={`/lab-requests?tab=${t}`} aria-current={tab === t ? "page" : undefined} className={cn(HEADER_TAB, tab === t ? HEADER_TAB_ON : HEADER_TAB_OFF)}>
      {LAB_TAB_LABELS[t]}
    </Link>
  ));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Lab requests"
        count={rows.length}
        nav={nav}
        actions={
          <Button asChild size="sm" className="h-8">
            <Link href="/lab-requests/new">New request</Link>
          </Button>
        }
      />
      <section className="overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-[13px] text-[#767E7A]">
            {EMPTY[tab]}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="border-b border-[#EEF0EF] dark:border-border">
                <tr>
                  <th className={cn(TH, "col-fit")}>{tab === "completed" ? "Results" : tab === "in_progress" ? "Claimed" : tab === "drafts" ? "Saved" : "Raised"}</th>
                  <th className={cn(TH, "w-[240px] max-w-[240px]")}>Patient</th>
                  <th className={cn(TH, "col-fit")}>Age/sex</th>
                  <th className={cn(TH, "col-name")}>Tests requested</th>
                  <th className={cn(TH, "col-fit")}>Requested by</th>
                  {tab === "in_progress" || tab === "completed" ? <th className={cn(TH, "col-fit")}>{tab === "completed" ? "Lab" : "By"}</th> : null}
                  <th className={cn(TH, "col-status")}>Payment</th>
                  <th className={cn(TH, "col-fit")} aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const at = tab === "completed" ? r.resultsAt : tab === "in_progress" ? r.claimedAt : r.raisedAt;
                  const late = r.late;
                  const open = tab === "drafts" ? `/lab-requests/new?draft=${r.id}` : `/lab?recordId=${r.id}`;
                  return (
                    <tr key={r.id} className={cn("h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border", late && "bg-[#8A5A00]/[.05]")}>
                      <td className={cn(TD, "col-fit whitespace-nowrap font-mono text-[12px]", late ? "text-[#8A5A00]" : "text-[#4A524E] dark:text-muted-foreground")}>
                        {at ? when.format(new Date(at)) : "—"}
                      </td>
                      <td className={cn(TD, "w-[240px] max-w-[240px]")}>
                        <Link href={open} className="block truncate font-medium text-[#141917] hover:underline dark:text-foreground">
                          {r.patient.name}
                        </Link>
                        <span className="block truncate font-mono text-[11px] text-[#767E7A]">{r.patient.hospitalNumber}</span>
                      </td>
                      <td className={cn(TD, "col-fit whitespace-nowrap")}>{ageSex(r.patient)}</td>
                      <td className={cn(TD, "col-name")}>
                        <span className="block truncate" title={r.tests.join(", ")}>
                          {r.tests.join(", ")}
                        </span>
                        {r.indication ? (
                          <span className="block truncate text-[12px] text-[#767E7A]" title={r.indication}>
                            {r.indication}
                          </span>
                        ) : null}
                      </td>
                      <td className={cn(TD, "col-fit whitespace-nowrap", r.raisedByLab && "text-[#8A5A00]")}>{r.requestedBy}</td>
                      {tab === "in_progress" || tab === "completed" ? (
                        <td className={cn(TD, "col-fit whitespace-nowrap text-[#4A524E] dark:text-muted-foreground")}>{r.claimedBy ?? "—"}</td>
                      ) : null}
                      <td className={cn(TD, "col-status")}>
                        <PaymentChip chip={r.payment} />
                      </td>
                      <td className={cn(TD, "col-fit text-right")}>
                        {tab === "waiting" || tab === "awaiting_payment" ? (
                          <ClaimButton recordId={r.id} />
                        ) : (
                          <Link href={open} className="text-[12px] font-medium text-[#086639] hover:underline">
                            {tab === "completed" ? "View" : tab === "drafts" ? "Continue" : "Enter results"}
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
