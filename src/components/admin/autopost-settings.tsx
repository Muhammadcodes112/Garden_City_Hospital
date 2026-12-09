"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setAutopost, type AutopostSettings } from "@/lib/actions/accounts";

const FORMS = [
  { type: "lab", label: "Lab requests", detail: "Each test, priced from the price list by its name. Tests with no price are left off and noted in the activity log." },
  { type: "prescription", label: "Prescriptions", detail: "Each catalogue drug × quantity, priced from the pharmacy list. Unpriced or typed-in drugs are left off and noted." },
] as const;

/** Step 29: whether completing a clinical form puts its charge on the patient's account. Off until the hospital is ready. */
export function AutopostSettingsCard({ initial }: { initial: AutopostSettings }) {
  const [settings, setSettings] = useState(initial);
  const [pending, start] = useTransition();

  function toggle(type: "lab" | "prescription", enabled: boolean) {
    start(async () => {
      const res = await setAutopost(type, enabled);
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      setSettings((s) => ({ ...s, [type]: enabled }));
      toast.success(`${type === "lab" ? "Lab requests" : "Prescriptions"}: posting to accounts ${enabled ? "on" : "off"}`);
    });
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-bold text-foreground">Post completed forms to patients&apos; accounts</h2>
      <p className="mb-3 text-xs text-muted-foreground">
        When on, completing the form adds its charges to the patient&apos;s sponsor account (owed, not paid). Off by default.
      </p>
      <ul className="space-y-2">
        {FORMS.map((f) => (
          <li key={f.type}>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={settings[f.type]}
                disabled={pending}
                onChange={(e) => toggle(f.type, e.target.checked)}
              />
              <span>
                <span className="block text-sm font-semibold text-foreground">{f.label}</span>
                <span className="block text-xs text-muted-foreground">{f.detail}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
