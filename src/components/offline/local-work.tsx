"use client";

import Link from "next/link";
import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { useOutbox } from "@/hooks/use-outbox";
import { FORM_ROUTES, formEditHref } from "@/lib/routes";
import { isFormRecord, type OutboxRecord } from "@/lib/offline/store";
import type { FormType } from "@/lib/validators/form-data";
import { cn } from "@/lib/utils";

const when = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function stateWords(r: OutboxRecord, offline: boolean): { text: string; tone: string } {
  if (r.sync_state === "conflict") return { text: "Changed online too: choose", tone: "bg-[#FFF4E5] text-[#8A5A00]" };
  if (r.sync_state === "failed") return { text: "Not sent: open to see why", tone: "bg-[#FFF4E5] text-[#B12121]" };
  if (r.sync_state === "syncing") return { text: "Syncing…", tone: "bg-[#EEF0EF] text-[#4A524E]" };
  const what = r.complete ? "Completed on this PC" : "Saved on this PC";
  return { text: offline ? what : `${what}, sending`, tone: "bg-[#FFF4E5] text-[#8A5A00]" };
}

/**
 * Step 54: above each form list, this person's work of that kind that is on
 * this PC and not yet online. Hidden when there is none. Each row opens the
 * form with that work in it, with or without internet.
 */
export function LocalWork({ type }: { type: FormType }) {
  const staffId = useStaffId();
  const connection = useConnection();
  const rows = (useOutbox(staffId) ?? []).filter(isFormRecord).filter((r) => r.type === `form.${type}`);
  if (rows.length === 0) return null;

  return (
    <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
      <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
        <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">On this PC, not yet online</h2>
        <span className="text-[12px] text-[#767E7A]">{connection === "offline" ? "Goes online when the internet returns" : "Sending in order, oldest first"}</span>
      </div>
      <table className="w-full text-left text-[13px]">
        <tbody>
          {rows.map((r) => {
            const p = r.payload.patient;
            const name = `${p.surname} ${p.firstNames}`.trim() || "Unnamed patient";
            const s = stateWords(r, connection === "offline");
            const href = r.base_version !== null && connection === "online" ? formEditHref(type, r.record_id) : `${FORM_ROUTES[type]}/draft#${r.record_id}`;
            return (
              <tr key={r.id} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                <td className="col-name truncate px-4">
                  <Link href={href} className="font-medium text-[#141917] hover:underline dark:text-foreground">
                    {name}
                  </Link>
                  {p.hospitalNumber ? <span className="ml-2 font-mono text-[12px] text-[#767E7A]">{p.hospitalNumber}</span> : null}
                </td>
                <td className="col-fit px-3 font-mono text-[12px] text-[#4A524E]">{when.format(new Date(r.updated_at))}</td>
                <td className="col-fit px-4">
                  <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold", s.tone)}>{s.text}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
