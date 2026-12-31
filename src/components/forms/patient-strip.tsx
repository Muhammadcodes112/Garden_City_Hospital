"use client";

import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { searchPatients, type PatientRow } from "@/lib/actions/patients";
import { formPatientStripAction } from "@/lib/actions/form-patient";
import { allergyState } from "@/lib/allergies";
import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { reportOffline } from "@/lib/offline/connectivity";
import { searchCachedPatients, touchPatient } from "@/lib/offline/store";
import type { PatientFields } from "@/components/lab/patient-picker";

/** What the strip knows beside the name. "unknown": no internet to look the allergies up. */
export type StripInfo = { state: "loading" | "known" | "unknown"; allergies: string; cover: string | null };

const hasPatient = (p: PatientFields) => Boolean(p.surname || p.firstNames || p.hospitalNumber);

/**
 * Step 62: the allergies and cover of the form's patient, looked up when the patient
 * changes. A patient typed on the form (not registered) has no allergies on file:
 * that is "not asked".
 */
export function usePatientStrip(patient: PatientFields): StripInfo {
  const connection = useConnection();
  const [info, setInfo] = useState<StripInfo & { id: string }>({ id: "", state: "loading", allergies: "", cover: null });
  const registered = Boolean(patient.hospitalNumber) && !patient.hospitalNumber.startsWith("DRAFT-");
  const online = connection === "online";

  useEffect(() => {
    if (!registered || !online) return;
    let live = true;
    formPatientStripAction(patient.id)
      .then((r) => live && setInfo({ id: patient.id, state: "known", allergies: r?.allergies ?? "", cover: r?.cover ?? null }))
      .catch(() => live && setInfo({ id: patient.id, state: "unknown", allergies: "", cover: null }));
    return () => {
      live = false;
    };
  }, [patient.id, registered, online]);

  if (!hasPatient(patient) || !registered) return { state: "known", allergies: "", cover: null };
  if (info.id === patient.id && info.state === "known") return info;
  return { state: online ? "loading" : "unknown", allergies: "", cover: null };
}

export function AllergyState({ info }: { info: StripInfo }) {
  const base = "inline-flex h-7 min-w-0 max-w-full items-center rounded-full px-3 text-[12px] font-semibold";
  if (info.state === "loading") return <span className={cn(base, "bg-[#EEF0EF] text-[#767E7A]")}>Checking allergies…</span>;
  if (info.state === "unknown") {
    return (
      <span className={cn(base, "bg-[#8A5A00]/10 text-[#8A5A00]")} title="With no internet the allergies on file can't be read. Ask the patient, or check the folder.">
        Allergies: no internet to check
      </span>
    );
  }
  const state = allergyState(info.allergies);
  if (state === "allergic") {
    return (
      <span className={cn(base, "bg-[#B12121]/10 text-[#B12121]")} title={`Allergic to ${info.allergies}`}>
        <span className="truncate">Allergic to {info.allergies}</span>
      </span>
    );
  }
  if (state === "none_known") return <span className={cn(base, "bg-[#EEF0EF] text-[#4A524E]")}>No known allergies</span>;
  return (
    <span className={cn(base, "bg-[#8A5A00]/10 text-[#8A5A00]")} title="Nobody has recorded asking. Ask the patient before prescribing.">
      Allergies not asked
    </span>
  );
}

const field = "h-[34px] rounded-[8px] border border-[#E3E6E4] bg-white px-2.5 text-[13px] outline-none focus:border-[#086639] disabled:bg-[#EEF0EF] disabled:text-[#A7AFAB] dark:bg-background";

/**
 * Step 62: one 46px row above both forms: avatar, name, "number · age · sex" in mono,
 * cover, and on the right the allergy state, always. With no patient yet, it is the
 * patient search (or, for someone not registered, their name typed in).
 */
export function PatientStrip({
  patient,
  info,
  onPatientChange,
  disabled,
}: {
  patient: PatientFields;
  info: StripInfo;
  onPatientChange: (p: PatientFields) => void;
  disabled: boolean;
}) {
  const staffId = useStaffId();
  const connection = useConnection();
  const fromPC = connection === "offline" && Boolean(staffId);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PatientRow[]>([]);
  const [active, setActive] = useState(0);
  const [typing, setTyping] = useState(false);
  const chosen = hasPatient(patient) && !typing;

  useEffect(() => {
    if (query.trim().length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      let rows: PatientRow[] = [];
      try {
        rows = fromPC ? await searchCachedPatients(staffId!, query) : await searchPatients(query);
      } catch {
        reportOffline();
        if (staffId) rows = await searchCachedPatients(staffId, query);
      }
      if (live) {
        setResults(rows.slice(0, 8));
        setActive(0);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, fromPC, staffId]);

  function pick(row: PatientRow) {
    const picked = { id: row.id, surname: row.surname, firstNames: row.firstNames, age: row.age ?? "", sex: row.sex ?? "", phone: row.phone ?? "", address: row.address ?? "", hospitalNumber: row.hospitalNumber };
    onPatientChange(picked);
    if (staffId) void touchPatient(staffId, picked);
    setQuery("");
    setResults([]);
    setTyping(false);
    // The search box goes away: carry on in the form's first field, not at the top of the page.
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-after-patient]")?.focus());
  }

  const shell = "flex h-[46px] items-center gap-3 rounded-[10px] border border-[#E3E6E4] bg-white px-3 dark:bg-card";

  if (chosen) {
    const name = `${patient.firstNames} ${patient.surname}`.trim() || "Unnamed patient";
    const initials = `${patient.firstNames[0] ?? ""}${patient.surname[0] ?? ""}`.toUpperCase() || "?";
    const meta = [patient.hospitalNumber, patient.age, patient.sex].filter(Boolean).join(" · ");
    return (
      <div className={shell}>
        <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#086639]/10 text-[12px] font-semibold text-[#086639]">{initials}</span>
        <span className="min-w-0 truncate text-[14px] font-semibold text-[#141917] dark:text-foreground">{name}</span>
        {meta ? <span className="shrink-0 font-mono text-[12px] text-[#4A524E]">{meta}</span> : null}
        {info.cover ? <span className="shrink-0 rounded-full bg-[#1A5FA8]/10 px-2 py-0.5 text-[11px] font-semibold text-[#1A5FA8]">{info.cover}</span> : null}
        {!disabled ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onPatientChange({ id: crypto.randomUUID(), surname: "", firstNames: "", age: "", sex: "", phone: "", address: "", hospitalNumber: "" })}
            className="shrink-0 text-[12px] font-medium text-[#767E7A] underline-offset-2 hover:text-[#141917] hover:underline"
          >
            Change
          </button>
        ) : null}
        <span className="ml-auto flex min-w-0 justify-end">
          <AllergyState info={info} />
        </span>
      </div>
    );
  }

  if (typing) {
    const set = (k: keyof PatientFields, v: string) => onPatientChange({ ...patient, [k]: v });
    return (
      <div className={shell}>
        <input aria-label="First name(s)" placeholder="First name(s)" value={patient.firstNames} onChange={(e) => set("firstNames", e.target.value)} disabled={disabled} autoFocus className={cn(field, "w-[180px]")} />
        <input aria-label="Surname" placeholder="Surname" value={patient.surname} onChange={(e) => set("surname", e.target.value)} disabled={disabled} className={cn(field, "w-[180px]")} />
        <input aria-label="Age" placeholder="Age" value={patient.age} onChange={(e) => set("age", e.target.value)} disabled={disabled} className={cn(field, "w-[64px]")} />
        <select aria-label="Sex" value={patient.sex} onChange={(e) => set("sex", e.target.value)} disabled={disabled} className={cn(field, "w-[84px]")}>
          <option value="">Sex</option>
          <option value="F">F</option>
          <option value="M">M</option>
        </select>
        <button type="button" onClick={() => setTyping(false)} className="text-[12px] font-medium text-[#767E7A] hover:text-[#141917]">
          Done
        </button>
        <span className="ml-auto flex min-w-0 justify-end">
          <AllergyState info={info} />
        </span>
      </div>
    );
  }

  const open = query.trim().length >= 2;
  return (
    <div className={cn(shell, "relative")}>
      <Search className="h-4 w-4 shrink-0 text-[#767E7A]" aria-hidden />
      <input
        aria-label="Find the patient"
        placeholder={fromPC ? "Find the patient (no internet: patients you saw recently on this PC)" : "Find the patient by name or hospital number"}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          if (e.target.value.trim().length < 2) setResults([]);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, Math.max(results.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && results[active]) {
            e.preventDefault();
            pick(results[active]!);
          } else if (e.key === "Escape") setQuery("");
        }}
        disabled={disabled}
        autoFocus={!disabled}
        className="h-[34px] min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[#767E7A]"
      />
      {query ? (
        <button type="button" tabIndex={-1} aria-label="Clear" onClick={() => setQuery("")} className="text-[#767E7A] hover:text-[#141917]">
          <X className="h-4 w-4" />
        </button>
      ) : null}
      {!disabled ? (
        <button type="button" tabIndex={-1} onClick={() => setTyping(true)} className="shrink-0 text-[12px] font-medium text-[#767E7A] underline-offset-2 hover:text-[#141917] hover:underline">
          Not registered? Type the name
        </button>
      ) : null}
      {open ? (
        <ul className="absolute left-0 right-0 top-[48px] z-40 max-h-[320px] overflow-y-auto rounded-[10px] border border-[#E3E6E4] bg-white py-1 shadow-lg dark:bg-popover">
          {results.length === 0 ? (
            <li className="px-3 py-2 text-[13px] text-[#767E7A]">No patient found.</li>
          ) : (
            results.map((r, i) => (
              <li key={r.id}>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(r);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={cn("flex h-[40px] w-full items-center gap-3 px-3 text-left text-[13px]", i === active && "bg-[#F7F8F7] dark:bg-muted")}
                >
                  <span className="min-w-0 truncate font-medium">
                    {r.firstNames} {r.surname}
                  </span>
                  <span className="ml-auto shrink-0 font-mono text-[12px] text-[#4A524E]">{[r.hospitalNumber, r.age, r.sex].filter(Boolean).join(" · ")}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
