"use client";

import { useEffect, useState } from "react";
import { listOutbox, subscribeOutbox, type OutboxRecord } from "@/lib/offline/store";

/** Step 54: this person's unsynced work on this PC, kept current across tabs. null while loading. */
export function useOutbox(staffId: string | null): OutboxRecord[] | null {
  const [rows, setRows] = useState<OutboxRecord[] | null>(null);
  useEffect(() => {
    if (!staffId) return;
    let live = true;
    const load = () => void listOutbox(staffId).then((r) => live && setRows(r), () => live && setRows([]));
    load();
    const stop = subscribeOutbox(load);
    return () => {
      live = false;
      stop();
    };
  }, [staffId]);
  return rows;
}
