"use client";

import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { useOutbox } from "@/hooks/use-outbox";
import type { OutboxRecord, PatientOutboxRecord } from "@/lib/offline/store";
import { cn } from "@/lib/utils";

const when = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Step 54 phase 4: on the patients page, patients this person registered with
 * no internet that are still on this PC. A mistake can be corrected here until
 * the registration goes online; after that, on the patient's page.
 */
export function LocalRegistrations({ onCorrect }: { onCorrect: (r: PatientOutboxRecord) => void }) {
  const staffId = useStaffId();
  const connection = useConnection();
  const rows = (useOutbox(staffId) ?? []).filter((r: OutboxRecord): r is PatientOutboxRecord => r.type === "patient");
  if (rows.length === 0) return null;

  return (
    <section className="rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border">
      <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
        <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Registered on this PC, not yet online</h2>
        <span className="truncate text-[12px] text-[#767E7A]">{connection === "offline" ? "Goes online when the internet returns" : "Sending in order, oldest first"}</span>
      </div>
      <table className="w-full text-left text-[13px]">
        <tbody>
          {rows.map((r) => {
            const failed = r.sync_state === "failed";
            const sending = r.sync_state === "syncing";
            return (
              <tr key={r.id} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                <td className="col-name truncate px-4 font-medium text-[#141917] dark:text-foreground" title={failed ? r.last_error ?? undefined : undefined}>
                  {r.payload.name}
                  {failed ? <span className="ml-2 text-[12px] font-normal text-[#B12121]">{r.last_error}</span> : null}
                </td>
                <td className="col-fit px-3 font-mono text-[12px] text-[#141917] dark:text-foreground">{r.payload.hospitalNo}</td>
                <td className="col-fit px-3 font-mono text-[12px] text-[#4A524E]">{when.format(new Date(r.created_at))}</td>
                <td className="col-status px-3">
                  <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold", sending ? "bg-[#EEF0EF] text-[#4A524E]" : "bg-[#FFF4E5] text-[#8A5A00]")}>
                    {failed ? "Not sent" : sending ? "Syncing…" : "Saved on this PC"}
                  </span>
                </td>
                <td className="col-fit px-4 text-right">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => onCorrect(r)}
                    className="h-8 rounded-md border border-[#E3E6E4] bg-white px-2.5 text-[13px] font-medium text-[#141917] hover:bg-[#F7F8F7] disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] dark:border-border dark:bg-card dark:text-foreground"
                  >
                    Correct
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
