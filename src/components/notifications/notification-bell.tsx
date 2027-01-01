"use client";

import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import type { NotificationView } from "@/lib/notification-kinds";
import { cn } from "@/lib/utils";
import { useNotifications } from "./notifications-provider";

const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Step 57: the bell in the app bar. The count is unread notifications.
 * Opening it lists them newest first (read ones stay 30 days); clicking one
 * marks it read and goes there. "Mark all as read" at the top.
 */
/** onDark: on a black background (the cashier menu). panelAlign "left": the list opens rightwards (Step 58b, a left-hand drawer). */
export function NotificationBell({ onDark = false, panelAlign = "right" }: { onDark?: boolean; panelAlign?: "left" | "right" }) {
  const { unread, setUnread, open, markAllRead } = useNotifications();
  const [shown, setShown] = useState(false);
  const [items, setItems] = useState<NotificationView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  async function load() {
    setFailed(false);
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { items: NotificationView[]; unread: number };
      setItems(data.items);
      setUnread(data.unread);
    } catch {
      setFailed(true);
    }
  }

  useEffect(() => {
    if (!shown) return;
    function away(e: MouseEvent) {
      if (box.current && !box.current.contains(e.target as Node)) setShown(false);
    }
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") setShown(false);
    }
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [shown]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={shown}
        onClick={() => {
          const next = !shown;
          setShown(next);
          if (next) void load();
        }}
        className={cn(
          "relative inline-flex h-9 w-9 items-center justify-center rounded-md",
          onDark ? "text-white/80 hover:bg-white/10 hover:text-white" : "text-[#4A524E] hover:bg-[#F7F8F7] dark:text-muted-foreground dark:hover:bg-muted",
        )}
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#086639] px-1 text-[9px] font-bold tabular-nums text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {shown ? (
        <div className={cn("absolute top-11 z-50 flex max-h-[min(70vh,520px)] w-[360px] max-w-[calc(100vw-24px)] flex-col rounded-[10px] border border-[#E3E6E4] bg-card shadow-xl dark:border-border", panelAlign === "left" ? "left-0" : "right-0")}>
          <div className="flex flex-none items-center justify-between gap-3 border-b border-[#EEF0EF] px-3.5 py-2.5 dark:border-border">
            <p className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Notifications</p>
            <button
              type="button"
              disabled={unread === 0}
              onClick={async () => {
                await markAllRead();
                setItems((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null);
              }}
              className="text-[12.5px] font-semibold text-[#086639] hover:underline disabled:cursor-default disabled:text-[#A7AFAB] disabled:no-underline"
            >
              Mark all as read
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {failed ? (
              <p className="px-3.5 py-6 text-center text-[13px] text-[#4A524E] dark:text-muted-foreground">Can&apos;t load notifications: no answer from the server.</p>
            ) : items === null ? (
              <p className="px-3.5 py-6 text-center text-[13px] text-[#767E7A]">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-3.5 py-6 text-center text-[13px] text-[#4A524E] dark:text-muted-foreground">No notifications.</p>
            ) : (
              <ul>
                {items.map((n) => (
                  <li key={n.id} className="border-b border-[#EEF0EF] last:border-0 dark:border-border">
                    <button
                      type="button"
                      onClick={() => {
                        setItems((list) => list?.map((x) => (x.id === n.id ? { ...x, readAt: x.readAt ?? new Date().toISOString() } : x)) ?? null);
                        open(n);
                        setShown(false);
                      }}
                      className="flex w-full gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#F7F8F7] dark:hover:bg-muted"
                    >
                      <span className={cn("mt-1.5 h-2 w-2 flex-none rounded-full", n.readAt ? "bg-transparent" : "bg-[#086639]")} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className={cn("block text-[13px] text-[#141917] dark:text-foreground", !n.readAt && "font-semibold")}>{n.title}</span>
                        {n.body ? <span className="block text-[12.5px] text-[#4A524E] dark:text-muted-foreground">{n.body}</span> : null}
                        <span className="mt-0.5 block font-mono text-[11px] text-[#767E7A]">{when.format(new Date(n.createdAt))}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
