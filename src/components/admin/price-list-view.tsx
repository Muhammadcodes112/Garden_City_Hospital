"use client";

import { PageHeader } from "@/components/layout/page-header";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowDown, ArrowUp, History, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  getPriceHistory,
  moveService,
  setServiceActive,
  updateServicePrice,
  type PriceHistoryEntry,
  type PriceListCategory,
  type PriceListService,
} from "@/lib/actions/price-list";
import { formatKobo, koboToNairaInput } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { FOLDER_SWATCH } from "@/lib/folder-colours";
import { needsPrice, takesTypedAmount } from "@/lib/service-pricing";
import { useConnection } from "@/components/offline/connection-pill";

/** Step 54 F: prices change online only, said where the controls are greyed out. */
const NEEDS_INTERNET = "Needs the internet: prices are changed on the server.";


/** canEdit: a super admin. Everyone else who may open the page reads it (Step 37). */
export function PriceListView({ categories, canEdit }: { categories: PriceListCategory[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const offline = useConnection() === "offline";
  const [editingId, setEditingId] = useState<string | null>(null);
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [historyFor, setHistoryFor] = useState<PriceListService | null>(null);
  const [history, setHistory] = useState<PriceHistoryEntry[] | null>(null);

  // Step 49: the same rule the cashier desk and registration use. A typed-amount service ("Others") is fine at ₦0; a folder never is.
  const unpriced = categories.flatMap((c) =>
    c.services.filter((s) => s.active && needsPrice(s, c.name)).map((s) => ({ ...s, category: c.name })),
  );

  function run(action: () => Promise<{ success: true } | { success: false; error: string }>, onDone?: () => void) {
    startTransition(async () => {
      try {
        const res = await action();
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        onDone?.();
        router.refresh();
      } catch (err) {
        console.error("Price list action failed:", err);
        toast.error("Something went wrong. Please try again.");
      }
    });
  }

  function startEdit(s: PriceListService) {
    setEditingId(s.id);
    setPrice(s.priceKobo ? koboToNairaInput(s.priceKobo) : "");
    setReason("");
  }

  function saveEdit(serviceId: string) {
    run(
      () => updateServicePrice({ serviceId, price, reason }),
      () => {
        toast.success("Price updated");
        setEditingId(null);
      },
    );
  }

  async function openHistory(s: PriceListService) {
    setHistoryFor(s);
    setHistory(null);
    try {
      setHistory(await getPriceHistory(s.id));
    } catch (err) {
      console.error("Failed to load price history:", err);
      toast.error("Failed to load price history");
      setHistory([]);
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <PageHeader title="Price list" count={categories.reduce((n, c) => n + c.services.filter((x) => canEdit || x.active).length, 0)} />

      {canEdit && offline ? <p className="text-xs text-[#8A5A00] dark:text-amber-300">No internet: these are the prices as this PC last had them. Prices can be changed once the internet is back.</p> : null}
      {canEdit && unpriced.length > 0 ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
          <p className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" /> {unpriced.length} service{unpriced.length === 1 ? "" : "s"} with no price: the cashier can&apos;t charge {unpriced.length === 1 ? "it" : "them"} and registration doesn&apos;t offer {unpriced.length === 1 ? "it" : "them"}. Set a price below.
          </p>
          <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2 text-foreground">
            {unpriced.map((s) => (
              <li key={s.id}>
                <span className="text-muted-foreground">{s.category}:</span> {s.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {categories.map((cat) => (
        <Card key={cat.id}>
          <CardHeader className="py-4">
            <CardTitle className="text-sm sm:text-base">{cat.name}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="bg-muted/50 border-b border-border font-bold text-muted-foreground uppercase text-[10px] tracking-wider">
                  <tr>
                    {canEdit ? <th className="py-2.5 px-2 w-16">Order</th> : null}
                    <th className="py-2.5 px-3">Service</th>
                    <th className="py-2.5 px-3 w-[260px]">Price</th>
                    {canEdit ? <th className="py-2.5 px-3 w-16 text-center">Active</th> : null}
                    {canEdit ? <th className="py-2.5 px-3 w-32" /> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {cat.services.map((s, i) => {
                    const editing = editingId === s.id;
                    if (!canEdit && !s.active) return null;
                    return (
                      <tr key={s.id} className={s.active ? "" : "opacity-55"}>
                        {canEdit ? (
                        <td className="py-2.5 px-2">
                          <div className="flex gap-0.5">
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              disabled={pending || offline || i === 0}
                              onClick={() => run(() => moveService(s.id, "up"))}
                              aria-label={`Move ${s.name} up`}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              disabled={pending || offline || i === cat.services.length - 1}
                              onClick={() => run(() => moveService(s.id, "down"))}
                              aria-label={`Move ${s.name} down`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                        ) : null}
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2">
                            {s.folderColour ? (
                              <span
                                className={`h-4 w-4 shrink-0 rounded-sm border ${FOLDER_SWATCH[s.folderColour] ?? "bg-muted"}`}
                                title={`${s.folderColour} folder`}
                              />
                            ) : null}
                            <span className="font-semibold text-foreground">{s.name}</span>
                            {s.code ? <span className="font-mono text-[10px] text-muted-foreground">{s.code}</span> : null}
                          </div>
                          {takesTypedAmount(s, cat.name) ? (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">Cashier can type the amount at the point of sale.</p>
                          ) : null}
                          {s.notes ? <p className="mt-0.5 text-[11px] text-muted-foreground">{s.notes}</p> : null}
                        </td>
                        <td className="py-2.5 px-3">
                          {editing ? (
                            <div className="space-y-1.5">
                              <div className="relative">
                                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground">₦</span>
                                <Input
                                  autoFocus
                                  inputMode="decimal"
                                  value={price}
                                  onChange={(e) => setPrice(e.target.value)}
                                  placeholder="12,000"
                                  className="h-8 pl-6 text-xs"
                                  aria-label={`New price for ${s.name}`}
                                />
                              </div>
                              <Input
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="Reason (required), e.g. 2027 tariff review"
                                className="h-8 text-xs"
                                aria-label="Reason for price change"
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") saveEdit(s.id);
                                  if (e.key === "Escape") setEditingId(null);
                                }}
                              />
                              <div className="flex gap-1.5">
                                <Button type="button" size="sm" className="h-7 text-xs gap-1" disabled={pending || offline} title={offline ? NEEDS_INTERNET : undefined} onClick={() => saveEdit(s.id)}>
                                  {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Save
                                </Button>
                                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingId(null)}>
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              {needsPrice(s, cat.name) ? (
                                <Badge className="bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/40 text-[10px]">
                                  Price not set
                                </Badge>
                              ) : takesTypedAmount(s, cat.name) && s.priceKobo === 0 ? (
                                <span className="text-xs text-muted-foreground">Typed at the desk</span>
                              ) : (
                                <span className="font-bold text-sm tabular-nums text-foreground">{formatKobo(s.priceKobo)}</span>
                              )}
                            </div>
                          )}
                        </td>
                        {canEdit ? (
                        <>
                        <td className="py-2.5 px-3 text-center">
                          <Checkbox
                            checked={s.active}
                            disabled={pending || offline}
                            title={offline ? NEEDS_INTERNET : undefined}
                            onCheckedChange={(checked) => run(() => setServiceActive(s.id, checked === true))}
                            aria-label={`${s.name} active`}
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex justify-end gap-1">
                            {!editing ? (
                              <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-[11px]" disabled={offline} title={offline ? NEEDS_INTERNET : undefined} onClick={() => startEdit(s)}>
                                <Pencil className="h-3 w-3" /> Edit
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 gap-1 px-2 text-[11px]"
                              onClick={() => openHistory(s)}
                              aria-label={`Price history for ${s.name}`}
                            >
                              <History className="h-3 w-3" />
                            </Button>
                          </div>
                        </td>
                        </>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ))}

      <Dialog open={Boolean(historyFor)} onOpenChange={(open) => !open && setHistoryFor(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="h-5 w-5 text-primary" /> Price history
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              {historyFor?.name} · current price {historyFor ? formatKobo(historyFor.priceKobo) : ""}
            </DialogDescription>
          </DialogHeader>
          {history === null ? (
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading...
            </div>
          ) : history.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No price changes yet. This is the seeded price.</p>
          ) : (
            <ul className="max-h-[60vh] space-y-2 overflow-y-auto text-xs">
              {history.map((h) => (
                <li key={h.id} className="rounded-lg border border-border p-2.5">
                  <p className="font-mono font-bold text-foreground">
                    {formatKobo(h.oldPriceKobo)} → {formatKobo(h.newPriceKobo)}
                  </p>
                  <p className="mt-0.5 text-foreground">{h.reason}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {formatDate(h.changedAt)} {new Date(h.changedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
                    {h.changedByName ?? "Unknown user"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
