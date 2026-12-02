"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PATIENT_SCHEMES, SCHEME_LABELS, SCHEME_NUMBER_LABEL, type PatientScheme } from "@/lib/patient-scheme";

/** "" = not set yet: a record from before Step 25 that the desk hasn't confirmed. */
export type SchemeFormValue = {
  scheme: PatientScheme | "";
  schemeNumber: string;
  schemeValidTo: string;
  companyName: string;
};

export const EMPTY_SCHEME: SchemeFormValue = { scheme: "self_paying", schemeNumber: "", schemeValidTo: "", companyName: "" };

/** The client-side twin of schemeFieldsSchema's rule, for an instant message. */
export function schemeFormError(v: SchemeFormValue): string | null {
  if (v.scheme === "" || v.scheme === "self_paying") return null;
  if (!v.schemeNumber.trim()) return `Enter the ${SCHEME_NUMBER_LABEL[v.scheme]}`;
  if (v.scheme === "company" && !v.companyName.trim()) return "Enter the company name";
  return null;
}

/**
 * Payment scheme dropdown. NHIS, KACHMA and Company reveal the enrollee/HMO
 * number (required) and valid-to date; Company also the company name.
 */
export function SchemeFields({
  value,
  onChange,
  controlClassName = "",
}: {
  value: SchemeFormValue;
  onChange: (next: SchemeFormValue) => void;
  controlClassName?: string;
}) {
  const s = value.scheme;
  const field = "mt-1 h-9 text-xs " + controlClassName;
  return (
    <>
      <div>
        <Label className="text-xs font-semibold">Payment scheme</Label>
        <select
          value={s}
          onChange={(e) => onChange({ ...value, scheme: e.target.value as SchemeFormValue["scheme"] })}
          className={"w-full rounded-md border border-input bg-background px-3 " + field}
        >
          {s === "" ? <option value="">Not set: choose…</option> : null}
          {PATIENT_SCHEMES.map((sc) => (
            <option key={sc} value={sc}>{SCHEME_LABELS[sc]}</option>
          ))}
        </select>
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
      {s !== "" && s !== "self_paying" ? (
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
    </>
  );
}
