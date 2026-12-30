"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LAB_UI_SECTIONS } from "@/lib/lab-tests/catalog";
import { raiseWalkInLabRequestAction } from "@/lib/actions/lab";
import { RAISED_BY_LAB } from "@/lib/lab/labels";

type Found = { id: string; surname: string; firstNames: string; hospitalNumber: string; age?: string; sex?: string };

/**
 * Step 59: a patient who walks in asking for a test, with no doctor's request.
 * The request is saved as raised by the laboratory, on the record and the
 * printout. The patient must already be registered (reception does that).
 */
export function WalkInRequestButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [patient, setPatient] = useState<Found | null>(null);
  const [tests, setTests] = useState<string[]>([]);
  const [indication, setIndication] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (patient || q.trim().length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/patients?q=${encodeURIComponent(q.trim())}&limit=8&status=all`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Found[] }) => setFound((d.items ?? []).filter((p) => !p.hospitalNumber.startsWith("DRAFT-"))))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, patient]);

  function reset() {
    setQ("");
    setFound([]);
    setPatient(null);
    setTests([]);
    setIndication("");
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        New walk-in request
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent className="dialog max-w-2xl">
          <DialogHeader>
            <DialogTitle>Walk-in lab request</DialogTitle>
            <DialogDescription>For a patient asking for a test without a doctor&apos;s request. It is marked &ldquo;{RAISED_BY_LAB}&rdquo;.</DialogDescription>
          </DialogHeader>
          <div className="dialog-body space-y-4">
            <div>
              <Label htmlFor="walkin-patient">Patient</Label>
              {patient ? (
                <div className="mt-1 flex items-center justify-between gap-3 rounded-[10px] border border-[#E3E6E4] px-3 py-2 text-[13px] dark:border-border">
                  <span>
                    <span className="font-medium">
                      {patient.firstNames} {patient.surname}
                    </span>{" "}
                    <span className="font-mono text-[12px] text-[#767E7A]">{patient.hospitalNumber}</span>
                  </span>
                  <button type="button" className="text-[12px] font-medium text-[#086639] hover:underline" onClick={() => setPatient(null)}>
                    Change
                  </button>
                </div>
              ) : (
                <>
                  <Input id="walkin-patient" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or hospital number" autoComplete="off" />
                  {q.trim().length >= 2 ? (
                    <ul className="mt-1 max-h-40 overflow-y-auto rounded-[10px] border border-[#E3E6E4] dark:border-border">
                      {found.length === 0 ? (
                        <li className="px-3 py-2 text-[12px] text-[#767E7A]">No registered patient found. Reception registers new patients first.</li>
                      ) : (
                        found.map((p) => (
                          <li key={p.id}>
                            <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-[#F4F7F5] dark:hover:bg-muted" onClick={() => setPatient(p)}>
                              <span className="truncate">
                                {p.firstNames} {p.surname}
                              </span>
                              <span className="shrink-0 font-mono text-[12px] text-[#767E7A]">{p.hospitalNumber}</span>
                            </button>
                          </li>
                        ))
                      )}
                    </ul>
                  ) : null}
                </>
              )}
            </div>
            <div>
              <Label htmlFor="walkin-indication">Clinical indication</Label>
              <Input id="walkin-indication" value={indication} onChange={(e) => setIndication(e.target.value)} placeholder="Why the test is wanted, in the patient's words" />
            </div>
            <div>
              <p className="text-[13px] font-medium">Tests ({tests.length})</p>
              <div className="mt-1 grid gap-3 sm:grid-cols-2">
                {LAB_UI_SECTIONS.map((s) => {
                  const all = [...s.tests, ...(s.subsections ?? []).flatMap((x) => x.tests)];
                  return (
                    <fieldset key={s.id} className="rounded-[10px] border border-[#EEF0EF] p-2.5 dark:border-border">
                      <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">{s.title}</legend>
                      {all.map((t) => (
                        <label key={t.id} className="flex items-center gap-2 py-0.5 text-[13px]">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[#086639]"
                            checked={tests.includes(t.id)}
                            onChange={() => setTests((ts) => (ts.includes(t.id) ? ts.filter((x) => x !== t.id) : [...ts, t.id]))}
                          />
                          {t.label}
                        </label>
                      ))}
                    </fieldset>
                  );
                })}
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy || !patient || !tests.length || !indication.trim()}
              onClick={async () => {
                if (!patient) return;
                setBusy(true);
                try {
                  const res = await raiseWalkInLabRequestAction({ patientId: patient.id, testIds: tests, indication });
                  if (!res.success) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success("Request raised: it's in Waiting");
                  setOpen(false);
                  reset();
                  router.refresh();
                } catch {
                  toast.error("No answer from the server: nothing was raised");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Raise request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
