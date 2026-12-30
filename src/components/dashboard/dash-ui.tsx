import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Step 41: the pieces every role's dashboard is built from, to docs/UI.md.
 * Four figures in one band; lists as 44px-row tables; two columns at
 * 1.85fr / 1fr; one-sentence empty states.
 */

export const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:text-muted-foreground";
const PANEL = "rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card";
export const MUTED = "text-[#4A524E] dark:text-muted-foreground";
/** Bordered white: every button but the one primary. */
export const BUTTON =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[#E3E6E4] bg-white px-3 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] disabled:border-[#E3E6E4] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] dark:border-border dark:bg-card dark:text-foreground dark:hover:bg-muted";
/** The one primary action on a screen. */
export const PRIMARY =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[#086639] px-4 text-[13px] font-semibold text-white hover:bg-[#053B22] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]";

export const ATTENTION = "#C2600C";
export const OVERDUE = "#B12121";

/** Step 47: the dashboard's title and date sit in the app bar (one heading per page). */
export function DashHeader({ title, date, action }: { title: string; date: string; action?: ReactNode }) {
  return (
    <PageHeader
      title={title}
      actions={
        <>
          <p className={cn("text-[13px]", MUTED)}>{date}</p>
          {action}
        </>
      }
    />
  );
}

export type Figure = {
  label: string;
  /** The figure as shown. */
  value: string;
  /** The number behind it: zero is grey and light, a problem is coloured. */
  n: number;
  tone?: "attention" | "overdue";
  note?: string;
};

/**
 * Four figures in ONE band, hairline dividers, no card per figure (Step 42:
 * 19px, not 25px: on a dashboard a figure supports the work below it; only the
 * Money page, where the figure IS the content, keeps the large size). A
 * qualifier sits inline beside the number in 11px grey. `bare` drops the
 * band's own border, for a band inside another card (reception's header).
 */
export function FigureBand({ figures, bare = false }: { figures: Figure[]; bare?: boolean }) {
  return (
    <section className={cn(!bare && PANEL, "grid grid-cols-4 divide-x divide-[#EEF0EF] dark:divide-border")} aria-label="Today in figures">
      {figures.map((f) => {
        const zero = f.n === 0;
        const color = zero ? undefined : f.tone === "overdue" ? OVERDUE : f.tone === "attention" ? ATTENTION : undefined;
        return (
          <div key={f.label} className="min-w-0 px-3 py-[9px]">
            <p className="truncate text-[10px] font-semibold uppercase leading-[14px] tracking-wide text-[#767E7A] dark:text-muted-foreground">{f.label}</p>
            <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
              <span
                className={cn("shrink-0 text-[19px] leading-6 tabular-nums", zero ? "font-normal text-[#A7AFAB]" : "font-semibold text-[#141917] dark:text-foreground")}
                style={color ? { color } : undefined}
              >
                {f.value}
              </span>
              {f.note ? (
                <span className="truncate text-[11px] text-[#767E7A] dark:text-muted-foreground" title={f.note}>
                  {f.note}
                </span>
              ) : null}
            </p>
          </div>
        );
      })}
    </section>
  );
}

/** Main work 1.85fr, side panel 1fr; a short panel does not stretch. */
export function TwoColumns({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">{children}</div>;
}

export { PANEL };

/** A panel: its header is one row, title left, controls right. */
export function Panel({ title, count, href, linkText, controls, children, footer }: { title: string; count?: number; href?: string; linkText?: string; controls?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className={cn(PANEL, "min-w-0 overflow-hidden")}>
      <div className="flex h-11 items-center justify-between gap-3 border-b border-[#EEF0EF] px-[14px] dark:border-border">
        <h2 className="truncate text-[14px] font-semibold text-[#141917] dark:text-foreground">
          {title}
          {count !== undefined ? <span className="ml-1.5 font-normal tabular-nums text-[#767E7A]">{count}</span> : null}
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          {controls}
          {href && linkText ? (
            <Link href={href} className={cn("whitespace-nowrap text-[12.5px] font-medium underline-offset-2 hover:underline", MUTED)}>
              {linkText} →
            </Link>
          ) : null}
        </div>
      </div>
      {children}
      {footer}
    </section>
  );
}

/** The panel's one sentence when it has nothing to list. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className={cn("px-[14px] py-3 text-[13px]", MUTED)}>{children}</p>;
}

/**
 * A table with a scrolling body, so the page still fits above the fold.
 * Rows are 44px, 13px text, 9px padding (docs/UI.md rule 4).
 */
/** `className` on a column (e.g. a container-query hide) goes on its header; put the same class on that column's Cells. */
export function Table({ head, children, maxHeight = "calc(100vh - 330px)" }: { head: { label: string; align?: "right"; width?: string; className?: string }[]; children: ReactNode; maxHeight?: string }) {
  return (
    <div className="@container overflow-auto" style={{ maxHeight }}>
      <table className="w-full table-fixed text-left text-[13px]">
        <thead className="sticky top-0 z-[1] bg-[#F7F8F7] dark:bg-muted">
          <tr className={LABEL}>
            {head.map((h, i) => (
              <th key={h.label || i} className={cn("h-8 whitespace-nowrap px-[9px] font-semibold first:pl-[14px] last:pr-[14px]", h.align === "right" && "text-right", h.className)} style={h.width ? { width: h.width } : undefined}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">{children}</tbody>
      </table>
    </div>
  );
}

export function Row({ children, tint }: { children: ReactNode; tint?: "attention" | "overdue" }) {
  return (
    <tr className={cn("h-11", tint === "overdue" ? "bg-[#B12121]/[.06]" : tint === "attention" ? "bg-[#C2600C]/[.07]" : "hover:bg-[#F7F8F7] dark:hover:bg-muted/50")}>{children}</tr>
  );
}

export function Cell({ children, align, mono, muted, className, title }: { children: ReactNode; align?: "right"; mono?: boolean; muted?: boolean; className?: string; title?: string }) {
  return (
    <td
      title={title}
      className={cn(
        "truncate whitespace-nowrap px-[9px] first:pl-[14px] last:pr-[14px]",
        align === "right" && "text-right tabular-nums",
        mono && "font-mono text-[12px]",
        muted && MUTED,
        className,
      )}
    >
      {children}
    </td>
  );
}

/** A patient's name never wraps mid-name: one line, ellipsis. */
export function Name({ children }: { children: string }) {
  return (
    <span className="block truncate whitespace-nowrap font-medium text-[#141917] dark:text-foreground" title={children}>
      {children}
    </span>
  );
}

export function Chip({ children, tone }: { children: ReactNode; tone?: "green" | "grey" | "attention" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded border px-1.5 py-px text-[10.5px] font-semibold leading-4",
        tone === "green" && "border-[#086639]/30 bg-[#086639]/[.07] text-[#086639]",
        tone === "attention" && "border-[#C2600C]/30 bg-[#C2600C]/[.07] text-[#C2600C]",
        (!tone || tone === "grey") && "border-[#E3E6E4] bg-[#F7F8F7] text-[#4A524E]",
      )}
    >
      {children}
    </span>
  );
}

export function n(value: number): string {
  return value.toLocaleString("en-GB");
}
