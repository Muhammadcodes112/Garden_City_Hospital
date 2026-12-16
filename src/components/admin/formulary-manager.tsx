"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pill, Search } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { setDrugFormulary, type FormularyDrug } from "@/lib/actions/formulary";
import { DRUG_FORMS, DRUG_FORM_LABELS, type DrugForm } from "@/lib/formulary";

/**
 * The formulary on the Price List page: tick a drug to put it at the top of
 * the prescription picker, untick to drop it. A drug needs a form to be added.
 */
export function FormularyManager({ drugs }: { drugs: FormularyDrug[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [query, setQuery] = useState("");
  const [onlyFormulary, setOnlyFormulary] = useState(true);
  // Form picked for a drug not yet in the formulary, before it is ticked.
  const [forms, setForms] = useState<Record<string, DrugForm | "">>({});

  const inCount = drugs.filter((d) => d.inFormulary).length;
  const unpriced = drugs.filter((d) => d.inFormulary && d.unitPrice <= 0).length;

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return drugs.filter(
      (d) => (!onlyFormulary || d.inFormulary) && words.every((w) => `${d.name} ${d.strength}`.toLowerCase().includes(w)),
    );
  }, [drugs, query, onlyFormulary]);

  function save(d: FormularyDrug, inFormulary: boolean, form: DrugForm | null) {
    startTransition(async () => {
      try {
        const res = await setDrugFormulary({ id: d.id, inFormulary, form });
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        router.refresh();
      } catch (err) {
        console.error("Formulary change failed:", err);
        toast.error("Something went wrong. Please try again.");
      }
    });
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Pill className="h-4 w-4 text-brand-green" /> Formulary
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Drugs the pharmacy stocks lead the prescription picker, grouped by form. {inCount} in the formulary
          {unpriced ? `, ${unpriced} still without a price (they can't be sold until priced on the Drug catalogue)` : ""}.
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search drugs" className="h-9 pl-9 text-sm" aria-label="Search drugs" />
          </div>
          <label className="flex h-9 cursor-pointer items-center gap-2 text-xs font-semibold">
            <Checkbox checked={onlyFormulary} onCheckedChange={(c) => setOnlyFormulary(c === true)} />
            Formulary only
          </label>
        </div>

        <ul className="max-h-[480px] divide-y divide-border overflow-y-auto rounded-md border border-border">
          {shown.length === 0 ? (
            <li className="p-4 text-center text-sm text-muted-foreground">No drugs match.</li>
          ) : (
            shown.map((d) => {
              const form = d.form ?? forms[d.id] ?? "";
              return (
                <li key={d.id} className="flex min-h-[44px] items-center gap-3 px-3">
                  <Checkbox
                    checked={d.inFormulary}
                    disabled={pending || (!d.inFormulary && !form)}
                    onCheckedChange={(c) => save(d, c === true, form || null)}
                    aria-label={`${d.inFormulary ? "Remove" : "Add"} ${d.name} ${d.strength} ${d.inFormulary ? "from" : "to"} the formulary`}
                  />
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-sm font-semibold text-foreground">{d.name}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {d.strength || "No strength"} · {d.unitPrice > 0 ? `₦${d.unitPrice.toLocaleString("en-NG")}` : "Set price"}
                      {d.dispenseCount ? ` · prescribed ${d.dispenseCount}×` : ""}
                    </span>
                  </span>
                  <select
                    value={form}
                    disabled={pending}
                    onChange={(e) => {
                      const next = e.target.value as DrugForm | "";
                      if (d.inFormulary && next) save(d, true, next);
                      else setForms((prev) => ({ ...prev, [d.id]: next }));
                    }}
                    className="h-9 w-36 shrink-0 rounded-md border border-input bg-background px-2 text-xs"
                    aria-label={`Form of ${d.name}`}
                  >
                    {!form ? <option value="">Choose form…</option> : null}
                    {DRUG_FORMS.map((f) => (
                      <option key={f} value={f}>{DRUG_FORM_LABELS[f]}</option>
                    ))}
                  </select>
                </li>
              );
            })
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
