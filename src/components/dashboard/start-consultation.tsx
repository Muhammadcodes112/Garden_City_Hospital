"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BUTTON } from "./dash-ui";

/** Step 41: the doctor's Start, on a waiting patient's row. Moves the appointment into consultation, then opens the workstation. */
export function StartConsultation({ appointmentId }: { appointmentId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    try {
      const res = await fetch(`/api/staff/appointments/${appointmentId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "in_consultation" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Could not start the consultation");
        return;
      }
      router.push("/doctors-workstation");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className={BUTTON} disabled={busy} onClick={start}>
      {busy ? "Starting…" : "Start"}
    </button>
  );
}
