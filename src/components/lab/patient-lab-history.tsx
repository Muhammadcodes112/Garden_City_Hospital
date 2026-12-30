"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { LabHistoryItem } from "@/lib/lab/labels";

const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric" });

/** Step 59: a patient's earlier lab requests and their results, as the lab sees them (from the patient API's labHistory). */
export function PatientLabHistory({ patientId }: { patientId: string }) {
  const [items, setItems] = useState<LabHistoryItem[] | null>(null);
  const [loadedFor, setLoadedFor] = useState(patientId);
  if (loadedFor !== patientId) {
    setLoadedFor(patientId);
    setItems(null);
  }

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/patients/${patientId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { patient?: { id?: string }; labHistory?: LabHistoryItem[] }) => {
        // Step 56: shown only if the answer is this patient's.
        if (!cancelled) setItems(d.patient?.id === patientId ? (d.labHistory ?? []) : []);
      })
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  return (
    <div className="space-y-2">
      <span className="text-[13px] font-semibold text-[#141917] dark:text-foreground">Lab history</span>
      {items === null ? (
        <p className="text-[12px] text-[#767E7A]">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-[12px] text-[#767E7A]">No earlier lab requests.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((it) => {
            const current = it.results.find((r) => r.current);
            return (
              <li key={it.id} className="rounded-[10px] border border-[#EEF0EF] p-2.5 dark:border-border">
                <div className="flex items-center justify-between gap-2">
                  <Link href={`/lab?recordId=${it.id}`} className="truncate text-[13px] font-medium text-[#141917] hover:underline dark:text-foreground" title={it.tests.join(", ")}>
                    {it.tests.join(", ")}
                  </Link>
                  <span className="shrink-0 font-mono text-[11px] text-[#767E7A]">{when.format(new Date(it.raisedAt))}</span>
                </div>
                <p className="truncate text-[12px] text-[#767E7A]">
                  {it.requestedBy}
                  {it.indication ? ` · ${it.indication}` : ""}
                </p>
                {current ? (
                  <ul className="mt-1 text-[12px]">
                    {current.results.map((r) => (
                      <li key={r.testId} className="flex justify-between gap-3">
                        <span className="truncate text-[#4A524E] dark:text-muted-foreground">{r.label}</span>
                        <span className="shrink-0 font-medium">{r.value || "—"}</span>
                      </li>
                    ))}
                    {current.correctsId ? <li className="text-[11px] text-[#8A5A00]">Corrected: {current.correctionReason}</li> : null}
                  </ul>
                ) : (
                  <p className="mt-1 text-[12px] text-[#8A5A00]">No results yet</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
