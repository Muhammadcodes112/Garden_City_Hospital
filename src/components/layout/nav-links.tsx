"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NAV_GROUPS, NAV_ITEMS, type NavGroup } from "./nav-items";
import { useMessagesPoll } from "@/hooks/use-messages-poll";
import type { SidebarData } from "@/lib/sidebar";
import { useConnection } from "@/components/offline/connection-pill";
import { ONLINE_ONLY_PAGES } from "@/lib/offline/page-cache";

/** Step 54 F: an online-only page, greyed out with the reason when there is no internet. */
const NEEDS_INTERNET = "Needs the internet: this page is never kept on this PC, so it can't show old figures.";

/** Step 36: grouped, dense, and only the links the server said this role may open. */
export function NavLinks({ sidebar, onNavigate, className }: { sidebar: SidebarData; onNavigate?: () => void; className?: string }) {
  const pathname = usePathname();
  const { unreadTotal } = useMessagesPoll();
  const offline = useConnection() === "offline";
  const counts: Record<string, number> = { "/messages": unreadTotal };
  for (const i of NAV_ITEMS) if (i.badge) counts[i.href] = sidebar.badges[i.badge] ?? 0;

  // Step 41: a super admin sees the groups; every other role one flat list, in its own order.
  const groups: readonly NavGroup[] =
    sidebar.role === "super_admin"
      ? NAV_GROUPS
      : [{ label: null, items: sidebar.hrefs.map((h) => NAV_ITEMS.find((i) => i.href === h)).filter((i) => i !== undefined) }];

  return (
    <nav className={cn("sidebar-nav flex flex-col", className)}>
      {groups.map((group, gi) => {
        const items = group.items.filter((i) => sidebar.hrefs.includes(i.href));
        // A group with nothing this role may open renders nothing, not an empty label.
        if (items.length === 0) return null;
        return (
          <div key={group.label ?? gi} className={cn(gi > 0 && "pt-3")}>
            {group.label ? (
              <p className="px-[10px] pb-1 text-[9.5px] font-semibold uppercase tracking-[.11em] text-[#6E7B74]">
                {group.label}
                {group.superAdminOnly ? <span className="text-[#086639]"> · super admin</span> : null}
              </p>
            ) : null}
            <ul className="flex flex-col gap-px">
              {items.map((item) => {
                const active =
                  pathname === item.href ||
                  pathname.startsWith(`${item.href}/`) ||
                  (item.href === "/doctors-workstation" &&
                    ["/lab", "/prescription", "/medical-report"].some((formPath) => pathname === formPath || pathname.startsWith(`${formPath}/`)));
                const Icon = item.icon;
                const count = counts[item.href] ?? 0;
                if (offline && ONLINE_ONLY_PAGES.includes(item.href))
                  return (
                    <li key={item.href}>
                      <span
                        aria-disabled="true"
                        title={NEEDS_INTERNET}
                        className="flex h-[34px] cursor-not-allowed items-center gap-2.5 rounded-[7px] px-[10px] text-[13.2px] text-white/35"
                      >
                        <Icon className="h-4 w-4 shrink-0 opacity-[.72]" strokeWidth={1.7} />
                        <span className="flex-1 truncate">{item.label}</span>
                        <span className="text-[10px]">needs internet</span>
                      </span>
                    </li>
                  );
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "group flex h-[34px] items-center gap-2.5 rounded-[7px] px-[10px] text-[13.2px] transition-colors",
                        active ? "bg-[#086639] font-semibold text-white" : "text-white/80 hover:bg-white/[.065] hover:text-white",
                      )}
                    >
                      <Icon className={cn("h-4 w-4 shrink-0", active ? "opacity-100" : "opacity-[.72] group-hover:opacity-100")} strokeWidth={1.7} />
                      <span className="flex-1 truncate">{item.label}</span>
                      {count > 0 ? (
                        <span
                          className={cn(
                            "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold tabular-nums",
                            item.href === "/messages" ? "bg-brand-red text-white" : active ? "bg-white/20 text-white" : "bg-white/10 text-white/90",
                          )}
                        >
                          {count > 99 ? "99+" : count}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
