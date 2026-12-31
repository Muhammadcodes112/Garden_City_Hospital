"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileText, FlaskConical, Pill, type LucideIcon } from "lucide-react";
import { useConnection } from "@/components/offline/connection-pill";
import { formNewHref } from "@/lib/routes";
import { cn } from "@/lib/utils";

type Action = { key: string; title: string; subtitle: string; href: string; icon: LucideIcon; tint: string; onlineOnly?: boolean };

/**
 * Step 61: the doctor's dashboard starts with the three things a doctor writes.
 * Prescription and medical report start on the PC (they work offline, Step 54);
 * the lab request is the one catalogue form and needs the internet.
 */
const ACTIONS: Action[] = [
  { key: "r", title: "Prescription", subtitle: "Write and send to pharmacy", href: formNewHref("prescription"), icon: Pill, tint: "#086639" },
  { key: "l", title: "Lab request", subtitle: "Tick tests, see the total", href: "/lab-requests/new", icon: FlaskConical, tint: "#1A5FA8", onlineOnly: true },
  { key: "m", title: "Medical report", subtitle: "Consultation or discharge", href: formNewHref("medical_report"), icon: FileText, tint: "#C2600C" },
];

const NEEDS_INTERNET = "Needs the internet: a lab request is priced and sent on the server.";

function typing(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || Boolean(t.closest("[role=dialog]"));
}

export function DoctorQuickActions() {
  const router = useRouter();
  const offline = useConnection() === "offline";

  // R, L and M, unless the doctor is typing somewhere or holding a modifier.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const a = ACTIONS.find((x) => x.key === e.key.toLowerCase());
      if (!a || (a.onlineOnly && offline)) return;
      e.preventDefault();
      router.push(a.href);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, offline]);

  return (
    <div className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-3">
      {ACTIONS.map((a) => {
        const off = a.onlineOnly && offline;
        const body = (
          <>
            <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[8px]" style={off ? { backgroundColor: "#E3E6E4", color: "#A7AFAB" } : { backgroundColor: `${a.tint}14`, color: a.tint }}>
              <a.icon className="h-[18px] w-[18px]" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[14px] font-semibold", off ? "text-[#A7AFAB]" : "text-[#141917] dark:text-foreground")}>{a.title}</span>
              <span className="block truncate text-[12px] text-[#767E7A]">{off ? NEEDS_INTERNET : a.subtitle}</span>
            </span>
            <kbd className="shrink-0 rounded-[5px] border border-[#E3E6E4] bg-[#F7F8F7] px-1.5 py-0.5 font-sans text-[11px] font-semibold text-[#4A524E] dark:border-border dark:bg-muted dark:text-muted-foreground">
              {a.key.toUpperCase()}
            </kbd>
          </>
        );
        const card = "flex items-center gap-3 rounded-[10px] border border-[#E3E6E4] bg-white px-3.5 py-3 dark:border-border dark:bg-card";
        return off ? (
          <div key={a.key} aria-disabled="true" title={NEEDS_INTERNET} className={cn(card, "cursor-not-allowed bg-[#EEF0EF] dark:bg-muted")}>
            {body}
          </div>
        ) : (
          <Link key={a.key} href={a.href} prefetch={false} aria-keyshortcuts={a.key.toUpperCase()} className={cn(card, "transition-colors hover:border-[#086639] focus-visible:border-[#086639] focus-visible:outline-none")}>
            {body}
          </Link>
        );
      })}
    </div>
  );
}
