import type { Metadata } from "next";
import Link from "next/link";
import { requireCan } from "@/lib/authz";
import { getMyAccount } from "@/lib/my-account";
import { MyAccountSections } from "@/components/settings/my-account-sections";
import {
  getActivitySignals,
  getActivityFilterMeta,
  getActivityEvents,
} from "@/lib/actions/activity-actions";
import { ActivityLogView } from "@/components/admin/activity-log-view";
import { CashMetricsView } from "@/components/admin/cash-metrics-view";
import { BillingMetricsView } from "@/components/admin/billing-metrics-view";
import { UsersRolesView } from "@/components/admin/users-roles-view";
import { ErrorsView } from "@/components/admin/errors-view";
import { DuplicatesView } from "@/components/admin/duplicates-view";
import { OfflineView } from "@/components/admin/offline-view";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";
import { HEADER_TAB, HEADER_TAB_OFF, HEADER_TAB_ON } from "@/components/layout/header-tab";

export const metadata: Metadata = { title: "Settings | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const TABS = [
  { id: "users", label: "Users & roles" },
  { id: "account", label: "My account" },
  { id: "activity", label: "Activity log" },
  { id: "metrics", label: "Metrics" },
  { id: "errors", label: "Errors" },
  { id: "duplicates", label: "Duplicates" },
  { id: "offline", label: "Offline" },
] as const;

type TabId = (typeof TABS)[number]["id"];

async function ActivityTab({ nav, actor }: { nav: React.ReactNode; actor?: string }) {
  // Load initial signals, filter meta, and first 50 events in parallel
  const [signals, filterMeta, eventsRes] = await Promise.all([
    getActivitySignals(),
    getActivityFilterMeta(),
    getActivityEvents(actor ? { actorId: actor } : {}, null, 50),
  ]);

  return (
    <ActivityLogView
      initialSignals={signals}
      initialCounts={filterMeta.categoryCounts}
      initialActors={filterMeta.actors}
      initialEvents={eventsRes.items}
      initialHasMore={eventsRes.hasMore}
      initialNextCursor={eventsRes.nextCursor}
      initialActor={actor}
      nav={nav}
    />
  );
}

/**
 * Step 57: every role has Settings. Everyone sees their own account (profile,
 * password, devices, notifications, text size); a super admin keeps its extra
 * tabs beside it. Same page, more sections.
 */
export default async function SettingsPage(props: { searchParams: Promise<{ tab?: string; actor?: string }> }) {
  const session = await requireCan("settings.own");
  if (session.role !== "super_admin") {
    const account = await getMyAccount(session.user.id, session.role, session.session.id);
    return (
      <div className="space-y-4">
        <PageHeader title="Settings" />
        <MyAccountSections account={account} />
      </div>
    );
  }
  const { tab: requested, actor } = await props.searchParams;
  const tab: TabId = TABS.some((t) => t.id === requested) ? (requested as TabId) : "users";

  // Step 47: the tabs sit in the app bar, beside the title. Step 48 added Errors, Step 49 Duplicates, Step 54 Offline.
  const nav = TABS.map((t) => (
    <Link key={t.id} href={`/settings?tab=${t.id}`} aria-current={tab === t.id ? "page" : undefined} className={cn(HEADER_TAB, tab === t.id ? HEADER_TAB_ON : HEADER_TAB_OFF)}>
      {t.label}
    </Link>
  ));

  return (
    <div className="space-y-4">
      {tab === "account" ? (
        <>
          <PageHeader title="Settings" nav={nav} />
          <MyAccountSections account={await getMyAccount(session.user.id, session.role, session.session.id)} />
        </>
      ) : tab === "users" ? <UsersRolesView nav={nav} /> : tab === "activity" ? <ActivityTab nav={nav} actor={actor && actor.length <= 64 ? actor : undefined} /> : tab === "errors" ? <ErrorsView nav={nav} /> : tab === "duplicates" ? <DuplicatesView nav={nav} /> : tab === "offline" ? <OfflineView nav={nav} /> : (
        <div className="space-y-8">
          <PageHeader title="Settings" nav={nav} />
          <CashMetricsView />
          <BillingMetricsView />
        </div>
      )}
    </div>
  );
}
