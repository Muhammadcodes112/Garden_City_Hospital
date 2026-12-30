"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/auth-client";
import type { PersonSummary, SerializedMessage } from "@/lib/messages";
import type { NotificationView } from "@/lib/notification-kinds";
import { NOTIFICATIONS_EVENT } from "@/components/notifications/notifications-provider";

type PollResponse = {
  serverTime: string;
  people: PersonSummary[];
  unreadTotal: number;
  messages: SerializedMessage[];
  notifications?: NotificationView[];
  notificationsUnread?: number;
};

type MessagesPollContextValue = {
  people: PersonSummary[];
  unreadTotal: number;
  lastUpdates: SerializedMessage[];
  updateTick: number;
  ready: boolean;
  refreshNow: () => void;
};

const MessagesPollContext = createContext<MessagesPollContextValue | null>(null);

const POLL_INTERVAL_MS = 4000;
const BASE_TITLE = "Garden City Specialist Hospital — Admin";

export function MessagesPollProvider({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession();
  const meId = session?.user?.id;

  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [lastUpdates, setLastUpdates] = useState<SerializedMessage[]>([]);
  const [updateTick, setUpdateTick] = useState(0);
  const [ready, setReady] = useState(false);

  // Start the cursor at "now" so the first poll never replays pre-existing
  // history as if it just arrived (no toast flood / false "new" messages).
  const cursorRef = useRef<string>(new Date().toISOString());
  const peopleRef = useRef<PersonSummary[]>([]);
  const inFlightRef = useRef(false);


  const poll = useCallback(async () => {
    if (!meId || inFlightRef.current) return;
    if (document.visibilityState !== "visible") return;
    inFlightRef.current = true;
    try {
      const res = await fetch(`/api/messages/poll?since=${encodeURIComponent(cursorRef.current)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data: PollResponse = await res.json();

      // Step 57: a new message is told as a notification (kind "message"), with
      // every other kind, by the notifications provider: this poll only hands
      // the batch over. It replaces the toast this poll used to show itself.
      window.dispatchEvent(new CustomEvent(NOTIFICATIONS_EVENT, { detail: { notifications: data.notifications ?? [], unread: data.notificationsUnread ?? 0 } }));

      peopleRef.current = data.people;
      setPeople(data.people);
      setUnreadTotal(data.unreadTotal);
      if (data.messages.length > 0) {
        setLastUpdates(data.messages);
        setUpdateTick((t) => t + 1);
      }
      cursorRef.current = data.serverTime;
      setReady(true);
    } catch {
      // Silent — the next interval tick retries.
    } finally {
      inFlightRef.current = false;
    }
  }, [meId]);

  useEffect(() => {
    if (!meId) return;
    void poll();
    const interval = setInterval(() => void poll(), POLL_INTERVAL_MS);

    function onVisibility() {
      if (document.visibilityState === "visible") void poll();
    }
    function onFocus() {
      void poll();
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [meId, poll]);

  useEffect(() => {
    document.title = unreadTotal > 0 ? `(${unreadTotal}) ${BASE_TITLE}` : BASE_TITLE;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [unreadTotal]);

  return (
    <MessagesPollContext.Provider value={{ people, unreadTotal, lastUpdates, updateTick, ready, refreshNow: poll }}>
      {children}
    </MessagesPollContext.Provider>
  );
}

export function useMessagesPoll() {
  const ctx = useContext(MessagesPollContext);
  if (!ctx) throw new Error("useMessagesPoll must be used within MessagesPollProvider");
  return ctx;
}
