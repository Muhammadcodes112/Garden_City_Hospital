"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Steps 46–47: a page's heading lives in the app bar, not in a second row under it.
 * One shared component for every page:
 *
 *   [Title + count] [tabs] [search] …… [actions] │ [⌕] [avatar]
 *
 * The shell provides a slot; while a PageHeader is mounted the shell hides its own
 * page title and shrinks the global search to an icon. Outside the shell (the
 * cashier and patient layouts have their own bars) it renders in place.
 */
type Bar = { slot: HTMLElement | null; mount: () => () => void; setSlot?: (el: HTMLElement | null) => void; dark?: boolean };
export const PageHeaderContext = createContext<Bar | null>(null);

/**
 * For layouts other than the AppShell (the cashier's full-screen desk): wrap the layout,
 * and put <PageHeaderSlot /> in its bar.
 */
export function PageHeaderProvider({ dark = false, children }: { dark?: boolean; children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const mount = useCallback(() => () => {}, []);
  const bar = useMemo(() => ({ slot, mount, setSlot, dark }), [slot, mount, dark]);
  return <PageHeaderContext.Provider value={bar}>{children}</PageHeaderContext.Provider>;
}

export function PageHeaderSlot({ className }: { className?: string }) {
  const bar = useContext(PageHeaderContext);
  return <div ref={bar?.setSlot} className={className} />;
}

export function PageHeader({
  title,
  count,
  nav,
  search,
  actions,
}: {
  title: string;
  count?: number | null;
  /** Tabs that switch the page (Settings). Filters that narrow a list sit on its panel instead. */
  nav?: React.ReactNode;
  search?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const bar = useContext(PageHeaderContext);
  useEffect(() => bar?.mount(), [bar]);
  const content = (
    <>
      <h1 className={`flex shrink-0 items-center gap-2 whitespace-nowrap text-[17px] font-semibold ${bar?.dark ? "text-white" : "text-[#141917] dark:text-foreground"}`}>
        {title}
        {count != null ? (
          <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums ${bar?.dark ? "bg-white/15 text-white" : "bg-[#EEF0EF] text-[#4A524E] dark:bg-muted dark:text-muted-foreground"}`}>{count}</span>
        ) : null}
      </h1>
      {nav ? <div className="flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{nav}</div> : null}
      {search ? <div className="w-[280px] min-w-[140px] shrink">{search}</div> : null}
      {actions ? <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div> : null}
    </>
  );
  if (!bar) return <div className="flex min-h-9 items-center gap-3">{content}</div>;
  if (!bar.slot) return null;
  return createPortal(content, bar.slot);
}
