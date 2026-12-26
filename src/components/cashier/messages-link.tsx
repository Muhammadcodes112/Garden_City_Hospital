"use client";

import Link from "next/link";
import { useMessagesPoll } from "@/hooks/use-messages-poll";

/** Step 42: the Cashier desk header's Messages link, with the unread count when there is one. */
export function CashierMessagesLink() {
  const { unreadTotal } = useMessagesPoll();
  return (
    <Link href="/messages" className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/80 underline-offset-2 hover:text-white hover:underline">
      Messages
      {unreadTotal > 0 ? (
        <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand-red px-1.5 text-[10px] font-bold tabular-nums text-white" aria-label={`${unreadTotal} unread`}>
          {unreadTotal > 99 ? "99+" : unreadTotal}
        </span>
      ) : null}
    </Link>
  );
}
