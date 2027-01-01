"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { BookUser, History, LayoutDashboard, ListOrdered, Lock, Menu, MessageSquare, Receipt, Settings, Wallet } from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { useNotifications } from "@/components/notifications/notifications-provider";
import { useMessagesPoll } from "@/hooks/use-messages-poll";
import { HOSPITAL_NAME } from "@/lib/brand";

/**
 * Step 58b: the cashier bar holds only what is used mid-sale. Everything else
 * is here, behind ☰. The desk hands over its two actions (Billing desk, Close
 * shift) while a shift is open; the links work from any cashier-area page.
 */
export type DeskAction = { label: string; onSelect: () => void; disabled?: boolean; title?: string; billing?: boolean };
type DeskActions = { billing: DeskAction; closeShift: DeskAction } | null;

const DrawerContext = createContext<{ actions: DeskActions; setActions: (a: DeskActions) => void } | null>(null);

export function CashierDrawerProvider({ children }: { children: React.ReactNode }) {
  const [actions, set] = useState<DeskActions>(null);
  // The desk re-sends its actions every render (their handlers close over the sale); only a change of
  // label or state re-renders the drawer, and the latest handlers are always the ones called.
  const latest = useRef<DeskActions>(null);
  const key = useRef("");
  const setActions = useCallback((a: DeskActions) => {
    latest.current = a;
    const k = a ? JSON.stringify([a.billing.label, a.billing.disabled, a.billing.title, a.closeShift.disabled, a.closeShift.title]) : "";
    if (k !== key.current) {
      key.current = k;
      set(a);
    }
  }, []);
  const value = useMemo(() => {
    const live: DeskActions = actions && {
      billing: { ...actions.billing, onSelect: () => latest.current?.billing.onSelect() },
      closeShift: { ...actions.closeShift, onSelect: () => latest.current?.closeShift.onSelect() },
    };
    return { actions: live, setActions };
  }, [actions, setActions]);
  return <DrawerContext.Provider value={value}>{children}</DrawerContext.Provider>;
}

/** The desk's Billing desk and Close shift, in the drawer while a shift is open (null: none). */
export function useDeskDrawerActions(actions: DeskActions) {
  // setActions is stable; the context value itself changes with every change of actions.
  const setActions = useContext(DrawerContext)?.setActions;
  useEffect(() => {
    setActions?.(actions);
  });
  useEffect(() => () => setActions?.(null), [setActions]);
}

const ROW =
  "flex min-h-[44px] w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-medium text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:text-white/35 disabled:hover:bg-transparent";

export function CashierDrawer() {
  const ctx = useContext(DrawerContext);
  const actions = ctx?.actions ?? null;
  const [open, setOpen] = useState(false);
  const { unreadTotal } = useMessagesPoll();
  const { unread } = useNotifications();
  const waiting = unreadTotal + unread;
  const close = () => setOpen(false);
  const act = (a: DeskAction) => () => {
    setOpen(false);
    a.onSelect();
  };
  const link = (href: string, label: string, Icon: typeof Menu, extra?: React.ReactNode) => (
    <Link href={href} onClick={close} className={ROW}>
      <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />
      <span className="flex-1">{label}</span>
      {extra}
    </Link>
  );

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={waiting ? `Menu, ${waiting} unread` : "Menu"}
          className="relative -ml-1.5 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-md text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <Menu className="h-5 w-5" />
          {waiting > 0 ? (
            <span className="absolute right-1 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-red px-1 text-[9px] font-bold tabular-nums text-white" aria-hidden>
              {waiting > 99 ? "99+" : waiting}
            </span>
          ) : null}
        </button>
      </SheetTrigger>
      <SheetContent
        // Escape closes the drawer and goes no further: on the desk, Escape clears the sale.
        onEscapeKeyDown={(e) => e.stopPropagation()}
        className="w-72 gap-0 p-0"
      >
        <SheetTitle className="sr-only">Cashier menu</SheetTitle>
        <div className="flex h-[52px] flex-none items-center gap-2.5 border-b border-white/10 pl-4 pr-12">
          <Image src="/brand/logo-mark-dark.svg" alt={HOSPITAL_NAME} width={30} height={30} className="shrink-0 rounded-sm bg-white/10 p-0.5" />
          <span className="flex-1 text-[15px] font-semibold">Cashier desk</span>
          <NotificationBell onDark panelAlign="left" />
        </div>
        <nav aria-label="Cashier menu" className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {actions ? (
            <button type="button" className={ROW} onClick={act(actions.billing)} disabled={actions.billing.disabled} title={actions.billing.title}>
              {actions.billing.billing ? <Receipt className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} /> : <Wallet className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />}
              <span className="flex-1">{actions.billing.label}</span>
            </button>
          ) : null}
          {link("/cashier/reports", "Past shifts", History)}
          {link("/price-list", "Price list", ListOrdered)}
          {link("/dashboard", "Dashboard", LayoutDashboard)}
          {link("/patients", "Patients", BookUser)}
          {link(
            "/messages",
            "Messages",
            MessageSquare,
            unreadTotal > 0 ? (
              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand-red px-1.5 text-[10px] font-bold tabular-nums text-white" aria-label={`${unreadTotal} unread`}>
                {unreadTotal > 99 ? "99+" : unreadTotal}
              </span>
            ) : null,
          )}
          {actions ? <div className="mx-3 my-1.5 border-t border-white/10" aria-hidden /> : null}
          {actions ? (
            <button type="button" className={ROW} onClick={act(actions.closeShift)} disabled={actions.closeShift.disabled} title={actions.closeShift.title}>
              <Lock className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />
              <span className="flex-1">{actions.closeShift.label}</span>
            </button>
          ) : null}
          {link("/settings", "Settings", Settings)}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
