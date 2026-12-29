"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { DocumentUnavailable } from "@/components/forms/document-unavailable";
import { RECORD_MISMATCH_MESSAGE, type Mismatch } from "@/lib/patient-guard";

/**
 * Step 56: drawn INSTEAD of a patient view whose data failed the patient check.
 * Reports both ids to Sentry, then reloads the page once; if the same mismatch is
 * still there after the reload, it stays refused rather than loop.
 */
export function RecordMismatch({ mismatch }: { mismatch: Mismatch }) {
  const { expected, found, where } = mismatch; // fields, not the object: a new object each render
  useEffect(() => {
    Sentry.withScope((scope) => {
      scope.setTag("kind", "record_mismatch");
      scope.setExtras({ expectedPatientId: expected, foundPatientId: found, where });
      Sentry.captureMessage(`Record mismatch: ${where}`, "error");
    });
    console.warn("Step 56: refused a record for another patient", { expected, found, where });
    const onceKey = `gch-mismatch-reloaded:${expected}:${found}`;
    if (sessionStorage.getItem(onceKey)) return;
    // Marked only as the reload happens: an effect run twice (React dev) must still reload.
    const t = setTimeout(() => {
      sessionStorage.setItem(onceKey, "1");
      window.location.reload();
    }, 1500);
    return () => clearTimeout(t);
  }, [expected, found, where]);

  return (
    <div className="py-8">
      <DocumentUnavailable kind="error" message={RECORD_MISMATCH_MESSAGE} />
    </div>
  );
}
