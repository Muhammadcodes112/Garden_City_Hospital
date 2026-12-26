"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { recordVitals } from "@/lib/actions/vitals";
import { isFebrile } from "@/lib/ward-schedule";
import type { WardPatient } from "@/lib/ward";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BUTTON, Cell, Empty, MUTED, Name, OVERDUE, PRIMARY, Panel, Row, Table } from "@/components/dashboard/dash-ui";

const EMPTY = { bloodPressure: "", pulse: "", temperature: "", spo2: "", notes: "" };

function when(iso: string): string {
  const d = new Date(iso);
  const t = d.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });
  const day = d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  return day === today ? t : `${day.slice(8, 10)}/${day.slice(5, 7)} ${t}`;
}

/** Step 41: everyone on the ward with their last observations, and a Record button on each. */
export function VitalsBoard({ ward, dueHours }: { ward: WardPatient[]; dueHours: number }) {
  const router = useRouter();
  const [recording, setRecording] = useState<WardPatient | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [pending, start] = useTransition();
  const overdue = ward.filter((w) => w.obsOverdue).length;

  function open(w: WardPatient) {
    setForm(EMPTY);
    setRecording(w);
  }

  function save() {
    if (!recording) return;
    start(async () => {
      const res = await recordVitals({ patientId: recording.patientId, ...form });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`Vitals recorded for ${recording.patientName}`);
      setRecording(null);
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-[1400px] space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-[20px] font-bold tracking-tight text-[#141917] dark:text-foreground">Vitals</h1>
        <p className={`text-[13px] ${MUTED}`}>
          {overdue ? <span style={{ color: OVERDUE }}>{overdue} overdue</span> : "All up to date"} · overdue after {dueHours} hours
        </p>
      </div>
      <Panel title="On the ward" count={ward.length}>
        {ward.length === 0 ? (
          <Empty>No one is on the ward.</Empty>
        ) : (
          <Table
            maxHeight="calc(100vh - 230px)"
            head={[
              { label: "Bed", width: "16%" },
              { label: "Patient" },
              { label: "Hospital no", width: "118px" },
              { label: "Last obs", width: "100px" },
              { label: "Temp", align: "right", width: "66px" },
              { label: "Pulse", align: "right", width: "62px" },
              { label: "BP", align: "right", width: "80px" },
              { label: "SpO₂", align: "right", width: "62px" },
              { label: "", width: "98px" },
            ]}
          >
            {ward.map((w) => (
              <Row key={w.admissionId} tint={w.obsOverdue ? "overdue" : undefined}>
                <Cell title={w.bed ? `${w.ward} · ${w.bed}` : w.ward}>{w.bed ? `${w.ward} · ${w.bed}` : w.ward}</Cell>
                <Cell>
                  <Name>{w.patientName}</Name>
                </Cell>
                <Cell mono>{w.hospitalNo}</Cell>
                <Cell mono muted={!w.obsOverdue}>
                  {w.lastObservedAt ? when(w.lastObservedAt) : <span className="font-sans font-medium" style={{ color: OVERDUE }}>None yet</span>}
                </Cell>
                <Cell align="right">
                  <span className={isFebrile(w.temperature) ? "font-semibold" : undefined} style={isFebrile(w.temperature) ? { color: OVERDUE } : undefined}>
                    {w.temperature ? `${w.temperature}°` : "—"}
                  </span>
                </Cell>
                <Cell align="right">{w.pulse ?? "—"}</Cell>
                <Cell align="right">{w.bloodPressure ?? "—"}</Cell>
                <Cell align="right">{w.spo2 !== null ? `${w.spo2}%` : "—"}</Cell>
                <Cell align="right">
                  <button type="button" className={BUTTON} onClick={() => open(w)}>
                    Record
                  </button>
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Panel>

      <Dialog open={Boolean(recording)} onOpenChange={(o) => !o && setRecording(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Record vitals</DialogTitle>
            <DialogDescription>{recording ? `${recording.patientName}, ${recording.bed ? `${recording.ward} · ${recording.bed}` : recording.ward}. Enter what you took; leave the rest blank.` : ""}</DialogDescription>
          </DialogHeader>
          <form
            className="grid grid-cols-2 gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {(
              [
                ["temperature", "Temperature (°C)", "37.2"],
                ["bloodPressure", "Blood pressure", "120/80"],
                ["pulse", "Pulse (bpm)", "78"],
                ["spo2", "SpO₂ (%)", "98"],
              ] as const
            ).map(([key, label, ph]) => (
              <div key={key}>
                <Label htmlFor={`v-${key}`}>{label}</Label>
                <Input id={`v-${key}`} inputMode="decimal" placeholder={ph} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
              </div>
            ))}
            <div className="col-span-2">
              <Label htmlFor="v-notes">Note</Label>
              <Input id="v-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
            <DialogFooter className="col-span-2">
              <button type="button" className={BUTTON} onClick={() => setRecording(null)}>
                Cancel
              </button>
              <button type="submit" className={PRIMARY} disabled={pending}>
                {pending ? "Saving…" : "Save vitals"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
