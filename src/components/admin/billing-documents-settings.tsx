"use client";

import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { setBillApprovalRequired, saveStatementColumns, type StatementColumnSetting } from "@/lib/actions/admissions";
import { ENTRY_CATEGORY_LABELS } from "@/lib/account-labels";
import { setBillingSetting } from "@/lib/actions/accounts";

type Initial = {
  approvalRequired: boolean;
  columns: StatementColumnSetting[];
  billingRequiresApproval: boolean;
  itemisePaymentReceipt: boolean;
};

/**
 * Step 30 settings: whether discharge waits for management to approve the
 * bill, and which ledger categories get a column on the statement of account.
 * Step 31: who may put a patient on Billing, and itemised payment receipts.
 */
export function BillingDocumentsSettings({ initial }: { initial: Initial }) {
  const [approval, setApproval] = useState(initial.approvalRequired);
  const [flags, setFlags] = useState({ billingRequiresApproval: initial.billingRequiresApproval, itemisePaymentReceipt: initial.itemisePaymentReceipt });
  const [columns, setColumns] = useState(initial.columns);
  const [pending, start] = useTransition();

  function move(i: number, by: -1 | 1) {
    const j = i + by;
    if (j < 0 || j >= columns.length) return;
    const next = [...columns];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setColumns(next);
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4 space-y-4">
      <div>
        <h2 className="text-sm font-bold text-foreground">Discharge bills</h2>
        <label className="mt-2 flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4"
            checked={approval}
            disabled={pending}
            onChange={(e) => {
              const next = e.target.checked;
              start(async () => {
                const res = await setBillApprovalRequired(next);
                if (!res.success) return void toast.error(res.error);
                setApproval(next);
                toast.success(`Management approval ${next ? "required" : "not required"}`);
              });
            }}
          />
          <span>
            <span className="block text-sm font-semibold text-foreground">Management approves every bill before discharge (MGT signature)</span>
            <span className="block text-xs text-muted-foreground">On by default. Off: a bill is approved as it is prepared and the MGT line prints blank for a hand signature.</span>
          </span>
        </label>
      </div>
      <div>
        <h2 className="text-sm font-bold text-foreground">Billing</h2>
        {(
          [
            {
              key: "billingRequiresApproval",
              title: "Billing requires approval",
              hint: "Off by default: any attendant can put a patient on Billing. On: only a super admin can, at registration or by changing an account.",
            },
            {
              key: "itemisePaymentReceipt",
              title: "Itemise charges on payment receipt",
              hint: "Off by default. On: a payment on account lists the charges it settled, which can run to several pages after a long admission.",
            },
          ] as const
        ).map((f) => (
          <label key={f.key} className="mt-2 flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={flags[f.key]}
              disabled={pending}
              onChange={(e) => {
                const next = e.target.checked;
                start(async () => {
                  const res = await setBillingSetting(f.key, next);
                  if (!res.success) return void toast.error(res.error);
                  setFlags((v) => ({ ...v, [f.key]: next }));
                  toast.success(`${f.title}: ${next ? "on" : "off"}`);
                });
              }}
            />
            <span>
              <span className="block text-sm font-semibold text-foreground">{f.title}</span>
              <span className="block text-xs text-muted-foreground">{f.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div>
        <h2 className="text-sm font-bold text-foreground">Statement of account columns</h2>
        <p className="mb-2 text-xs text-muted-foreground">Charges in a category without a column are added under OTHER, so the totals always add up.</p>
        <ul className="space-y-1.5">
          {columns.map((c, i) => (
            <li key={c.category} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={c.enabled}
                aria-label={`Show ${ENTRY_CATEGORY_LABELS[c.category]}`}
                onChange={(e) => setColumns(columns.map((x) => (x.category === c.category ? { ...x, enabled: e.target.checked } : x)))}
              />
              <span className="w-28 text-sm text-foreground">{ENTRY_CATEGORY_LABELS[c.category]}</span>
              <Input
                className="h-9 w-32 font-mono text-sm uppercase"
                value={c.label}
                maxLength={14}
                aria-label={`Heading for ${ENTRY_CATEGORY_LABELS[c.category]}`}
                onChange={(e) => setColumns(columns.map((x) => (x.category === c.category ? { ...x, label: e.target.value } : x)))}
              />
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Move up" onClick={() => move(i, -1)} disabled={i === 0}>
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Move down" onClick={() => move(i, 1)} disabled={i === columns.length - 1}>
                <ArrowDown className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
        <Button
          type="button"
          size="sm"
          className="mt-3"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await saveStatementColumns(columns);
              if (!res.success) return void toast.error(res.error);
              toast.success("Statement columns saved");
            })
          }
        >
          Save columns
        </Button>
      </div>
    </section>
  );
}
