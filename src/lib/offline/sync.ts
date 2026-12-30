/**
 * Step 54: sends this PC's waiting work (src/lib/offline/store.ts) to
 * /api/offline/sync, oldest first, one at a time.
 *
 * When: each time the PC is confirmed online (the browser's "online" event
 * AND a real /api/health answer: connectivity.whenOnline), at app open, every
 * 2 minutes while online with anything waiting, soon after each save, and on
 * "Sync now".
 *
 * Each request carries `${record id}:${rev}` as its idempotency key: a retry
 * of the same content after a timeout can never apply twice. The server keeps
 * the answer to each key, refusals too, so anything that makes the next
 * request a different one (a fix, a choice in a conflict, "Try again") bumps rev.
 *
 * Outcomes: done → the record is deleted (the server has it). Conflict → kept,
 * marked `conflict`, until the person chooses. Refused (422/403) → `failed`
 * with the reason, kept, and reported to the super admin. A network error or
 * server fault → tried again later (30s, 1m, 2m, 4m…); after 5 tries →
 * `failed`, kept, reported.
 */
import { checkConnection, deviceId, getConnection, reportOffline, whenOnline } from "@/lib/offline/connectivity";
import { formatReceiptNo } from "@/lib/validators/cashier";
import { noteSynced } from "@/lib/offline/last-sync";
import { isFormRecord, listOutbox, nextToSend, purgeOld, touchPatient, updateRecord, type DispenseOutboxRecord, type FormOutboxRecord, type OutboxRecord, type PatientOutboxRecord, type ReceiptOutboxRecord, type ServerCopy } from "@/lib/offline/store";

export const MAX_ATTEMPTS = 5;
const EVERY_MS = 120_000;
const REQUEST_TIMEOUT_MS = 20_000;
const VERSIONS_KEY = "gch-form-versions";

/** 30s, 1m, 2m, 4m, capped at 10m. */
export function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 600_000);
}

// --- The server version each form was last confirmed at (no contents: just numbers) ---
export function knownVersion(recordId: string): number | null {
  try {
    const all = JSON.parse(localStorage.getItem(VERSIONS_KEY) ?? "{}") as Record<string, number>;
    return all[recordId] ?? null;
  } catch {
    return null;
  }
}
function rememberVersion(recordId: string, version: number) {
  try {
    const all = JSON.parse(localStorage.getItem(VERSIONS_KEY) ?? "{}") as Record<string, number>;
    delete all[recordId];
    all[recordId] = version;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k];
    localStorage.setItem(VERSIONS_KEY, JSON.stringify(all));
  } catch {
    /* storage full: the server's version still comes with the page */
  }
}

// --- The loop ---------------------------------------------------------------------
let running: Promise<void> | null = null;
let again = false;

/** Runs the queue now if online; overlapping calls share the run (and one more pass follows). */
export function syncNow(staffId: string): Promise<void> {
  if (getConnection() !== "online") return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = withLock(staffId, async () => {
    do {
      again = false;
      await drain(staffId);
    } while (again && getConnection() === "online");
  }).finally(() => {
    running = null;
  });
  return running;
}

/** One tab per person per PC sends; another tab that saves meanwhile is picked up by its next pass. */
async function withLock(staffId: string, fn: () => Promise<void>) {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  let ran = false;
  await navigator.locks.request(`gch-sync-${staffId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    ran = true;
    await fn();
  });
  if (!ran) setTimeout(() => void syncNow(staffId), 3000);
}

async function drain(staffId: string) {
  for (;;) {
    if (getConnection() !== "online") return;
    const r = await nextToSend(staffId);
    if (!r) return;
    const keepGoing = await sendOne(r);
    if (!keepGoing) return;
  }
}

type SyncBody = { version: number; updatedAt: string; formStatus: string; hospitalNumber: string; refNo?: string; error?: string; conflict?: ServerCopy };

/** Sends one record; false when the loop should stop (no network, signed out). */
export async function sendOne(r: OutboxRecord): Promise<boolean> {
  const sent = await updateRecord(r.id, (x) => ({ ...x, sync_state: "syncing" }));
  if (!sent) return true;
  return isFormRecord(sent) ? sendForm(sent) : sent.type === "receipt" ? sendReceipt(sent) : sent.type === "dispense" ? sendDispense(sent) : sendPatient(sent);
}

/**
 * Phase 4: a patient registered with no internet. The hospital number is the
 * idempotency key: sent twice, the server answers with the patient it made.
 * Accepted as written on the folder; a refusal means the number itself is
 * wrong, and goes to the super admin's stuck list.
 */
async function sendPatient(sent: PatientOutboxRecord): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch("/api/patients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify(sent.payload.body),
    });
  } catch {
    await retryLater(sent, "No answer from the server");
    reportOffline();
    void checkConnection();
    return false;
  }
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string; replayed?: boolean };
  if (res.ok && body.id && body.replayed && sent.payload.correctedAfterSend) {
    // An earlier send had arrived after all, before the correction: say so rather than lose it quietly.
    await fail(sent, `Patient ${sent.payload.hospitalNo} (${sent.payload.name}) had already arrived before your correction. Make the correction on the patient's page`);
    return true;
  }
  if (res.ok && body.id) {
    const d = sent.payload.draft as { surname?: string; firstNames?: string; age?: string; sex?: string; phone?: string; address?: string };
    void touchPatient(sent.created_by, { id: body.id, surname: d.surname ?? "", firstNames: d.firstNames ?? "", age: d.age ?? "", sex: d.sex ?? "", phone: d.phone ?? "", address: d.address ?? "", hospitalNumber: sent.payload.hospitalNo });
    await updateRecord(sent.id, () => null);
    announce(sent.record_id, { ok: true, version: 0 });
    return true;
  }
  if (res.status === 401) {
    await updateRecord(sent.id, (x) => ({ ...x, sync_state: "pending", last_error: "Signed out on the server. Sign in again to send this." }));
    return false;
  }
  if (res.status >= 400 && res.status < 500) {
    await fail(sent, `Patient ${sent.payload.hospitalNo} (${sent.payload.name}): ${body.error ?? `refused (${res.status})`}`);
    announce(sent.record_id, { ok: false, error: body.error ?? "Refused" });
    return true;
  }
  await retryLater(sent, body.error ?? `Server error (${res.status})`);
  return true;
}

/**
 * Phase 5: a prescription handed over with no internet. Recorded whatever
 * changed meanwhile (the drugs have gone); the server lists it for a stock
 * reconciliation. Its idempotency key is the record's own id.
 */
async function sendDispense(sent: DispenseOutboxRecord): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch("/api/offline/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify({ key: `${sent.id}:${sent.rev}`, kind: "dispense", id: sent.id, deviceId: sent.device_id, prescriptionId: sent.record_id, ...sent.payload }),
    });
  } catch {
    await retryLater(sent, "No answer from the server");
    reportOffline();
    void checkConnection();
    return false;
  }
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (res.ok && body.id) {
    await updateRecord(sent.id, () => null);
    announce(sent.record_id, { ok: true, version: 0 });
    return true;
  }
  if (res.status === 401) {
    await updateRecord(sent.id, (x) => ({ ...x, sync_state: "pending", last_error: "Signed out on the server. Sign in again to send this." }));
    return false;
  }
  if (res.status >= 400 && res.status < 500) {
    await fail(sent, `Dispensed to ${sent.payload.patientName} (${sent.payload.hospitalNo}): ${body.error ?? `refused (${res.status})`}`);
    announce(sent.record_id, { ok: false, error: body.error ?? "Refused" });
    return true;
  }
  await retryLater(sent, body.error ?? `Server error (${res.status})`);
  return true;
}

/**
 * Phase 3: a sale receipt issued with no internet. Its number (from the PC's
 * block) is its idempotency key: sent twice, the server answers with the
 * receipt it already made. The server accepts it as printed; a refusal means
 * the number itself is wrong, and goes to the super admin's stuck list.
 */
async function sendReceipt(sent: ReceiptOutboxRecord): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch("/api/cashier/receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify(sent.payload.body),
    });
  } catch {
    await retryLater(sent, "No answer from the server");
    reportOffline();
    void checkConnection();
    return false;
  }
  const body = (await res.json().catch(() => ({}))) as { receiptId?: string; error?: string };
  if (res.ok && body.receiptId) {
    await updateRecord(sent.id, () => null);
    announce(sent.record_id, { ok: true, version: 0 });
    return true;
  }
  if (res.status === 401) {
    await updateRecord(sent.id, (x) => ({ ...x, sync_state: "pending", last_error: "Signed out on the server. Sign in again to send this." }));
    return false;
  }
  if (res.status >= 400 && res.status < 500) {
    // The number leads, so the super admin's list says which paper receipt this is.
    await fail(sent, `Receipt Nº ${formatReceiptNo(sent.payload.body.receiptNo)}: ${body.error ?? `refused (${res.status})`}`);
    announce(sent.record_id, { ok: false, error: body.error ?? "Refused" });
    return true;
  }
  await retryLater(sent, body.error ?? `Server error (${res.status})`);
  return true;
}

async function sendForm(sent: FormOutboxRecord): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch("/api/offline/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        key: `${sent.id}:${sent.rev}`,
        kind: "form",
        type: sent.type.slice("form.".length),
        recordId: sent.record_id,
        patient: sent.payload.patient,
        data: sent.payload.data,
        baseVersion: sent.base_version,
        complete: sent.complete,
        resolution: sent.resolution,
      }),
    });
  } catch {
    await retryLater(sent, "No answer from the server");
    reportOffline();
    void checkConnection();
    return false;
  }

  const body = (await res.json().catch(() => ({}))) as Partial<SyncBody>;

  if (res.ok && typeof body.version === "number") {
    rememberVersion(sent.record_id, body.version);
    void touchPatient(sent.created_by, { ...sent.payload.patient, hospitalNumber: body.hospitalNumber ?? sent.payload.patient.hospitalNumber });
    // Typed into while it was sending: keep the newer content, now based on the version just made.
    await updateRecord(sent.id, (x) =>
      x.rev === sent.rev ? null : { ...x, sync_state: "pending", base_version: body.version!, attempts: 0, last_error: null, next_attempt_at: 0, resolution: undefined, complete: x.complete && !sent.complete },
    );
    announce(sent.record_id, { ok: true, version: body.version, formStatus: body.formStatus });
    return true;
  }

  if (res.status === 409 && body.conflict) {
    await updateRecord(sent.id, (x) => ({ ...x, sync_state: "conflict", conflict: body.conflict, last_error: "Changed online too", resolution: undefined }));
    announce(sent.record_id, { ok: false, error: "conflict" });
    return true;
  }

  if (res.status === 401) {
    await updateRecord(sent.id, (x) => ({ ...x, sync_state: "pending", last_error: "Signed out on the server. Sign in again to send this." }));
    return false;
  }

  if (res.status === 422 && sent.complete) {
    // Not completable as it stands (a field the server requires): keep it as a draft, say why.
    const reason = body.error ?? "The server refused to complete it";
    await updateRecord(sent.id, (x) => ({ ...x, rev: x.rev + 1, sync_state: "pending", complete: false, last_error: `Not completed: ${reason}`, attempts: 0, next_attempt_at: 0 }));
    announce(sent.record_id, { ok: false, error: reason });
    return true;
  }

  if (res.status === 422 || res.status === 403 || res.status === 400) {
    await fail(sent, body.error ?? `Refused (${res.status})`);
    announce(sent.record_id, { ok: false, error: body.error ?? "Refused" });
    return true;
  }

  await retryLater(sent, body.error ?? `Server error (${res.status})`);
  return true;
}

async function retryLater(r: OutboxRecord, reason: string) {
  const attempts = r.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) return fail({ ...r, attempts }, reason);
  await updateRecord(r.id, (x) => ({ ...x, sync_state: "pending", attempts, last_error: reason, next_attempt_at: Date.now() + backoffMs(attempts) }));
}

async function fail(r: OutboxRecord, reason: string) {
  await updateRecord(r.id, (x) => ({ ...x, sync_state: "failed", attempts: r.attempts, last_error: reason }));
  await reportFailure({ ...r, last_error: reason });
}

/** Tells the super admin (Settings → Offline). Only the kind, id and reason leave the PC. */
async function reportFailure(r: OutboxRecord) {
  try {
    await fetch("/api/offline/failures", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ key: r.id, deviceId: deviceId(), kind: r.type, recordId: r.record_id, reason: r.last_error, attempts: r.attempts, createdAt: r.created_at }),
    });
  } catch {
    /* offline again: the record stays failed on the PC, and its page says why */
  }
}

/** "Try again" on failed work: a fresh start, under a new key. */
export async function retryRecord(staffId: string, id: string) {
  await updateRecord(id, (x) => ({ ...x, rev: x.rev + 1, sync_state: "pending", attempts: 0, last_error: null, next_attempt_at: 0 }));
  await syncNow(staffId);
}

/**
 * The person chose, in a conflict: their version, the online one, or a field-by-field mix.
 * Sent as a save on top of the online version, so it can't conflict again unless the
 * record moves once more; the server logs the choice.
 */
export async function resolveConflict(staffId: string, id: string, resolution: "mine" | "theirs" | "merge", payload: FormOutboxRecord["payload"]) {
  await updateRecord(id, (x) =>
    x.conflict && isFormRecord(x)
      ? { ...x, payload, rev: x.rev + 1, base_version: x.conflict.version, conflict: undefined, resolution, sync_state: "pending", attempts: 0, last_error: null, next_attempt_at: 0 }
      : x,
  );
  await syncNow(staffId);
}

// --- Results, for the form that is open ---------------------------------------------------
export type SyncResult = { ok: true; version: number; formStatus?: string } | { ok: false; error: string };
const resultListeners = new Set<(recordId: string, result: SyncResult) => void>();
export function onSyncResult(listener: (recordId: string, result: SyncResult) => void): () => void {
  resultListeners.add(listener);
  return () => resultListeners.delete(listener);
}
function announce(recordId: string, result: SyncResult) {
  // Step 57: Settings → Devices shows when this PC last got work through.
  if (result.ok) noteSynced();
  resultListeners.forEach((l) => l(recordId, result));
}

// --- Start (once per tab, from OfflineProvider) -------------------------------------------
let startedFor: string | null = null;
export function startSync(staffId: string): () => void {
  if (startedFor === staffId) return () => {};
  startedFor = staffId;
  void purgeOld();
  const stopOnline = whenOnline(() => void syncNow(staffId));
  void syncNow(staffId);
  const timer = setInterval(async () => {
    if (getConnection() !== "online") return;
    const waiting = (await listOutbox(staffId)).some((r) => r.sync_state === "pending" || r.sync_state === "syncing");
    if (waiting) void syncNow(staffId);
    void purgeOld();
  }, EVERY_MS);
  return () => {
    startedFor = null;
    stopOnline();
    clearInterval(timer);
  };
}
