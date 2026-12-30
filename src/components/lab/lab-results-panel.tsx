"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { enterLabResultsAction } from "@/lib/actions/lab";
import { RAISED_BY_LAB, type LabPaymentChip, type LabResultEntry } from "@/lib/lab/labels";
import { PaymentChip } from "@/components/lab/lab-bits";

const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const PANEL = "rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border";
const HEAD = "flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border";

/**
 * Step 59: the results under a lab request. One line per requested test
 * (Step 51 adds unit, reference range and flag to each line). Entries are
 * never changed: a correction is a new entry with a reason, and the earlier
 * ones stay listed beneath it.
 */
export function LabResultsPanel({
  recordId,
  tests,
  entries,
  canEnter,
  raisedByLab,
  payment,
  completed,
}: {
  recordId: string;
  tests: { id: string; label: string }[];
  entries: LabResultEntry[];
  /** The lab (or a super admin): may enter results and corrections. */
  canEnter: boolean;
  raisedByLab: boolean;
  /** Shown to the lab only: a chip, never an amount. */
  payment: LabPaymentChip | null;
  /** The doctor has finished the request: results can be entered. */
  completed: boolean;
}) {
  const router = useRouter();
  const current = entries.find((e) => e.current) ?? null;
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  function start() {
    setValues(Object.fromEntries((current?.results ?? []).map((r) => [r.testId, r.value])));
    setComment(current?.comment ?? "");
    setReason("");
    setEditing(true);
  }

  const correcting = Boolean(current);
  const ready = Object.values(values).some((v) => v.trim()) && (!correcting || reason.trim());

  return (
    <section className={PANEL} aria-label="Lab results">
      <div className={HEAD}>
        <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Results</h2>
        <div className="flex items-center gap-2">
          {payment ? <PaymentChip chip={payment} /> : null}
          {canEnter && completed && !editing ? (
            current ? (
              <Button type="button" variant="outline" size="sm" onClick={start}>
                Correct results
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={start}>
                Enter results
              </Button>
            )
          ) : null}
        </div>
      </div>

      {raisedByLab ? <p className="border-b border-[#EEF0EF] bg-[#8A5A00]/[.06] px-4 py-2 text-[13px] font-medium text-[#8A5A00] dark:border-border">{RAISED_BY_LAB}.</p> : null}

      {editing ? (
        <form
          className="space-y-3 px-4 py-3.5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!ready) return;
            setBusy(true);
            try {
              const res = await enterLabResultsAction({ recordId, values, comment, correctsId: current?.id ?? null, reason: correcting ? reason : null });
              if (!res.success) {
                toast.error(res.error);
                return;
              }
              toast.success(correcting ? "Correction saved: the earlier results stay on the record" : "Results saved: the doctor has been told");
              setEditing(false);
              router.refresh();
            } catch {
              toast.error("No answer from the server: the results weren't saved");
            } finally {
              setBusy(false);
            }
          }}
        >
          <table className="w-full text-[13px]">
            <tbody>
              {tests.map((t) => (
                <tr key={t.id} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-name w-[40%] pr-3 font-medium">
                    <label htmlFor={`result-${t.id}`}>{t.label}</label>
                  </td>
                  <td>
                    <Input id={`result-${t.id}`} value={values[t.id] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [t.id]: e.target.value }))} autoComplete="off" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <label htmlFor="result-comment" className="text-[13px] font-medium">
              Comment
            </label>
            <Input id="result-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Optional" />
          </div>
          {correcting ? (
            <div>
              <label htmlFor="result-reason" className="text-[13px] font-medium">
                Why is it being corrected?
              </label>
              <Input id="result-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required. The doctor sees this." />
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !ready}>
              {correcting ? "Save correction" : "Save results"}
            </Button>
          </div>
        </form>
      ) : current ? (
        <div className="px-4 py-3.5">
          <ResultTable entry={current} />
          {entries.length > 1 ? (
            <div className="mt-4 border-t border-[#EEF0EF] pt-3 dark:border-border">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Earlier entries (replaced by a correction)</p>
              {entries
                .filter((e) => !e.current)
                .reverse()
                .map((e) => (
                  <div key={e.id} className="mt-2 opacity-80">
                    <ResultTable entry={e} />
                  </div>
                ))}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="px-4 py-6 text-[13px] text-[#767E7A]">{completed ? "No results entered yet." : "The doctor hasn't finished this request yet."}</p>
      )}
    </section>
  );
}

function ResultTable({ entry }: { entry: LabResultEntry }) {
  return (
    <div>
      <table className="w-full text-[13px]">
        <tbody>
          {entry.results.map((r) => (
            <tr key={r.testId} className="h-[36px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
              <td className="col-name w-[40%] pr-3 text-[#4A524E] dark:text-muted-foreground">{r.label}</td>
              <td className="font-medium text-[#141917] dark:text-foreground">{r.value || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {entry.comment ? <p className="mt-1.5 text-[13px]">{entry.comment}</p> : null}
      <p className="mt-1.5 text-[12px] text-[#767E7A]">
        {entry.correctsId ? `Correction by ${entry.enteredByName}` : `Entered by ${entry.enteredByName}`} · <span className="font-mono">{when.format(new Date(entry.enteredAt))}</span>
        {entry.correctionReason ? ` · ${entry.correctionReason}` : ""}
      </p>
    </div>
  );
}
