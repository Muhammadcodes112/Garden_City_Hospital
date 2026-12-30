"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addLabTestAction, confirmLabTestPriceAction, labTestPriceHistoryAction, setLabTestActiveAction, updateLabTestAction } from "@/lib/actions/lab";
import { LAB_CATEGORIES, LAB_CATEGORY_LABELS, type LabCatalogueTest, type LabCategory } from "@/lib/lab/catalogue";
import type { LabPriceChange } from "@/lib/lab/catalogue-server";
import { formatKoboFixed, koboToNairaInput, parseNairaToKobo } from "@/lib/money";
import { cn } from "@/lib/utils";

const TH = "px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:text-muted-foreground";
const TD = "px-3 py-2 align-middle";
const FIELD = "h-8 w-full rounded-md border border-[#E3E6E4] bg-background px-2.5 text-[13px] outline-none focus:border-[#086639] dark:border-border";
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

type Filter = LabCategory | "all" | "check";

/**
 * Step 60: the lab's catalogue as one dense table. Everyone here sees the
 * prices and the "check this price" flags; only a super admin edits a name or
 * price inline, confirms a flagged price, adds or removes a test (removing
 * deactivates: requests already sent name it).
 */
export function LabTestsTable({ tests, canEdit }: { tests: LabCatalogueTest[]; canEdit: boolean }) {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ id: string; field: "name" | "price"; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{ test: LabCatalogueTest; rows: LabPriceChange[] | null } | null>(null);
  const [adding, setAdding] = useState(false);

  const flagged = tests.filter((t) => t.priceCheck && t.isActive).length;
  const needle = search.trim().toLowerCase();
  const rows = tests.filter(
    (t) =>
      (filter === "all" || (filter === "check" ? Boolean(t.priceCheck) && t.isActive : t.category === filter)) &&
      (!needle || t.name.toLowerCase().includes(needle) || (t.subTests ?? "").toLowerCase().includes(needle)),
  );

  async function run(p: Promise<{ success: boolean; error?: string }>, ok: string) {
    setBusy(true);
    try {
      const res = await p;
      if (!res.success) {
        toast.error(res.error ?? "That didn't save");
        return false;
      }
      toast.success(ok);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function commit(t: LabCatalogueTest) {
    if (!editing || editing.id !== t.id) return;
    const e = editing;
    if (e.field === "name") {
      if (e.value.trim() === t.name) return setEditing(null);
      if (await run(updateLabTestAction({ id: t.id, name: e.value }), `Renamed to ${e.value.trim()}.`)) setEditing(null);
      return;
    }
    const kobo = parseNairaToKobo(e.value);
    if (kobo === null || kobo <= 0) {
      toast.error("Enter a price above ₦0");
      return;
    }
    if (kobo === t.priceKobo) return setEditing(null);
    if (await run(updateLabTestAction({ id: t.id, priceKobo: kobo }), `${t.name}: ${formatKoboFixed(t.priceKobo)} → ${formatKoboFixed(kobo)}. Requests already sent keep their price.`)) setEditing(null);
  }

  async function openHistory(t: LabCatalogueTest) {
    setHistory({ test: t, rows: null });
    try {
      const rows = await labTestPriceHistoryAction(t.id);
      setHistory((h) => (h?.test.id === t.id ? { test: t, rows } : h));
    } catch {
      toast.error("Couldn't load the price history");
    }
  }

  const chip = (value: Filter, label: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(value)}
      className={cn(
        "h-7 shrink-0 whitespace-nowrap rounded-full border px-3 text-[12px] font-medium",
        filter === value
          ? value === "check"
            ? "border-[#8A5A00] bg-[#8A5A00] text-white"
            : "border-[#086639] bg-[#086639] text-white"
          : value === "check"
            ? "border-[#8A5A00]/40 text-[#8A5A00] hover:bg-[#8A5A00]/[.06]"
            : "border-[#E3E6E4] text-[#4A524E] hover:bg-[#EEF0EF] dark:border-border dark:text-muted-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <>
      <section className="overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border">
        <div className="flex items-center gap-3 border-b border-[#EEF0EF] px-3 py-2 dark:border-border">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto scrollbar-none">
            {chip("all", "All")}
            {flagged ? chip("check", `Check this price (${flagged})`) : null}
            {LAB_CATEGORIES.map((c) => chip(c, LAB_CATEGORY_LABELS[c]))}
          </div>
          <input aria-label="Search tests" className={cn(FIELD, "w-[220px] shrink-0")} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" />
          {canEdit ? (
            <Button type="button" size="sm" className="h-8 shrink-0" onClick={() => setAdding(true)}>
              Add test
            </Button>
          ) : null}
        </div>
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-[13px] text-[#767E7A]">{needle ? `No test matches “${search.trim()}”.` : "No tests in this group."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="border-b border-[#EEF0EF] dark:border-border">
                <tr>
                  <th className={cn(TH, "col-name")}>Test</th>
                  <th className={cn(TH, "col-fit")}>Group</th>
                  <th className={cn(TH, "col-fit text-right")}>Price</th>
                  <th className={cn(TH, "col-status")}>Price status</th>
                  <th className={cn(TH, "col-fit")} aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => {
                  const edit = editing?.id === t.id ? editing : null;
                  return (
                    <tr key={t.id} className={cn("h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border", !t.isActive && "text-[#767E7A]")}>
                      <td className={cn(TD, "col-name")}>
                        {edit?.field === "name" ? (
                          <input
                            autoFocus
                            aria-label={`Name of ${t.name}`}
                            className={FIELD}
                            value={edit.value}
                            disabled={busy}
                            onChange={(e) => setEditing({ ...edit, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void commit(t);
                              if (e.key === "Escape") setEditing(null);
                            }}
                            onBlur={() => void commit(t)}
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={!canEdit || !t.isActive}
                            onClick={() => setEditing({ id: t.id, field: "name", value: t.name })}
                            className={cn("block max-w-full truncate text-left font-medium", canEdit && t.isActive ? "hover:underline" : "cursor-default", t.isActive && "text-[#141917] dark:text-foreground")}
                          >
                            {t.name}
                            {!t.isActive ? <span className="ml-2 text-[12px] font-normal">(removed)</span> : null}
                          </button>
                        )}
                        {t.subTests ? <span className="block truncate text-[10.5px] text-[#767E7A]">{t.subTests}</span> : null}
                      </td>
                      <td className={cn(TD, "col-fit")}>
                        <span className="whitespace-nowrap rounded-full bg-[#EEF0EF] px-2 py-0.5 text-[11px] font-medium text-[#4A524E] dark:bg-muted dark:text-muted-foreground">
                          {LAB_CATEGORY_LABELS[t.category]}
                        </span>
                      </td>
                      <td className={cn(TD, "col-fit text-right")}>
                        {edit?.field === "price" ? (
                          <input
                            autoFocus
                            aria-label={`Price of ${t.name}`}
                            className={cn(FIELD, "w-[120px] text-right tabular-nums")}
                            inputMode="decimal"
                            value={edit.value}
                            disabled={busy}
                            onChange={(e) => setEditing({ ...edit, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void commit(t);
                              if (e.key === "Escape") setEditing(null);
                            }}
                            onBlur={() => void commit(t)}
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={!canEdit || !t.isActive}
                            onClick={() => setEditing({ id: t.id, field: "price", value: koboToNairaInput(t.priceKobo) })}
                            className={cn("whitespace-nowrap tabular-nums", canEdit && t.isActive ? "hover:underline" : "cursor-default", t.priceCheck && t.isActive && "font-semibold text-[#8A5A00]")}
                          >
                            {formatKoboFixed(t.priceKobo)}
                          </button>
                        )}
                      </td>
                      <td className={cn(TD, "col-status")}>
                        {t.priceCheck && t.isActive ? (
                          <span className="flex items-center gap-2">
                            <span title={t.priceCheck} className="whitespace-nowrap rounded-full bg-[#8A5A00]/10 px-2 py-0.5 text-[11px] font-semibold text-[#8A5A00]">
                              Check this price
                            </span>
                            {canEdit ? (
                              <button
                                type="button"
                                disabled={busy}
                                className="whitespace-nowrap text-[12px] font-medium text-[#086639] hover:underline"
                                onClick={() => void run(confirmLabTestPriceAction(t.id), `${t.name}: ${formatKoboFixed(t.priceKobo)} confirmed.`)}
                              >
                                Confirm
                              </button>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-[12px] text-[#767E7A]">{t.isActive ? "Confirmed" : "Removed"}</span>
                        )}
                      </td>
                      <td className={cn(TD, "col-fit whitespace-nowrap text-right")}>
                        <button type="button" className="text-[12px] font-medium text-[#086639] hover:underline" onClick={() => void openHistory(t)}>
                          History
                        </button>
                        {canEdit ? (
                          <button
                            type="button"
                            disabled={busy}
                            className="ml-3 text-[12px] font-medium text-[#4A524E] hover:underline dark:text-muted-foreground"
                            onClick={() => void run(setLabTestActiveAction(t.id, !t.isActive), `${t.name} ${t.isActive ? "removed: no longer offered on the request form" : "restored"}.`)}
                          >
                            {t.isActive ? "Remove" : "Restore"}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={Boolean(history)} onOpenChange={(o) => !o && setHistory(null)}>
        <DialogContent className="dialog max-w-lg">
          <DialogHeader>
            <DialogTitle>Price history: {history?.test.name}</DialogTitle>
            <DialogDescription>Every price this test has had, with who changed it and when.</DialogDescription>
          </DialogHeader>
          <div className="dialog-body">
            {!history?.rows ? (
              <p className="py-4 text-[13px] text-[#767E7A]">Loading…</p>
            ) : (
              <table className="w-full text-[13px]">
                <tbody>
                  {history.rows.map((h, i) => (
                    <tr key={i} className="border-b border-[#EEF0EF] last:border-0 dark:border-border">
                      <td className="py-2 pr-3 align-top">
                        <span className="tabular-nums">
                          {h.oldPriceKobo === null ? formatKoboFixed(h.newPriceKobo) : h.oldPriceKobo === h.newPriceKobo ? `${formatKoboFixed(h.newPriceKobo)} (confirmed)` : `${formatKoboFixed(h.oldPriceKobo)} → ${formatKoboFixed(h.newPriceKobo)}`}
                        </span>
                        {h.reason ? <span className="block text-[12px] text-[#767E7A]">{h.reason}</span> : null}
                      </td>
                      <td className="py-2 text-right align-top text-[12px] text-[#4A524E] dark:text-muted-foreground">
                        {h.changedBy}
                        <span className="block font-mono text-[11px] text-[#767E7A]">{when.format(new Date(h.changedAt))}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {canEdit ? <AddTestDialog open={adding} onClose={() => setAdding(false)} onAdded={() => router.refresh()} /> : null}
    </>
  );
}

function AddTestDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<LabCategory | "">("");
  const [price, setPrice] = useState("");
  const [subTests, setSubTests] = useState("");
  const [busy, setBusy] = useState(false);
  const kobo = parseNairaToKobo(price);
  const ready = name.trim() && category && kobo !== null && kobo > 0;

  async function add() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const res = await addLabTestAction({ name, category, priceKobo: kobo!, subTests });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`${name.trim()} added at ${formatKoboFixed(kobo!)}.`);
      setName("");
      setCategory("");
      setPrice("");
      setSubTests("");
      onAdded();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="dialog max-w-md">
        <DialogHeader>
          <DialogTitle>Add a lab test</DialogTitle>
          <DialogDescription>It is offered on the request form straight away. The price goes into its history.</DialogDescription>
        </DialogHeader>
        <div className="dialog-body space-y-3">
          <div>
            <label htmlFor="new-test-name" className="mb-1 block text-[12px] font-medium">
              Name
            </label>
            <input id="new-test-name" className={FIELD} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-test-group" className="mb-1 block text-[12px] font-medium">
                Group
              </label>
              <select id="new-test-group" className={FIELD} value={category} onChange={(e) => setCategory(e.target.value as LabCategory)}>
                <option value="">Choose</option>
                {LAB_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {LAB_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-test-price" className="mb-1 block text-[12px] font-medium">
                Price (₦)
              </label>
              <input id="new-test-price" className={cn(FIELD, "text-right tabular-nums")} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
          </div>
          <div>
            <label htmlFor="new-test-sub" className="mb-1 block text-[12px] font-medium">
              Contents, for a panel <span className="font-normal text-[#767E7A]">(optional)</span>
            </label>
            <input id="new-test-sub" className={FIELD} value={subTests} onChange={(e) => setSubTests(e.target.value)} maxLength={300} placeholder="e.g. Bilirubin, ALP, AST" />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" className="disabled:opacity-100 disabled:border-[#E3E6E4] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]" disabled={!ready || busy} onClick={() => void add()}>
            Add test
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
