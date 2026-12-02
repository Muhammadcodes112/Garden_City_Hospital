"use client";

import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { DRUG_FORM_LABELS } from "@/lib/formulary";
import { closestDrugs, groupCatalogue, searchCatalogue, type CatalogueDrug } from "@/lib/drug-search";

const HEADING = "sticky top-0 z-10 border-b border-border bg-muted px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground";

/**
 * The prescription drug picker (Step 28). Empty, it lists the formulary by
 * form (tablets & capsules, syrups, …) then "Other drugs". Typing searches the
 * whole catalogue. A name that matches nothing is never corrected: the closest
 * catalogue drugs are offered and the doctor chooses, or keeps what they typed.
 */
export function DrugPicker({
  value,
  selectedId,
  onType,
  onSelect,
  disabled,
}: {
  value: string;
  /** The catalogue drug this line was chosen from, if any. */
  selectedId?: string;
  onType: (val: string) => void;
  onSelect: (drug: CatalogueDrug) => void;
  disabled: boolean;
}) {
  const [catalogue, setCatalogue] = useState<CatalogueDrug[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/inventory")
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data) => {
        if (active && data.items) setCatalogue(data.items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const query = value.trim();

  const grouped = useMemo(() => groupCatalogue(catalogue), [catalogue]);
  const matches = useMemo(() => searchCatalogue(query, catalogue), [query, catalogue]);

  // Chosen from the catalogue (and not edited since): nothing to resolve.
  const chosen = Boolean(selectedId) && catalogue.some((d) => d.id === selectedId && d.name === value);
  const exact = matches.some((d) => d.name.toLowerCase() === query.toLowerCase());
  const suggestions = query && matches.length === 0 ? closestDrugs(query, catalogue) : [];

  function pick(d: CatalogueDrug) {
    onSelect(d);
    setOpen(false);
  }

  const row = (d: CatalogueDrug) => (
    <li key={d.id}>
      <button
        type="button"
        onMouseDown={(e) => {
          e.preventDefault();
          pick(d);
        }}
        className={cn(
          "flex h-[44px] w-full items-center gap-2 border-b border-border/40 px-3 text-left hover:bg-accent hover:text-accent-foreground",
          d.id === selectedId && "bg-muted",
        )}
      >
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-xs font-bold text-foreground">{d.name}</span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {d.strength ? <span className="font-semibold text-emerald-700 dark:text-emerald-400">{d.strength}</span> : null}
            {d.strength && d.form ? " · " : null}
            {d.form ? DRUG_FORM_LABELS[d.form] : null}
          </span>
        </span>
        <span className="shrink-0 text-[11px] font-semibold tabular-nums text-muted-foreground">
          {d.unitPrice > 0 ? `₦${d.unitPrice.toLocaleString("en-NG")}` : "No price yet"}
        </span>
      </button>
    </li>
  );

  return (
    <div className="relative">
      <Input
        value={value}
        onChange={(e) => {
          onType(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 200)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        placeholder="Search drug by generic or brand name…"
        disabled={disabled}
        className="h-9 text-xs"
        aria-label="Drug name"
        autoComplete="off"
      />
      {query && !chosen && !open ? (
        <p className="mt-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400">Not chosen from the catalogue: prescribed as typed.</p>
      ) : null}
      {open && !disabled && catalogue.length > 0 ? (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg">
          {!query ? (
            grouped.map((g) => (
              <section key={g.label} aria-label={g.label}>
                <h4 className={HEADING}>{g.label}</h4>
                <ul>{g.items.map(row)}</ul>
              </section>
            ))
          ) : matches.length > 0 ? (
            <>
              <ul>{matches.map(row)}</ul>
              {!exact && !chosen ? <KeepAsTyped value={query} onKeep={() => setOpen(false)} /> : null}
            </>
          ) : (
            <>
              <p className="px-3 py-2 text-xs text-foreground">
                <b>&ldquo;{query}&rdquo;</b> isn&apos;t in the catalogue.{suggestions.length ? " Did you mean one of these? Choose one:" : ""}
              </p>
              {suggestions.length ? <ul>{suggestions.map(row)}</ul> : null}
              <KeepAsTyped value={query} onKeep={() => setOpen(false)} />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function KeepAsTyped({ value, onKeep }: { value: string; onKeep: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault();
        onKeep();
      }}
      className="flex h-[44px] w-full items-center border-t border-border px-3 text-left text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-accent-foreground"
    >
      Keep &ldquo;{value}&rdquo; as written (not in the catalogue)
    </button>
  );
}
