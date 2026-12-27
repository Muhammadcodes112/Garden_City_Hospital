/**
 * Step 47: a tab in the app bar (Settings' Users & roles / Activity log / Metrics).
 * A plain module, not page-header.tsx: a server page importing strings from a
 * "use client" file gets references, not the strings.
 */
export const HEADER_TAB = "shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-semibold transition-colors";
export const HEADER_TAB_ON = "bg-[#053B22] text-white";
export const HEADER_TAB_OFF = "text-[#4A524E] hover:bg-[#EEF0EF] hover:text-[#141917] dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground";
