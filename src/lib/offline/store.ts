/**
 * Step 54: unsynced work, kept on this PC in IndexedDB until the server has it.
 * NOT encrypted, on purpose: see docs/OFFLINE.md.
 *
 * One store, `outbox`. Each record carries the fields the spec names (id,
 * type, payload, created_by, created_at, device_id, sync_state, attempts,
 * last_error) and what syncing needs (rev, base_version, …). sync_state is
 * pending | syncing | synced | failed, plus `conflict`: the server had moved,
 * and the person must choose (src/components/offline/conflict-dialog.tsx).
 *
 * Every read is by the staff member who made the record: one person never sees
 * another's unsynced work on a shared PC. A record is deleted the moment the
 * server confirms it, and anything older than 7 days is deleted regardless.
 *
 * The `patients` store is the last 50 patients each staff member touched, so a
 * patient seen this morning can still be found this afternoon with no internet.
 */
import type { CashierPatient } from "@/lib/actions/cashier";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { deviceId } from "@/lib/offline/connectivity";
import type { FormType } from "@/lib/validators/form-data";

export type SyncState = "pending" | "syncing" | "synced" | "failed" | "conflict";

export type FormPatientFields = { id: string; surname: string; firstNames: string; age: string; sex: string; phone: string; address: string; hospitalNumber: string };
export type FormPayload = { patient: FormPatientFields; data: Record<string, unknown> };
export type ServerCopy = FormPayload & { version: number; updatedAt: string; status: "draft" | "completed"; updatedBy: string | null };

/** Step 54 phase 3: a sale receipt issued with no internet: the request as it will be sent, and what the list shows. */
export type ReceiptPayload = {
  body: Record<string, unknown> & { receiptNo: number };
  payerName: string;
  totalKobo: number;
  /** What was printed, so it can be printed again (DUPLICATE) before it goes online. */
  print: ReceiptPrint;
};

/** A receipt as printed on the PC (src/components/cashier/offline-receipt.ts). */
export type ReceiptPrint = {
  receiptNo: number;
  issuedAt: string;
  payerName: string;
  totalKobo: number;
  scheme: { label: string; schemeNumber: string | null; numberLabel: "enrollee" | "HMO no." } | null;
  paymentMode: "cash" | "transfer" | "pos" | "cheque";
  tellerOrTransferRef: string | null;
  chequeNo: string | null;
  issuedByName: string;
  lines: { description: string; qty: number; lineTotalKobo: number; coveredKobo: number }[];
  copies: number;
};

type Common = {
  id: string;
  record_id: string;
  created_by: string;
  created_at: string;
  device_id: string;
  sync_state: SyncState;
  attempts: number;
  last_error: string | null;
  /** Bumped by every local change; the idempotency key is `${id}:${rev}`. */
  rev: number;
  /** The server version this work was made from; null for a form made here and never sent. */
  base_version: number | null;
  complete: boolean;
  next_attempt_at: number;
  updated_at: string;
  conflict?: ServerCopy;
  resolution?: "mine" | "theirs" | "merge";
};

export type FormOutboxRecord = Common & { type: `form.${FormType}`; payload: FormPayload };
export type ReceiptOutboxRecord = Common & { type: "receipt"; payload: ReceiptPayload };
/**
 * Phase 4: a patient registered with no internet. `body` is the request as it
 * will be sent; `draft` is the form as reception filled it, to correct it on
 * the PC before it goes online.
 */
export type PatientPayload = {
  body: Record<string, unknown> & { blockNo: number; patientId: string };
  name: string;
  hospitalNo: string;
  draft: Record<string, unknown>;
  /** Corrected after a send that may have reached the server: if it had, the correction must be made online. */
  correctedAfterSend?: boolean;
};
export type PatientOutboxRecord = Common & { type: "patient"; payload: PatientPayload };
/** Phase 5: a prescription handed over with no internet. `record_id` is the prescription. */
export type DispensePayload = {
  patientId: string | null;
  patientName: string;
  hospitalNo: string;
  dispensedAt: string;
  lines: { drugId: string; name: string; quantity: number }[];
};
export type DispenseOutboxRecord = Common & { type: "dispense"; payload: DispensePayload };
export type OutboxRecord = FormOutboxRecord | ReceiptOutboxRecord | PatientOutboxRecord | DispenseOutboxRecord;
export const isFormRecord = (r: OutboxRecord): r is FormOutboxRecord => r.type.startsWith("form.");

/** `desk`: the cashier desk's own view of the patient (phase 3), so the desk can find them offline. */
export type CachedPatient = FormPatientFields & { staff_id: string; touched_at: number; desk?: CashierPatient };

interface OfflineDB extends DBSchema {
  outbox: { key: string; value: OutboxRecord; indexes: { by_staff: string; by_record: [string, string] } };
  patients: { key: [string, string]; value: CachedPatient; indexes: { by_staff: string } };
}

export const KEEP_DAYS = 7;
const KEEP_PATIENTS = 50;

let dbp: Promise<IDBPDatabase<OfflineDB>> | null = null;
function db() {
  dbp ??= openDB<OfflineDB>("gch-offline", 1, {
    upgrade(d) {
      const outbox = d.createObjectStore("outbox", { keyPath: "id" });
      outbox.createIndex("by_staff", "created_by");
      outbox.createIndex("by_record", ["created_by", "record_id"]);
      const patients = d.createObjectStore("patients", { keyPath: ["staff_id", "id"] });
      patients.createIndex("by_staff", "staff_id");
    },
  });
  return dbp;
}

// --- Change notifications (every tab) ----------------------------------------
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
function bus() {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("gch-outbox");
    channel.onmessage = () => listeners.forEach((l) => l());
  }
  return channel;
}
export function subscribeOutbox(listener: () => void): () => void {
  bus();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function changed() {
  listeners.forEach((l) => l());
  bus()?.postMessage("changed");
}

// --- Outbox ----------------------------------------------------------------------
export async function getForRecord(staffId: string, recordId: string): Promise<FormOutboxRecord | undefined> {
  const r = await (await db()).getFromIndex("outbox", "by_record", [staffId, recordId]);
  return r && isFormRecord(r) ? r : undefined;
}

export async function listOutbox(staffId: string): Promise<OutboxRecord[]> {
  const rows = await (await db()).getAllFromIndex("outbox", "by_staff", staffId);
  return rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/**
 * Autosave lands here first, online or not. One record per form per person: a
 * later change replaces the waiting payload and bumps rev.
 */
export async function saveFormDraft(input: { staffId: string; type: FormType; recordId: string; payload: FormPayload; baseVersion: number | null; complete?: boolean }): Promise<FormOutboxRecord> {
  const d = await db();
  const tx = d.transaction("outbox", "readwrite");
  const now = new Date().toISOString();
  const found = await tx.store.index("by_record").get([input.staffId, input.recordId]);
  const existing = found && isFormRecord(found) ? found : undefined;
  const next: FormOutboxRecord = existing
    ? {
        ...existing,
        payload: input.payload,
        rev: existing.rev + 1,
        complete: existing.complete || Boolean(input.complete),
        updated_at: now,
        // A change to failed work is a fresh try. A conflict stays one until the person chooses.
        ...(existing.sync_state === "failed" ? { sync_state: "pending" as const, attempts: 0, last_error: null, next_attempt_at: 0 } : {}),
        ...(existing.sync_state === "synced" ? { sync_state: "pending" as const } : {}),
      }
    : {
        id: crypto.randomUUID(),
        type: `form.${input.type}`,
        record_id: input.recordId,
        payload: input.payload,
        created_by: input.staffId,
        created_at: now,
        device_id: deviceId(),
        sync_state: "pending",
        attempts: 0,
        last_error: null,
        rev: 1,
        base_version: input.baseVersion,
        complete: Boolean(input.complete),
        next_attempt_at: 0,
        updated_at: now,
      };
  await tx.store.put(next);
  await tx.done;
  changed();
  return next;
}

/** Step 54 phase 3: a receipt issued with no internet, queued to send. Its number is already printed. */
export async function queueReceipt(staffId: string, payload: ReceiptPayload): Promise<ReceiptOutboxRecord> {
  const now = new Date().toISOString();
  const r: ReceiptOutboxRecord = {
    id: crypto.randomUUID(),
    type: "receipt",
    record_id: crypto.randomUUID(),
    payload,
    created_by: staffId,
    created_at: now,
    device_id: deviceId(),
    sync_state: "pending",
    attempts: 0,
    last_error: null,
    rev: 1,
    base_version: null,
    complete: false,
    next_attempt_at: 0,
    updated_at: now,
  };
  await (await db()).put("outbox", r);
  changed();
  return r;
}

/** Phase 4: a patient registered with no internet, queued to send. Its number is already on the folder. */
export async function queuePatient(staffId: string, payload: PatientPayload): Promise<PatientOutboxRecord> {
  const now = new Date().toISOString();
  const r: PatientOutboxRecord = {
    id: crypto.randomUUID(),
    type: "patient",
    record_id: payload.body.patientId,
    payload,
    created_by: staffId,
    created_at: now,
    device_id: deviceId(),
    sync_state: "pending",
    attempts: 0,
    last_error: null,
    rev: 1,
    base_version: null,
    complete: false,
    next_attempt_at: 0,
    updated_at: now,
  };
  await (await db()).put("outbox", r);
  changed();
  return r;
}

/** Phase 5: a prescription handed over with no internet, queued to send. The drugs have already gone. */
export async function queueDispense(staffId: string, prescriptionId: string, payload: DispensePayload): Promise<DispenseOutboxRecord> {
  const now = new Date().toISOString();
  const r: DispenseOutboxRecord = {
    id: crypto.randomUUID(),
    type: "dispense",
    record_id: prescriptionId,
    payload,
    created_by: staffId,
    created_at: now,
    device_id: deviceId(),
    sync_state: "pending",
    attempts: 0,
    last_error: null,
    rev: 1,
    base_version: null,
    complete: false,
    next_attempt_at: 0,
    updated_at: now,
  };
  await (await db()).put("outbox", r);
  changed();
  return r;
}

/**
 * Phase 4: a mistake in a registration made offline, corrected on the PC
 * before it goes online. Same number, same patient. Refused once it is being
 * sent or has gone (it is then corrected online, on the patient's page).
 */
export async function correctPatient(id: string, payload: PatientPayload): Promise<"saved" | "sending" | "gone"> {
  let result: "saved" | "sending" | "gone" = "gone";
  await updateRecord(id, (x) => {
    if (x.type !== "patient") return x;
    if (x.sync_state === "syncing") {
      result = "sending";
      return x;
    }
    result = "saved";
    const tried = x.attempts > 0 || x.last_error !== null || Boolean(x.payload.correctedAfterSend);
    return { ...x, payload: { ...payload, correctedAfterSend: tried || undefined }, rev: x.rev + 1, sync_state: "pending", attempts: 0, last_error: null, next_attempt_at: 0, updated_at: new Date().toISOString() };
  });
  return result;
}

/** Applies a change to one record if it still exists; returns the new record. */
export async function updateRecord(id: string, change: (r: OutboxRecord) => OutboxRecord | null): Promise<OutboxRecord | null> {
  const d = await db();
  const tx = d.transaction("outbox", "readwrite");
  const r = await tx.store.get(id);
  if (!r) {
    await tx.done;
    return null;
  }
  const next = change(r);
  if (next) await tx.store.put(next);
  else await tx.store.delete(id);
  await tx.done;
  changed();
  return next;
}

/** The oldest record this person may send now. */
export async function nextToSend(staffId: string, now = Date.now()): Promise<OutboxRecord | undefined> {
  const rows = await listOutbox(staffId);
  return rows.find((r) => (r.sync_state === "pending" || r.sync_state === "syncing") && r.next_attempt_at <= now);
}

/** Anything older than KEEP_DAYS goes, whoever made it and whatever its state (docs/OFFLINE.md). */
export async function purgeOld(now = Date.now()): Promise<number> {
  const d = await db();
  const cutoff = new Date(now - KEEP_DAYS * 24 * 3600 * 1000).toISOString();
  const tx = d.transaction("outbox", "readwrite");
  let n = 0;
  for (let c = await tx.store.openCursor(); c; c = await c.continue()) {
    if (c.value.created_at < cutoff) {
      await c.delete();
      n++;
    }
  }
  await tx.done;
  if (n) changed();
  return n;
}

// --- Patients this person touched ----------------------------------------------------
export async function touchPatient(staffId: string, p: FormPatientFields, desk?: CashierPatient): Promise<void> {
  if (!p.id || !p.hospitalNumber || p.hospitalNumber.startsWith("DRAFT-") || !(p.surname || p.firstNames)) return;
  const d = await db();
  const tx = d.transaction("patients", "readwrite");
  const before = await tx.store.get([staffId, p.id]);
  await tx.store.put({ ...p, staff_id: staffId, touched_at: Date.now(), desk: desk ?? before?.desk });
  const mine = await tx.store.index("by_staff").getAll(staffId);
  for (const old of mine.sort((a, b) => b.touched_at - a.touched_at).slice(KEEP_PATIENTS)) await tx.store.delete([staffId, old.id]);
  await tx.done;
}

export async function searchCachedPatients(staffId: string, query: string): Promise<CachedPatient[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const mine = await (await db()).getAllFromIndex("patients", "by_staff", staffId);
  return mine
    .filter((p) => `${p.surname} ${p.firstNames} ${p.firstNames} ${p.surname} ${p.hospitalNumber} ${p.phone}`.toLowerCase().includes(q))
    .sort((a, b) => b.touched_at - a.touched_at)
    .slice(0, 10);
}
