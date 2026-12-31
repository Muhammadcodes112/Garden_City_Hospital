"use client";

import { useEffect } from "react";
import { cn } from "@/lib/utils";

export type BarTone = "ok" | "missing" | "danger" | "muted";

/**
 * Step 62: pinned to the bottom of both forms. On the left, the form's state in
 * plain words ("2 medicines · allergy check passed", or what is still missing); on
 * the right the actions, the primary last. F9 presses the primary when it is enabled.
 */
export function FormActionBar({
  state,
  tone,
  children,
  primary,
}: {
  state: React.ReactNode;
  tone: BarTone;
  children?: React.ReactNode;
  primary?: { label: string; onClick: () => void; disabled: boolean; busy?: boolean; title?: string };
}) {
  useEffect(() => {
    if (!primary) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F9" || e.repeat) return;
      e.preventDefault();
      if (!primary.disabled && !primary.busy) primary.onClick();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [primary]);

  const color = { ok: "text-[#053B22]", missing: "text-[#8A5A00]", danger: "text-[#B12121]", muted: "text-[#4A524E]" }[tone];
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[#E3E6E4] bg-white shadow-[0_-2px_8px_rgba(20,25,23,0.06)] lg:left-[234px] dark:bg-card">
      <div className="flex h-[52px] items-center gap-3 px-3 sm:px-4 lg:px-8">
        <p className={cn("min-w-0 truncate text-[13px] font-medium", color)} role="status" aria-live="polite">
          {state}
        </p>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {children}
          {primary ? (
            <button
              type="button"
              onClick={primary.onClick}
              disabled={primary.disabled || primary.busy}
              title={primary.title}
              className="inline-flex h-9 items-center gap-2 rounded-[8px] bg-[#086639] px-4 text-[13px] font-semibold text-white hover:bg-[#053B22] disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]"
            >
              {primary.busy ? "Sending…" : primary.label}
              <kbd className={cn("rounded px-1 font-mono text-[10px]", primary.disabled || primary.busy ? "bg-black/5" : "bg-white/20")}>F9</kbd>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** A secondary button in the bar. */
export function BarButton({ className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[#E3E6E4] bg-white px-3 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] dark:bg-background dark:text-foreground",
        className,
      )}
    />
  );
}

/**
 * Step 62: Tab leaves a date field in one press. Chrome otherwise stops on its day,
 * month and year in turn; the arrow keys still move between them.
 */
export function leaveDateOnTab(e: React.KeyboardEvent<HTMLInputElement>) {
  if (e.key !== "Tab") return;
  const all = [...document.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href]")].filter((el) => el.tabIndex >= 0 && !el.hasAttribute("disabled") && el.offsetParent !== null);
  const next = all[all.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}
