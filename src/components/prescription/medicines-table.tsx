"use client";

import { useId, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { DRUG_FORM_LABELS, type DrugForm } from "@/lib/formulary";
import { closestDrugs, searchCatalogue, type CatalogueDrug } from "@/lib/drug-search";
import { FREQUENCIES, RX_ROUTES, daysToDuration, durationDays, frequencyCode, suggestQuantity, type PrescriptionItem } from "@/lib/validators/prescription";

/** The prescription's dosage form for each formulary form (IV ones are injections given IV). */
const PICKER_DOSAGE_FORM: Record<DrugForm, string> = {
  tablet: "tablet",
  capsule: "capsule",
  syrup: "syrup",
  suspension: "suspension",
  injection: "injection",
  iv_antibiotic: "injection",
  iv_fluid: "other",
};

export const blankItem = (id = crypto.randomUUID()): PrescriptionItem => ({
  id,
  drugName: "",
  strength: "",
  dosageForm: "tablet",
  dose: "",
  route: "Oral",
  frequency: "",
  duration: "",
  quantity: "",
  unitPrice: 0,
  instructions: "",
});

/** A row the doctor hasn't written in (the route and form defaults don't count). */
export const isBlankItem = (i: PrescriptionItem) => !i.drugName.trim() && !i.dose.trim() && !i.frequency.trim() && !i.duration.trim() && !i.quantity.trim();

// Borderless until hovered or focused, so the table reads as a list (Step 62).
const cell = "h-8 w-full min-w-0 rounded-[6px] border border-transparent bg-transparent px-2 text-[13px] text-[#141917] outline-none hover:border-[#E3E6E4] focus:border-[#086639] focus:bg-white disabled:text-[#4A524E] disabled:hover:border-transparent dark:text-foreground dark:focus:bg-background";

/**
 * Step 62: the medicines as table rows, one 40px row each, always one empty row at
 * the end. Tab moves across the row and onto the next; Enter goes to the empty row
 * (a new medicine). The drug field searches the formulary; Enter or Tab takes the
 * highlighted drug.
 */
export function MedicinesTable({
  items,
  onChange,
  catalogue,
  conflicts,
  readOnly,
}: {
  items: PrescriptionItem[];
  onChange: (items: PrescriptionItem[]) => void;
  catalogue: CatalogueDrug[];
  /** Drug names the patient's allergies rule out. */
  conflicts: Set<string>;
  readOnly: boolean;
}) {
  const [blankId, setBlankId] = useState(() => crypto.randomUUID());
  const body = useRef<HTMLTableSectionElement>(null);
  const last = items[items.length - 1];
  const rows = readOnly || (last && isBlankItem(last)) ? items : [...items, blankItem(blankId)];

  function update(index: number, patch: Partial<PrescriptionItem>) {
    if (index >= items.length) {
      onChange([...items, { ...blankItem(blankId), ...patch }]);
      setBlankId(crypto.randomUUID());
      return;
    }
    onChange(items.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  }

  function focusEmptyRow() {
    const inputs = body.current?.querySelectorAll<HTMLInputElement>("input[data-drug]");
    inputs?.[inputs.length - 1]?.focus();
  }

  return (
    <table className="w-full table-fixed text-[13px]">
      <colgroup>
        <col className="w-[30px]" />
        <col />
        <col className="w-[108px]" />
        <col className="w-[92px]" />
        <col className="w-[96px]" />
        <col className="w-[72px]" />
        <col className="w-[72px]" />
        <col className="w-[34px]" />
      </colgroup>
      <thead>
        <tr className="h-[30px] border-b border-[#EEF0EF] text-left text-[11px] font-semibold uppercase tracking-[0.04em] text-[#767E7A]">
          <th className="pl-3 font-semibold">#</th>
          <th className="px-2 font-semibold">Drug</th>
          <th className="px-2 font-semibold">Dose</th>
          <th className="px-2 font-semibold">Frequency</th>
          <th className="px-2 font-semibold">Route</th>
          <th className="px-2 font-semibold">Days</th>
          <th className="px-2 font-semibold">Qty</th>
          <th aria-label="Remove" />
        </tr>
      </thead>
      <tbody
        ref={body}
        onKeyDown={(e) => {
          // Enter: a new medicine, in the empty row. Handled first by the drug list and the Qty suggestion.
          if (e.key !== "Enter" || e.defaultPrevented || readOnly) return;
          const t = e.target as HTMLElement;
          if (t.tagName !== "INPUT" && t.tagName !== "SELECT") return;
          e.preventDefault();
          focusEmptyRow();
        }}
      >
        {rows.map((item, index) => {
          const virtual = index >= items.length;
          const conflict = conflicts.has(item.drugName.trim());
          const suggestion = item.quantity ? "" : suggestQuantity(item);
          const freq = frequencyCode(item.frequency);
          const routeMatch = RX_ROUTES.find((r) => r.toLowerCase() === item.route.trim().toLowerCase());
          return (
            <tr key={item.id ?? index} className={cn("h-10 border-b border-[#EEF0EF] last:border-b-0", conflict && "bg-[#B12121]/[0.04]")}>
              <td className="pl-3 font-mono text-[12px] text-[#A7AFAB]">{virtual ? "" : index + 1}</td>
              <td className="px-1">
                <DrugCell
                  item={item}
                  catalogue={catalogue}
                  conflict={conflict}
                  disabled={readOnly}
                  onType={(drugName) => update(index, { drugName, inventoryItemId: undefined })}
                  onPick={(d) =>
                    update(index, {
                      inventoryItemId: d.id,
                      drugName: d.name,
                      strength: d.strength || "",
                      dosageForm: d.form ? PICKER_DOSAGE_FORM[d.form] : item.dosageForm,
                      route: d.form === "iv_antibiotic" || d.form === "iv_fluid" ? "IV" : d.form === "injection" ? item.route : "Oral",
                      frequency: d.defaultFrequency ? frequencyCode(d.defaultFrequency) : item.frequency,
                      duration: d.defaultDuration || item.duration,
                      unitPrice: d.unitPrice,
                    })
                  }
                />
              </td>
              <td className="px-1">
                <input aria-label={`Dose, medicine ${index + 1}`} value={item.dose} onChange={(e) => update(index, { dose: e.target.value })} disabled={readOnly} placeholder={virtual ? "" : "Dose"} className={cell} />
              </td>
              <td className="px-1">
                <select aria-label={`Frequency, medicine ${index + 1}`} value={FREQUENCIES.includes(freq as never) ? freq : item.frequency} onChange={(e) => update(index, { frequency: e.target.value })} disabled={readOnly} className={cn(cell, "px-1", !item.frequency && "text-[#A7AFAB]")}>
                  <option value="">—</option>
                  {FREQUENCIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                  {item.frequency && !FREQUENCIES.includes(freq as never) ? <option value={item.frequency}>{item.frequency}</option> : null}
                </select>
              </td>
              <td className="px-1">
                <select aria-label={`Route, medicine ${index + 1}`} value={routeMatch ?? item.route} onChange={(e) => update(index, { route: e.target.value })} disabled={readOnly} className={cn(cell, "px-1")}>
                  {RX_ROUTES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                  {item.route && !routeMatch ? <option value={item.route}>{item.route}</option> : null}
                </select>
              </td>
              <td className="px-1">
                <input aria-label={`Days, medicine ${index + 1}`} inputMode="numeric" value={durationDays(item.duration)} onChange={(e) => update(index, { duration: daysToDuration(e.target.value) })} disabled={readOnly} className={cn(cell, "tabular-nums")} />
              </td>
              <td className="px-1">
                <input
                  aria-label={`Quantity, medicine ${index + 1}`}
                  inputMode="numeric"
                  value={item.quantity}
                  placeholder={suggestion}
                  title={suggestion ? `Suggested: ${suggestion} (dose × frequency × days). Press Enter to accept, or type your own.` : undefined}
                  onChange={(e) => update(index, { quantity: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && suggestion) {
                      e.preventDefault();
                      update(index, { quantity: suggestion });
                    }
                  }}
                  disabled={readOnly}
                  className={cn(cell, "tabular-nums placeholder:text-[#A7AFAB]")}
                />
              </td>
              <td className="text-center">
                {!readOnly && !virtual ? (
                  <button type="button" tabIndex={-1} aria-label={`Remove medicine ${index + 1}`} onClick={() => onChange(items.filter((_, i) => i !== index))} className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[#A7AFAB] hover:bg-[#B12121]/10 hover:text-[#B12121]">
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function DrugCell({
  item,
  catalogue,
  conflict,
  disabled,
  onType,
  onPick,
}: {
  item: PrescriptionItem;
  catalogue: CatalogueDrug[];
  conflict: boolean;
  disabled: boolean;
  onType: (v: string) => void;
  onPick: (d: CatalogueDrug) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const query = item.drugName.trim();
  // A name that starts with the first word typed comes first: "amox 500" is Amoxicillin, not IV Amoxicillin.
  const matches = useMemo(() => {
    if (!query) return [];
    const first = query.toLowerCase().split(/\s+/)[0]!;
    const found = searchCatalogue(query, catalogue);
    return [...found.filter((d) => d.name.toLowerCase().startsWith(first)), ...found.filter((d) => !d.name.toLowerCase().startsWith(first))].slice(0, 8);
  }, [query, catalogue]);
  const suggestions = useMemo(() => (query && matches.length === 0 ? closestDrugs(query, catalogue).slice(0, 5) : []), [query, matches.length, catalogue]);
  const list = matches.length ? matches : suggestions;
  const chosen = Boolean(item.inventoryItemId);
  const showList = open && !disabled && !chosen && list.length > 0;

  function pick(d: CatalogueDrug) {
    onPick(d);
    setOpen(false);
    setActive(-1);
  }

  return (
    <div className="relative flex items-center">
      <input
        data-drug
        aria-label="Drug"
        aria-expanded={showList}
        aria-controls={listId}
        role="combobox"
        aria-autocomplete="list"
        value={item.drugName}
        placeholder={disabled ? "" : "Search the formulary…"}
        onChange={(e) => {
          onType(e.target.value);
          setOpen(true);
          // The top formulary match is highlighted: Enter or Tab takes it, Esc keeps what was typed.
          // A near-miss ("did you mean") is never taken without the arrow keys.
          const q = e.target.value.trim();
          setActive(q && searchCatalogue(q, catalogue).length ? 0 : -1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!showList) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, list.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, -1));
          } else if ((e.key === "Enter" || e.key === "Tab") && active >= 0 && list[active]) {
            if (e.key === "Enter") e.preventDefault();
            pick(list[active]!);
          } else if (e.key === "Escape") {
            setOpen(false);
            setActive(-1);
          }
        }}
        disabled={disabled}
        autoComplete="off"
        className={cn(cell, "pr-1", conflict && "font-semibold text-[#B12121]")}
      />
      {item.strength && chosen ? <span className="pointer-events-none shrink-0 pl-1 pr-1 text-[11px] text-[#767E7A]">{item.strength}</span> : null}
      {conflict ? (
        <span className="shrink-0 rounded-full bg-[#B12121]/10 px-1.5 text-[10px] font-semibold uppercase text-[#B12121]" title="The patient's recorded allergies rule this drug out">
          Allergy
        </span>
      ) : null}
      {showList ? (
        <ul id={listId} role="listbox" className="absolute left-0 top-[36px] z-40 w-[min(420px,100%)] min-w-[280px] overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-white py-1 shadow-lg dark:bg-popover">
          {matches.length === 0 ? <li className="px-3 py-1.5 text-[12px] text-[#767E7A]">Not in the formulary. Did you mean:</li> : null}
          {list.map((d, i) => (
            <li key={d.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(d);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn("flex h-9 w-full items-center gap-2 px-3 text-left", i === active && "bg-[#F7F8F7] dark:bg-muted")}
              >
                <span className="min-w-0 truncate text-[13px] font-medium">{d.name}</span>
                <span className="ml-auto shrink-0 text-[11px] text-[#767E7A]">{[d.strength, d.form ? DRUG_FORM_LABELS[d.form] : ""].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
          <li className="border-t border-[#EEF0EF] px-3 py-1.5 text-[11px] text-[#767E7A]">Enter or Tab takes the highlighted drug · Esc keeps what you typed (prescribed as written)</li>
        </ul>
      ) : null}
    </div>
  );
}
