"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { recordDose } from "@/lib/actions/medication-chart";
import { SLOT_HOURS } from "@/lib/ward-schedule";
import type { WardDose } from "@/lib/ward";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ATTENTION, BUTTON, Cell, Chip, Empty, MUTED, Name, PRIMARY, Panel, Row, Table } from "@/components/dashboard/dash-ui";

const at = (d: WardDose) => `${String(SLOT_HOURS[d.slot]).padStart(2, "0")}:00`;

/**
 * Step 41: today's doses for everyone on the ward, in time order, each
 * marked given or not given (with the reason) where it is. The same record
 * the prescription's medication chart keeps.
 */
export function MedicationRound({ doses, date }: { doses: WardDose[]; date: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [notGiven, setNotGiven] = useState<WardDose | null>(null);
  const [reason, setReason] = useState("");
  const sorted = [...doses].sort((a, b) => SLOT_HOURS[a.slot] - SLOT_HOURS[b.slot] || a.patientName.localeCompare(b.patientName));
  const open = sorted.filter((d) => d.state === "due" || d.state === "overdue").length;
  const overdue = sorted.filter((d) => d.state === "overdue").length;

  function save(d: WardDose, given: boolean, why?: string) {
    start(async () => {
      const res = await recordDose({ formRecordId: d.formRecordId, itemId: d.itemId, date, slot: d.slot, given, reason: why });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`${d.drug} for ${d.patientName}: ${given ? "given" : "not given"}`);
      setNotGiven(null);
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-[1400px] space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-[20px] font-bold tracking-tight text-[#141917] dark:text-foreground">Medication</h1>
        <p className={`text-[13px] ${MUTED}`}>
          {open ? `${open} due now` : "Nothing due now"}
          {overdue ? <span style={{ color: ATTENTION }}> · {overdue} overdue</span> : null}
        </p>
      </div>
      <Panel title="Today's doses" count={sorted.length}>
        {sorted.length === 0 ? (
          <Empty>No one on the ward has a dose scheduled today.</Empty>
        ) : (
          <Table
            maxHeight="calc(100vh - 230px)"
            head={[
              { label: "Time", width: "62px" },
              { label: "Bed", width: "14%" },
              { label: "Patient", width: "20%" },
              { label: "Drug" },
              { label: "Dose", width: "14%" },
              { label: "", width: "120px" },
              { label: "", width: "190px" },
            ]}
          >
            {sorted.map((d) => (
              <Row key={`${d.formRecordId}-${d.itemId}-${d.slot}`} tint={d.state === "overdue" ? "attention" : undefined}>
                <Cell mono>
                  <span style={d.state === "overdue" ? { color: ATTENTION } : undefined}>{at(d)}</span>
                </Cell>
                <Cell muted title={d.bed ? `${d.ward} · ${d.bed}` : d.ward}>
                  {d.bed ? `${d.ward} · ${d.bed}` : d.ward}
                </Cell>
                <Cell>
                  <Name>{d.patientName}</Name>
                </Cell>
                <Cell title={d.drug} className="font-medium">
                  {d.drug}
                </Cell>
                <Cell muted title={d.directions}>
                  {d.directions || "—"}
                </Cell>
                <Cell title={d.reason ?? d.recordedByName ?? undefined}>
                  {d.state === "given" ? (
                    <Chip tone="green">Given</Chip>
                  ) : d.state === "not_given" ? (
                    <Chip>Not given</Chip>
                  ) : d.state === "overdue" ? (
                    <Chip tone="attention">Overdue</Chip>
                  ) : d.state === "due" ? (
                    <Chip tone="attention">Due</Chip>
                  ) : (
                    <span className={MUTED}>Later</span>
                  )}
                </Cell>
                <Cell align="right">
                  {d.state === "given" || d.state === "not_given" ? (
                    <span className={`text-[12px] ${MUTED}`}>{d.recordedByName}</span>
                  ) : (
                    <span className="inline-flex gap-1.5">
                      <button type="button" className={BUTTON} disabled={pending} onClick={() => save(d, true)}>
                        Given
                      </button>
                      <button
                        type="button"
                        className={BUTTON}
                        disabled={pending}
                        onClick={() => {
                          setReason("");
                          setNotGiven(d);
                        }}
                      >
                        Not given
                      </button>
                    </span>
                  )}
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Panel>

      <Dialog open={Boolean(notGiven)} onOpenChange={(o) => !o && setNotGiven(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Dose not given</DialogTitle>
            <DialogDescription>{notGiven ? `${notGiven.drug} for ${notGiven.patientName} at ${at(notGiven)}. Say why.` : ""}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (notGiven && reason.trim()) save(notGiven, false, reason.trim());
            }}
          >
            <Label htmlFor="ng-reason">Reason</Label>
            <Input id="ng-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Patient vomiting, nil by mouth" />
            <DialogFooter className="mt-4">
              <button type="button" className={BUTTON} onClick={() => setNotGiven(null)}>
                Cancel
              </button>
              <button type="submit" className={PRIMARY} disabled={pending || !reason.trim()}>
                Save
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
