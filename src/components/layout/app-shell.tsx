"use client";

import { useCallback, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, LogOut } from "lucide-react";
import Image from "next/image";
import { NavLinks } from "./nav-links";
import { UserMenu } from "./user-menu";
import { GlobalSearch } from "@/components/search/global-search";
import { PageHeaderContext } from "./page-header";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { pageTitleForPath } from "@/lib/routes";
import { useRouter } from "next/navigation";
import { HOSPITAL_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { useMessagesPoll } from "@/hooks/use-messages-poll";
import { ROLE_LABELS } from "./nav-items";
import type { SidebarData } from "@/lib/sidebar";
import { SentryRole } from "@/components/layout/sentry-role";
import { OfflineProvider } from "@/components/offline/offline-provider";
import { ConnectionPill } from "@/components/offline/connection-pill";
import { forgetSavedPages } from "@/lib/offline/page-cache";
import { NotificationsProvider } from "@/components/notifications/notifications-provider";
import { NotificationBell } from "@/components/notifications/notification-bell";

export function AppShell({
  userName,
  userEmail,
  initialSignatureUrl = null,
  sidebar,
  children,
}: {
  userName: string;
  userEmail: string;
  initialSignatureUrl?: string | null;
  sidebar: SidebarData;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const pageTitle = pageTitleForPath(pathname);
  const router = useRouter();
  const { unreadTotal } = useMessagesPoll();
  // Step 46: a list page's own heading (title, count, search, actions) is portalled into the app bar.
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const [bars, setBars] = useState(0);
  const mount = useCallback(() => {
    setBars((n) => n + 1);
    return () => setBars((n) => n - 1);
  }, []);
  const bar = useMemo(() => ({ slot: barSlot, mount }), [barSlot, mount]);

  async function handleSignOut() {
    await forgetSavedPages(); // Step 54: the next person on this PC never opens this one's saved screens
    await authClient.signOut();
    router.push("/sign-in");
    router.refresh();
  }

  // Step 54: staff work offline; the patient portal stays online-only.
  const staff = sidebar.role !== "patient";
  const shell = (
    <div className="min-h-screen bg-background lg:flex">
      <SentryRole role={sidebar.role} />
      {/* Desktop sidebar, from lg up: a sticky column. The brand and the user block never scroll; the links scroll only if they must. */}
      <aside className="sticky top-0 z-30 hidden h-screen w-[234px] flex-none flex-col border-r border-border bg-brand-black lg:flex">
        <div className="flex-none px-4 pb-3 pt-4">
          <SidebarBrand />
        </div>
        <NavLinks sidebar={sidebar} className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2" />
        <UserBlock name={userName} role={ROLE_LABELS[sidebar.role]} onSignOut={handleSignOut} className="flex-none border-t border-white/10 px-3 py-2.5" />
      </aside>

      <div className="flex min-h-screen flex-1 flex-col min-w-0">
        <header className="sticky top-0 z-20 border-b border-border bg-card">
          <div
            className="h-1 w-full bg-gradient-to-r from-brand-black via-brand-red to-brand-orange"
            aria-hidden
          />
          {/* Step 46: a page's own heading fills the slot. Step 61: the bar is 48px. */}
          <div className="flex min-h-12 items-center justify-between gap-2 px-3 py-1.5 sm:px-4 lg:px-8">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3 flex-1">
              <Sheet open={open} onOpenChange={setOpen}>
                <SheetTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="relative shrink-0 lg:hidden"
                    aria-label="Open navigation menu"
                  >
                    <Menu className="h-5 w-5" />
                    {unreadTotal > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-red px-1 text-[9px] font-bold text-white">
                        {unreadTotal > 99 ? "99+" : unreadTotal}
                      </span>
                    )}
                  </Button>
                </SheetTrigger>
                <SheetContent className="flex flex-col">
                  <SheetTitle className="sr-only">Navigation</SheetTitle>
                  <div className="px-2 pt-2">
                    <SidebarBrand compact />
                  </div>
                  <NavLinks sidebar={sidebar} onNavigate={() => setOpen(false)} className="mt-6 min-h-0 flex-1 overflow-y-auto px-2" />
                  <UserBlock name={userName} role={ROLE_LABELS[sidebar.role]} onSignOut={handleSignOut} className="mt-auto flex-none border-t border-white/10 px-2 pb-2 pt-3" />
                </SheetContent>
              </Sheet>
              {bars === 0 ? <h1 className="truncate text-sm sm:text-base md:text-lg font-semibold text-foreground">{pageTitle}</h1> : null}
              <div ref={setBarSlot} className={cn("min-w-0 flex-1 items-center gap-3", bars > 0 ? "flex" : "hidden")} />
            </div>
            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              {/* Step 54 phase 1: no queue yet; phase 2 counts the unsynced work here. */}
              {staff ? <ConnectionPill staffId={sidebar.userId} /> : null}
              {bars > 0 ? <span className="hidden h-6 w-px bg-border lg:block" aria-hidden /> : null}
              <GlobalSearch compact={bars > 0} />
              <NotificationBell />
              <UserMenu userName={userName} userEmail={userEmail} initialSignatureUrl={initialSignatureUrl} />
            </div>
          </div>
        </header>

        {/* overflow-x-clip, not -hidden: hidden turns <main> into a scroll container, which breaks every position: sticky inside it. */}
        <main className="flex-1 p-3 sm:p-4 lg:p-8 min-w-0 overflow-x-clip">
          <PageHeaderContext.Provider value={bar}>{children}</PageHeaderContext.Provider>
        </main>
      </div>
    </div>
  );
  // Step 57: notifications for every account; staff are fed by the message poll.
  const told = (
    <NotificationsProvider sound={sidebar.prefs.sound} textSize={sidebar.prefs.textSize} pollSelf={!staff}>
      {shell}
    </NotificationsProvider>
  );
  return staff ? <OfflineProvider staffId={sidebar.userId} hrefs={sidebar.hrefs}>{told}</OfflineProvider> : told;
}

/** Who is signed in, and a sign-out icon: deliberately not shaped like another nav destination. */
function UserBlock({ name, role, onSignOut, className }: { name: string; role: string; onSignOut: () => void; className?: string }) {
  const initials =
    name
      .split(/[\s@.]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-[#086639] text-xs font-semibold text-white" aria-hidden>
        {initials}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium leading-tight text-white/90">{name}</p>
        <p className="truncate text-[11px] leading-tight text-[#6E7B74]">{role}</p>
      </div>
      <Button variant="ghost" size="icon" onClick={onSignOut} className="h-8 w-8 flex-none text-white/70 hover:bg-white/10 hover:text-white" aria-label="Sign out" title="Sign out">
        <LogOut className="h-4 w-4" strokeWidth={1.7} />
      </Button>
    </div>
  );
}

function SidebarBrand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <Image
        src="/brand/logo-mark-dark.svg"
        alt={HOSPITAL_NAME}
        width={compact ? 36 : 44}
        height={compact ? 36 : 44}
        className="shrink-0 rounded-sm bg-white/10 p-0.5"
      />
      {!compact && (
        <Image
          src="/brand/wordmark-dark.png"
          alt={HOSPITAL_NAME}
          width={160}
          height={36}
          className="h-auto w-32"
        />
      )}
    </div>
  );
}
