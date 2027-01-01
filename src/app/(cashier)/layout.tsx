import { AlertTriangle } from "lucide-react";
import { requireCan } from "@/lib/authz";
import { UserMenu } from "@/components/layout/user-menu";
import { isCashierDbConfigured } from "@/db/cashier";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { PageHeaderProvider, PageHeaderSlot } from "@/components/layout/page-header";
import { SentryRole } from "@/components/layout/sentry-role";
import { OfflineProvider } from "@/components/offline/offline-provider";
import { ConnectionPill } from "@/components/offline/connection-pill";
import { NotificationsProvider } from "@/components/notifications/notifications-provider";
import { getPreferences } from "@/lib/preferences";
import { CashierDrawer, CashierDrawerProvider } from "@/components/cashier/cashier-drawer";

/**
 * In production the cashier area must run on the restricted cashier_app login
 * (src/db/cashier.ts refuses to fall back). Show what's missing instead of an
 * error page when it hasn't been set up yet.
 */
function SetupNotice({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  return (
    <div className="mx-auto max-w-xl rounded-xl border border-amber-500/50 bg-amber-500/10 p-5 text-sm">
      <p className="flex items-center gap-2 text-base font-bold text-amber-800 dark:text-amber-300">
        <AlertTriangle className="h-5 w-5" /> The cashier desk isn&apos;t set up yet
      </p>
      {isSuperAdmin ? (
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-foreground">
          <li>
            In the project folder, run <code className="rounded bg-muted px-1 font-mono text-xs">npx tsx scripts/setup-cashier-role.ts</code> and copy the
            connection string it prints (shown only once).
          </li>
          <li>
            Add it as <code className="rounded bg-muted px-1 font-mono text-xs">CASHIER_DATABASE_URL</code> in Vercel → Settings → Environment
            Variables (and in your local <code className="rounded bg-muted px-1 font-mono text-xs">.env</code>).
          </li>
          <li>Redeploy from Vercel → Deployments.</li>
        </ol>
      ) : (
        <p className="mt-2 text-foreground">Please ask a Super Admin to finish setting up the cashier desk.</p>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        This keeps cashier screens on a separate, restricted database login that can&apos;t read clinical records.
      </p>
    </div>
  );
}

/**
 * The cashier desk is a full-screen workspace, so it keeps its own header
 * rather than the AppShell; since Step 37 the cashier also has a dashboard,
 * and since Step 58b the rest of their navigation is behind ☰.
 */
export default async function CashierLayout({ children }: { children: React.ReactNode }) {
  const session = await requireCan("cashier.desk");
  const role = session.role;
  const notConfigured = !isCashierDbConfigured();
  const prefs = await getPreferences(session.user.id, role);

  // The page itself never scrolls: the shell is pinned to the viewport and
  // only <main> (or the desk's own lists inside it) scrolls.
  // Step 54: the desk opens and sells with no internet (receipt blocks); the pill says which it is.
  return (
    <OfflineProvider staffId={session.user.id} hrefs={["/cashier"]}>
    <MessagesPollProvider>
    <NotificationsProvider sound={prefs.sound} textSize={prefs.textSize}>
    <SentryRole role={role} />
    <PageHeaderProvider dark>
    <CashierDrawerProvider>
    <div className="flex h-dvh flex-col overflow-hidden bg-background">
      <header className="shrink-0 bg-brand-black text-white">
        {/* Step 58b: one 52px row, only what is used mid-sale: ☰ · Cashier desk · the shift (from the desk) · connection · account. */}
        <div className="flex h-[52px] items-center gap-3 px-3 sm:px-5">
          <CashierDrawer />
          <p className="shrink-0 whitespace-nowrap text-[15px] font-semibold">Cashier desk</p>
          {/* The cashier desk portals its shift figures in here. */}
          <div id="cashier-bar" className="flex min-w-0 flex-1 items-center" />
          {/* Step 47: other cashier-area pages (the super admin's shifts view) put their heading here. */}
          <PageHeaderSlot className="flex min-w-0 items-center gap-3 empty:hidden" />
          <div className="flex shrink-0 items-center gap-3">
            <ConnectionPill staffId={session.user.id} />
            <UserMenu
              userName={session.user.name ?? session.user.email}
              userEmail={session.user.email}
              showSignature={role !== "cashier"}
            />
          </div>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-brand-black via-brand-red to-brand-orange" aria-hidden />
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">{notConfigured ? <SetupNotice isSuperAdmin={role === "super_admin"} /> : children}</main>
    </div>
    </CashierDrawerProvider>
    </PageHeaderProvider>
    </NotificationsProvider>
    </MessagesPollProvider>
    </OfflineProvider>
  );
}
