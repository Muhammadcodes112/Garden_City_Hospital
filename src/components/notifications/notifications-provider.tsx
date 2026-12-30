"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { X } from "lucide-react";
import { TEXT_ZOOM, type NotificationView, type TextSize } from "@/lib/notification-kinds";
import { cn } from "@/lib/utils";

/**
 * Step 57: notifications on screen. The staff message poll hands each batch
 * over as a "gch:notifications" event (src/hooks/use-messages-poll.tsx); the
 * patient portal, which has no message poll, polls /api/notifications itself.
 * A batch that arrives after the internet comes back is everything since the
 * last one that got through: queued, then shown on reconnect.
 *
 * Toasts: top-right, 10 seconds each, the timer paused while the pointer is on
 * it; click opens what it is about and marks it read. Three at most; the rest
 * collapse to "+N more". One quiet chime per batch, never from a tab hidden for
 * more than a minute. The slide respects prefers-reduced-motion.
 */

export const NOTIFICATIONS_EVENT = "gch:notifications";
export type NotificationsBatch = { notifications: NotificationView[]; unread: number };

const TOAST_MS = 10_000;
const MAX_TOASTS = 3;
const HIDDEN_LIMIT_MS = 60_000;
const PATIENT_POLL_MS = 15_000;

type Ctx = {
  unread: number;
  setUnread: (n: number) => void;
  open: (n: NotificationView) => void;
  markAllRead: () => Promise<void>;
};
const NotificationsContext = createContext<Ctx | null>(null);

export function useNotifications(): Ctx {
  const ctx = useContext(NotificationsContext);
  if (!ctx) throw new Error("useNotifications must be used within NotificationsProvider");
  return ctx;
}

/** One short, quiet chime: two soft notes, made on the spot (no sound file to load). */
function chime() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const t = ac.currentTime;
    for (const [freq, at] of [
      [880, 0],
      [1320, 0.12],
    ] as const) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + at);
      gain.gain.exponentialRampToValueAtTime(0.05, t + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.3);
      osc.connect(gain).connect(ac.destination);
      osc.start(t + at);
      osc.stop(t + at + 0.32);
    }
    setTimeout(() => void ac.close(), 800);
  } catch {
    // No audio on this machine: the toast still shows.
  }
}

export async function postRead(body: { id: string } | { all: true }) {
  await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
}

export function NotificationsProvider({ sound, textSize, pollSelf = false, children }: { sound: boolean; textSize: TextSize; pollSelf?: boolean; children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [toasts, setToasts] = useState<NotificationView[]>([]);
  const [unread, setUnread] = useState(0);
  const hiddenSince = useRef<number | null>(null);
  const lastHiddenFor = useRef(0);
  const shownAt = useRef(0);
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  // Text size (Settings → Appearance): the whole page, dialogs included.
  useEffect(() => {
    document.documentElement.style.zoom = textSize === "normal" ? "" : String(TEXT_ZOOM[textSize]);
  }, [textSize]);

  useEffect(() => {
    function onVisibility() {
      if (document.visibilityState === "hidden") hiddenSince.current = Date.now();
      else {
        lastHiddenFor.current = hiddenSince.current ? Date.now() - hiddenSince.current : 0;
        hiddenSince.current = null;
        shownAt.current = Date.now();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const ingest = useCallback(
    (batch: NotificationsBatch) => {
      setUnread(batch.unread);
      // A message from the person whose conversation is open is read already: no toast.
      const fresh = batch.notifications.filter((n) => !n.readAt && !(n.kind === "message" && n.link && pathnameRef.current === n.link));
      for (const n of batch.notifications) if (n.kind === "message" && n.link && pathnameRef.current === n.link && !n.readAt) void postRead({ id: n.id });
      if (!fresh.length) return;
      setToasts((t) => [...t, ...fresh]);
      const now = Date.now();
      const hiddenTooLong =
        (hiddenSince.current !== null && now - hiddenSince.current > HIDDEN_LIMIT_MS) ||
        // The batch that greets someone coming back to a tab left for over a minute stays quiet too.
        (lastHiddenFor.current > HIDDEN_LIMIT_MS && now - shownAt.current < 10_000);
      if (sound && !hiddenTooLong) chime();
    },
    [sound],
  );

  useEffect(() => {
    const on = (e: Event) => ingest((e as CustomEvent<NotificationsBatch>).detail);
    window.addEventListener(NOTIFICATIONS_EVENT, on);
    return () => window.removeEventListener(NOTIFICATIONS_EVENT, on);
  }, [ingest]);

  // The patient portal's own poll. Staff are fed by the message poll.
  useEffect(() => {
    if (!pollSelf) return;
    let cursor = new Date().toISOString();
    let busy = false;
    async function tick() {
      if (busy) return;
      busy = true;
      try {
        const res = await fetch(`/api/notifications?since=${encodeURIComponent(cursor)}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as NotificationsBatch & { serverTime: string };
        cursor = data.serverTime;
        ingest(data);
      } catch {
        // Offline: the cursor stays, so what arrives meanwhile is shown on reconnect.
      } finally {
        busy = false;
      }
    }
    void tick();
    const id = setInterval(() => void tick(), PATIENT_POLL_MS);
    return () => clearInterval(id);
  }, [pollSelf, ingest]);

  const dismiss = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const open = useCallback(
    (n: NotificationView) => {
      dismiss(n.id);
      if (!n.readAt) {
        setUnread((u) => Math.max(0, u - 1));
        void postRead({ id: n.id });
      }
      if (n.link) router.push(n.link);
    },
    [dismiss, router],
  );

  const markAllRead = useCallback(async () => {
    setUnread(0);
    setToasts([]);
    await postRead({ all: true });
  }, []);

  const shown = toasts.slice(-MAX_TOASTS).reverse();
  const more = toasts.length - shown.length;

  return (
    <NotificationsContext.Provider value={{ unread, setUnread, open, markAllRead }}>
      {children}
      <div className="pointer-events-none fixed right-3 top-3 z-[100] flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-2" aria-live="polite">
        {shown.map((n) => (
          <Toast key={n.id} n={n} onOpen={() => open(n)} onClose={() => dismiss(n.id)} />
        ))}
        {more > 0 ? (
          <button
            type="button"
            className="pointer-events-auto self-end rounded-full border border-[#E3E6E4] bg-card px-3 py-1 text-[12px] font-semibold text-[#141917] shadow-sm hover:bg-[#F7F8F7] dark:border-border dark:text-foreground"
            onClick={() => setToasts((t) => t.slice(-MAX_TOASTS))}
            title="The bell lists them all"
          >
            +{more} more
          </button>
        ) : null}
      </div>
    </NotificationsContext.Provider>
  );
}

/** 10 seconds, paused while the pointer is on it, so a nurse reading it doesn't lose it mid-sentence. */
function Toast({ n, onOpen, onClose }: { n: NotificationView; onOpen: () => void; onClose: () => void }) {
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const left = useRef(TOAST_MS);
  const startedAt = useRef(0);

  useEffect(() => {
    if (paused || leaving) return;
    startedAt.current = Date.now();
    const id = setTimeout(() => setLeaving(true), left.current);
    return () => {
      clearTimeout(id);
      left.current -= Date.now() - startedAt.current;
    };
  }, [paused, leaving]);

  // Slides away, then goes (at once when motion is reduced: no animation runs).
  useEffect(() => {
    if (!leaving) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = setTimeout(onClose, reduced ? 0 : 250);
    return () => clearTimeout(id);
  }, [leaving, onClose]);

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={cn("gch-toast pointer-events-auto relative rounded-[10px] border border-[#E3E6E4] bg-card shadow-lg dark:border-border", leaving && "gch-toast-leaving")}
    >
      <button type="button" onClick={onOpen} className="block w-full px-3.5 py-3 pr-9 text-left">
        <p className="text-[13px] font-semibold text-[#141917] dark:text-foreground">{n.title}</p>
        {n.body ? <p className="mt-0.5 text-[12.5px] text-[#4A524E] dark:text-muted-foreground">{n.body}</p> : null}
      </button>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="absolute right-2 top-2 rounded p-1 text-[#767E7A] hover:bg-[#F7F8F7] dark:hover:bg-muted">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
