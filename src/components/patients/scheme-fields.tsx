"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SCHEME_NUMBER_LABEL } from "@/lib/patient-scheme";
import {
  ARRANGEMENT_HINTS,
  ARRANGEMENT_LABELS,
  PAYMENT_ARRANGEMENTS,
  hasPatientPortion,
  schemeForArrangement,
  type PaymentArrangement,
} from "@/lib/payment-arrangement";

/** "" = not chosen yet: a new registration (Step 49: no default), or a record from before Step 25. */
export type SchemeFormValue = {
  arrangement: PaymentArrangement | "";
  schemeNumber: string;
  schemeValidTo: string;
  companyName: string;
  /** NHIS/KACHMA accounts: the patient portion may stay on the account (Step 31). */
  allowBillingBalance: boolean;
};

// Step 49: no default. Reception chooses, and picks Cash when they don't know.
export const EMPTY_SCHEME: SchemeFormValue = { arrangement: "", schemeNumber: "", schemeValidTo: "", companyName: "", allowBillingBalance: true };

/** The client-side twin of schemeFieldsSchema's rule, for an instant message. */
export function schemeFormError(v: SchemeFormValue): string | null {
  if (v.arrangement === "") return null;
  const s = schemeForArrangement(v.arrangement);
  if (s === "self_paying") return null;
  if (!v.schemeNumber.trim()) return `Enter the ${SCHEME_NUMBER_LABEL[s]}`;
  if (s === "company" && !v.companyName.trim()) return "Enter the company name";
  return null;
}

/**
 * Payment arrangement dropdown (Step 31: one choice replaces the scheme).
 * NHIS, KACHMA and Corporate reveal the enrollee/HMO number (required) and
 * valid-to date; Corporate also the company name. `withBillingBalance` shows
 * the account-level "patient portion stays on the account" switch.
 */
export function SchemeFields({
  value,
  onChange,
  controlClassName = "",
  withBillingBalance = false,
}: {
  value: SchemeFormValue;
  onChange: (next: SchemeFormValue) => void;
  controlClassName?: string;
  withBillingBalance?: boolean;
}) {
  const a = value.arrangement;
  const s = a === "" ? null : schemeForArrangement(a);
  const field = "mt-1 h-9 text-xs " + controlClassName;
  return (
    <>
      <div>
        <Label className="text-xs font-semibold">Payment arrangement</Label>
        <select
          value={a}
          onChange={(e) => onChange({ ...value, arrangement: e.target.value as SchemeFormValue["arrangement"] })}
          className={"w-full rounded-md border border-input bg-background px-3 " + field}
          title={a ? ARRANGEMENT_HINTS[a] : undefined}
        >
          {a === "" ? <option value="" disabled>Choose… (Cash if unsure)</option> : null}
          {PAYMENT_ARRANGEMENTS.map((x) => (
            <option key={x} value={x}>{ARRANGEMENT_LABELS[x]}</option>
          ))}
        </select>
        {a ? <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{ARRANGEMENT_HINTS[a]}</p> : null}
      </div>
      {s === "company" ? (
        <div>
          <Label className="text-xs font-semibold">Company name *</Label>
          <Input
            value={value.companyName}
            onChange={(e) => onChange({ ...value, companyName: e.target.value })}
            placeholder="e.g. Dangote Cement"
            className={field}
          />
        </div>
      ) : null}
      {s && s !== "self_paying" ? (
        <>
          <div>
            <Label className="text-xs font-semibold">{SCHEME_NUMBER_LABEL[s]} *</Label>
            <Input
              value={value.schemeNumber}
              onChange={(e) => onChange({ ...value, schemeNumber: e.target.value })}
              className={field + " font-mono"}
            />
          </div>
          <div>
            <Label className="text-xs font-semibold">Valid to</Label>
            <Input
              type="date"
              value={value.schemeValidTo}
              onChange={(e) => onChange({ ...value, schemeValidTo: e.target.value })}
              className={field}
            />
          </div>
        </>
      ) : null}
      {withBillingBalance && a && hasPatientPortion(a) ? (
        <label className="col-span-full flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={value.allowBillingBalance}
            onChange={(e) => onChange({ ...value, allowBillingBalance: e.target.checked })}
          />
          What the scheme doesn&apos;t cover may stay on the account (billing balance), instead of being paid at the desk
        </label>
      ) : null}
    </>
  );
}
