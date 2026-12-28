"use client";

import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { checkConnection, getConnection, subscribeConnection, type Connection } from "@/lib/offline/connectivity";
import { cn } from "@/lib/utils";

export function useConnection(): Connection {
  return useSyncExternalStore(subscribeConnection, getConnection, () => "checking");
}

/**
 * Step 54 C: in the app bar, always. "Online" in green, or "Offline — 4 items
 * waiting" in amber, with Sync now beside it. Every state is in words: a
 * cashier who can't tell whether a receipt exists will print it twice.
 */
export function ConnectionPill({ waiting, onSync }: { waiting: number; onSync?: () => Promise<void> }) {
  const connection = useConnection();
  const [busy, setBusy] = useState(false);
  const items = `${waiting} item${waiting === 1 ? "" : "s"} waiting`;

  const label =
    connection === "online" ? (waiting ? `Online — ${items}` : "Online") : connection === "offline" ? `Offline — ${waiting ? items : "nothing waiting"}` : "Checking connection…";

  async function syncNow() {
    setBusy(true);
    try {
      const ok = await checkConnection();
      if (ok) await onSync?.();
      if (!ok) toast.message("Still no internet. Work saved on this PC stays here until it returns.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span
        role="status"
        className={cn(
          "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold",
          connection === "online" && "bg-[#E6F1EA] text-[#053B22]",
          connection === "offline" && "bg-[#FFF4E5] text-[#8A5A00]",
          connection === "checking" && "bg-[#EEF0EF] text-[#4A524E]",
        )}
        title={connection === "offline" ? "No internet. Work you save stays on this PC and goes online when the connection returns." : undefined}
      >
        <span
          aria-hidden
          className={cn("h-2 w-2 rounded-full", connection === "online" ? "bg-[#086639]" : connection === "offline" ? "bg-[#C2600C]" : "bg-[#A7AFAB]")}
        />
        {label}
      </span>
      <button
        type="button"
        onClick={() => void syncNow()}
        disabled={busy}
        className="hidden h-7 items-center whitespace-nowrap rounded-md border border-[#E3E6E4] bg-white px-2.5 text-[12px] font-medium text-[#141917] hover:bg-[#F7F8F7] disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] sm:inline-flex dark:border-border dark:bg-card dark:text-foreground"
      >
        {busy ? "Checking…" : "Sync now"}
      </button>
    </div>
  );
}
