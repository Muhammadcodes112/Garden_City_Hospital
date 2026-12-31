"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { useStaffId } from "@/components/offline/offline-provider";
import { getConnection } from "@/lib/offline/connectivity";
import { getForRecord, saveFormDraft, subscribeOutbox, touchPatient, type FormOutboxRecord, type FormPayload } from "@/lib/offline/store";
import { knownVersion, resolveConflict, retryRecord, syncNow } from "@/lib/offline/sync";
import { patientSchema } from "@/lib/validators/patient";
import { labRequestCompleteSchema } from "@/lib/validators/lab-request";
import { prescriptionCompleteSchema } from "@/lib/validators/prescription";
import { medicalReportCompleteSchema } from "@/lib/validators/medical-report";
import type { FormType } from "@/lib/validators/form-data";

/**
 * Step 54: the form's words for where its work is.
 *   local     "Saved on this PC"  (with why it hasn't gone yet, if it tried)
 *   syncing   "Syncing…"
 *   online    "Saved online ✓"
 *   failed    refused, or 5 tries: the reason, and Try again
 *   conflict  changed online too: the person chooses
 */
export type AutosaveStatus =
  | { state: "idle" }
  | { state: "local"; error: string | null; completing: boolean }
  | { state: "syncing" }
  | { state: "online" }
  | { state: "failed"; error: string }
  | { state: "conflict" };

const COMPLETE: Record<FormType, { label: string; schema: z.ZodTypeAny }> = {
  lab: { label: "Lab Request Incomplete", schema: labRequestCompleteSchema },
  prescription: { label: "Prescription Incomplete", schema: prescriptionCompleteSchema },
  medical_report: { label: "Report Incomplete", schema: medicalReportCompleteSchema },
};

type Options<TPayload extends FormPayload> = {
  formType: FormType;
  recordId: string;
  enabled: boolean;
  getPayload: () => TPayload;
  /** The version the page was rendered from; null for a form made on this PC and not yet sent. */
  serverVersion: number | null;
  /** Puts content into the form: unsent work found on this PC, or the person's choice in a conflict. */
  applyPayload: (payload: TPayload) => void;
  debounceMs?: number;
};

export type FormAutosave = ReturnType<typeof useFormAutosave>;

/**
 * Step 54: every keystroke's work goes to this PC first (IndexedDB,
 * src/lib/offline/store.ts), then to the server through the sync queue
 * (src/lib/offline/sync.ts) — online too, so the offline path is the one
 * used every day. Opening a form with unsent work on this PC puts that work
 * back in the form: it is newer than the server's, by definition.
 */
export function useFormAutosave<TPayload extends FormPayload>({ formType, recordId, enabled, getPayload, serverVersion, applyPayload, debounceMs = 1500 }: Options<TPayload>) {
  const staffId = useStaffId();
  const [record, setRecord] = useState<FormOutboxRecord | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sentOnce, setSentOnce] = useState(false);
  const lastSavedRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyRef = useRef(applyPayload);
  const payloadRef = useRef(getPayload);
  const on = enabled && Boolean(staffId);

  useEffect(() => {
    applyRef.current = applyPayload;
    payloadRef.current = getPayload;
  });

  // Unsent work on this PC goes back into the form, once, on open.
  useEffect(() => {
    if (!staffId) return;
    let live = true;
    void getForRecord(staffId, recordId).then((found) => {
      if (!live) return;
      // Step 56: a draft on this PC loads only into the record it was written for.
      const r = found && found.record_id !== recordId ? null : found;
      if (found && !r) console.warn("Step 56: ignored a saved draft for another record", { opened: recordId, draft: found.record_id });
      if (r) {
        lastSavedRef.current = JSON.stringify(r.payload);
        applyRef.current(r.payload as TPayload);
      } else {
        // The form as it opened: nothing to save until something changes.
        const opened = payloadRef.current();
        lastSavedRef.current = JSON.stringify(opened);
        // A patient opened online is one this person touched: findable on this PC offline.
        void touchPatient(staffId, opened.patient);
      }
      setRecord(r ?? null);
      setLoaded(true);
    });
    const stop = subscribeOutbox(() => {
      void getForRecord(staffId, recordId).then((r) => {
        if (!live) return;
        setRecord((prev) => {
          if (prev && !r) setSentOnce(true);
          return r ?? null;
        });
      });
    });
    return () => {
      live = false;
      stop();
    };
  }, [staffId, recordId]);

  const baseVersion = useCallback(() => {
    const known = knownVersion(recordId);
    if (serverVersion === null) return known;
    return Math.max(serverVersion, known ?? 0);
  }, [recordId, serverVersion]);

  const flushSave = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!on || !staffId || !loaded) return;
    const payload = getPayload();
    const serialized = JSON.stringify(payload);
    if (serialized === lastSavedRef.current) return;
    lastSavedRef.current = serialized;
    await saveFormDraft({ staffId, type: formType, recordId, payload, baseVersion: baseVersion() });
    void syncNow(staffId);
  }, [on, staffId, loaded, getPayload, formType, recordId, baseVersion]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flushSave(), debounceMs);
  }, [debounceMs, flushSave]);

  useEffect(() => {
    if (!on) return;
    const onHide = () => document.visibilityState === "hidden" && void flushSave();
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [on, flushSave]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  /**
   * Checked here first, with the server's own rules, so "completed" offline means
   * it will complete online. Online, waits for the server's answer; offline, it is
   * queued and the form says so.
   */
  // Step 62: the form may pass what it is completing (signed, empty rows dropped) before it has re-rendered.
  const complete = useCallback(async (override?: FormPayload): Promise<{ ok: true; queued: boolean } | { ok: false; error: string }> => {
    if (!staffId) return { ok: false, error: "Not signed in" };
    const payload = (override as TPayload | undefined) ?? getPayload();
    const p = patientSchema.safeParse(payload.patient);
    if (!p.success) return { ok: false, error: `Patient Info Required: ${p.error.issues[0]?.message ?? "Please fill in all required patient info"}` };
    const d = COMPLETE[formType].schema.safeParse(payload.data);
    if (!d.success) return { ok: false, error: `${COMPLETE[formType].label}: ${d.error.issues[0]?.message ?? "required fields are missing"}` };

    lastSavedRef.current = JSON.stringify(payload);
    const queued = await saveFormDraft({ staffId, type: formType, recordId, payload, baseVersion: baseVersion(), complete: true });
    if (getConnection() !== "online") return { ok: true, queued: true };
    await syncNow(staffId);
    const after = await getForRecord(staffId, recordId);
    if (!after) return { ok: true, queued: false };
    if (after.sync_state === "conflict") return { ok: false, error: "Changed online while you worked: choose which version to keep first." };
    if (after.sync_state === "failed" || (after.last_error && !after.complete)) return { ok: false, error: after.last_error ?? "Not completed" };
    return { ok: true, queued: after.id === queued.id };
  }, [staffId, getPayload, formType, recordId, baseVersion]);

  const resolve = useCallback(
    async (resolution: "mine" | "theirs" | "merge", payload: FormPayload) => {
      if (!staffId || !record) return;
      lastSavedRef.current = JSON.stringify(payload);
      applyRef.current(payload as TPayload);
      await resolveConflict(staffId, record.id, resolution, payload);
    },
    [staffId, record],
  );

  const retry = useCallback(async () => {
    if (staffId && record) await retryRecord(staffId, record.id);
  }, [staffId, record]);

  let status: AutosaveStatus = { state: "idle" };
  if (record?.sync_state === "conflict") status = { state: "conflict" };
  else if (record?.sync_state === "failed") status = { state: "failed", error: record.last_error ?? "Not sent" };
  else if (record?.sync_state === "syncing") status = { state: "syncing" };
  else if (record) status = { state: "local", error: record.last_error, completing: record.complete };
  else if (sentOnce) status = { state: "online" };

  return {
    status,
    scheduleSave,
    flushSave,
    complete,
    resolve,
    retry,
    /** Unsent work on this PC for this form (with the online copy, in a conflict). */
    record,
    /** Completed here, waiting to go online: the form is locked meanwhile. */
    completingOffline: Boolean(record?.complete),
  };
}
