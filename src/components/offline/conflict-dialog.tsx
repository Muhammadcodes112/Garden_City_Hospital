"use client";

import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { FormPayload, ServerCopy } from "@/lib/offline/store";
import { cn } from "@/lib/utils";

const PATIENT_LABELS: Record<string, string> = {
  surname: "Surname",
  firstNames: "First names",
  age: "Age",
  sex: "Sex",
  phone: "Phone",
  address: "Address",
  hospitalNumber: "Hospital number",
};

const human = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

/** A field's value in a few words, whatever its shape. */
function describe(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return "—";
    return v
      .map((item) => {
        if (typeof item !== "object" || item === null) return String(item);
        const o = item as Record<string, unknown>;
        return String(o.name ?? o.drug ?? o.drugName ?? o.label ?? o.test ?? Object.values(o).find((x) => typeof x === "string" && x) ?? "item");
      })
      .join(", ");
  }
  const o = v as Record<string, unknown>;
  if ("mode" in o && "data" in o) return o.data ? "Signed" : "—";
  return Object.entries(o)
    .filter(([, x]) => x !== "" && x !== null && x !== undefined)
    .map(([k, x]) => `${human(k)}: ${describe(x)}`)
    .join("; ") || "—";
}

type Row = { id: string; label: string; mine: unknown; theirs: unknown; where: "patient" | "data"; key: string };

/**
 * Step 54 G: this PC's version and the online one, side by side; only the
 * fields that differ. Keep mine, keep theirs, or pick field by field. The
 * server logs the conflict when it is found and the choice when it is made.
 */
export function ConflictDialog({
  open,
  onOpenChange,
  mine,
  theirs,
  onResolve,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mine: FormPayload;
  theirs: ServerCopy;
  onResolve: (resolution: "mine" | "theirs" | "merge", payload: FormPayload) => Promise<void>;
}) {
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
    for (const key of Object.keys(PATIENT_LABELS)) {
      const a = (mine.patient as Record<string, unknown>)[key];
      const b = (theirs.patient as Record<string, unknown>)[key];
      if (!same(a, b)) out.push({ id: `p.${key}`, label: PATIENT_LABELS[key]!, mine: a, theirs: b, where: "patient", key });
    }
    for (const key of [...new Set([...Object.keys(mine.data), ...Object.keys(theirs.data ?? {})])]) {
      const a = mine.data[key];
      const b = (theirs.data ?? {})[key];
      if (!same(a, b)) out.push({ id: `d.${key}`, label: human(key), mine: a, theirs: b, where: "data", key });
    }
    return out;
  }, [mine, theirs]);

  const [pick, setPick] = useState<Record<string, "mine" | "theirs">>({});
  const [busy, setBusy] = useState(false);
  const choice = (id: string) => pick[id] ?? "mine";

  async function finish(resolution: "mine" | "theirs" | "merge") {
    setBusy(true);
    try {
      let payload: FormPayload;
      if (resolution === "mine") payload = { patient: { ...mine.patient }, data: { ...mine.data } };
      else if (resolution === "theirs") payload = { patient: { ...theirs.patient }, data: { ...theirs.data } };
      else {
        payload = { patient: { ...mine.patient }, data: { ...mine.data } };
        for (const r of rows) {
          if (choice(r.id) !== "theirs") continue;
          if (r.where === "patient") (payload.patient as Record<string, unknown>)[r.key] = r.theirs;
          else payload.data[r.key] = r.theirs;
        }
      }
      // The patient stays the one online unless this PC's version chose another.
      if (resolution === "theirs") payload.patient.id = theirs.patient.id;
      await onResolve(resolution, payload);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  const when = new Date(theirs.updatedAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Changed online while you worked</DialogTitle>
          <DialogDescription>
            {theirs.updatedBy ?? "Someone"} saved this form online at <span className="font-mono">{when}</span>. Nothing has been overwritten. Choose what to keep for each
            field that differs.
          </DialogDescription>
        </DialogHeader>

        {rows.length === 0 ? (
          <p className="text-[13px] text-[#4A524E]">The two versions match. Keep either.</p>
        ) : (
          <table className="w-full table-fixed border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-[#E3E6E4] text-left text-[12px] text-[#767E7A]">
                <th className="w-[22%] py-2 pr-2 font-medium">Field</th>
                <th className="py-2 pr-2 font-medium">Yours (this PC)</th>
                <th className="py-2 font-medium">Online</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-[#EEF0EF] align-top">
                  <td className="py-2 pr-2 font-medium text-[#141917]">{r.label}</td>
                  {(["mine", "theirs"] as const).map((side) => (
                    <td key={side} className={cn("py-1.5", side === "mine" && "pr-2")}>
                      <button
                        type="button"
                        aria-pressed={choice(r.id) === side}
                        onClick={() => setPick((p) => ({ ...p, [r.id]: side }))}
                        className={cn(
                          "w-full rounded-[10px] border px-2.5 py-1.5 text-left break-words",
                          choice(r.id) === side ? "border-[#086639] bg-[#E6F1EA] text-[#053B22]" : "border-[#E3E6E4] bg-white text-[#4A524E] hover:bg-[#F7F8F7]",
                        )}
                      >
                        {describe(side === "mine" ? r.mine : r.theirs)}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void finish("theirs")}>
            Keep online version
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void finish("mine")}>
            Keep mine
          </Button>
          <Button type="button" disabled={busy || rows.length === 0} onClick={() => void finish("merge")}>
            {busy ? "Saving…" : "Keep my choices"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
