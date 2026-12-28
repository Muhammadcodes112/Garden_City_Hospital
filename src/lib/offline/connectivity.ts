/**
 * Step 54: is this PC really online? navigator.onLine only knows about the
 * cable or Wi-Fi: a router with dead fibre behind it still says "online". So
 * the answer is a real request to /api/health?probe=1 (no database), made:
 *   - when the app opens and when the browser fires "online";
 *   - every minute while online (dead fibre never fires an event);
 *   - every 15 seconds while offline, to notice the return;
 *   - on "Sync now".
 * The browser's "offline" event is trusted at once: it is never wrong that way.
 *
 * One tab per PC does the checking and records the outages (a Web Lock picks
 * it); every tab hears the answer over a BroadcastChannel, so two tabs never
 * disagree and an outage is counted once.
 *
 * An outage is kept in localStorage until /api/offline/outages has it: its id
 * is made here, so sending it twice stores it once.
 */

export type Connection = "checking" | "online" | "offline";

const PROBE_URL = "/api/health?probe=1";
const PROBE_TIMEOUT_MS = 5000;
const ONLINE_EVERY_MS = 60_000;
const OFFLINE_EVERY_MS = 15_000;
const DEVICE_KEY = "gch-device-id";
const OPEN_OUTAGE_KEY = "gch-outage-open";
const UNSENT_KEY = "gch-outages-unsent";

type OpenOutage = { id: string; startedAt: string; lastOfflineAt: string };
type Outage = { id: string; startedAt: string; endedAt: string };

let connection: Connection = "checking";
let started = false;
let leader = false;
let channel: BroadcastChannel | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let checking: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
const onlineHandlers = new Set<() => void>();

/** This PC's id, made once and kept in this browser (the same for every staff member on it). */
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function getConnection(): Connection {
  return connection;
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Runs each time the PC is confirmed back online (and at app open, if online): the sync queue hangs off this. */
export function whenOnline(handler: () => void): () => void {
  onlineHandlers.add(handler);
  return () => onlineHandlers.delete(handler);
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function apply(next: Connection, fromThisTab: boolean) {
  if (fromThisTab) channel?.postMessage(next);
  if (leader) recordOutage(next);
  if (next === connection) return;
  const wasOnline = connection === "online";
  connection = next;
  listeners.forEach((l) => l());
  if (next === "online" && !wasOnline) onlineHandlers.forEach((h) => h());
  if (leader) schedule();
}

/** A real request; true only if the server answered. */
async function probe(): Promise<boolean> {
  try {
    const res = await fetch(PROBE_URL, { cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Checks now. Every caller in the meantime shares the one request. */
export function checkConnection(): Promise<boolean> {
  checking ??= probe().then((ok) => {
    checking = null;
    apply(ok ? "online" : "offline", true);
    return ok;
  });
  return checking;
}

/** Something else failed for lack of a network (a sync request, a save): believe it at once. */
export function reportOffline(): void {
  apply("offline", true);
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void checkConnection().finally(schedule), connection === "online" ? ONLINE_EVERY_MS : OFFLINE_EVERY_MS);
}

function recordOutage(next: Connection) {
  const now = new Date().toISOString();
  const open = read<OpenOutage | null>(OPEN_OUTAGE_KEY, null);
  if (next === "offline") {
    localStorage.setItem(OPEN_OUTAGE_KEY, JSON.stringify(open ? { ...open, lastOfflineAt: now } : { id: crypto.randomUUID(), startedAt: now, lastOfflineAt: now }));
    return;
  }
  if (next !== "online" || !open) return;
  // Closed while offline: it was last seen offline then, and came back some time before now.
  const watched = Date.now() - new Date(open.lastOfflineAt).getTime() < 2 * OFFLINE_EVERY_MS;
  const outage: Outage = { id: open.id, startedAt: open.startedAt, endedAt: watched ? now : open.lastOfflineAt };
  localStorage.setItem(UNSENT_KEY, JSON.stringify([...read<Outage[]>(UNSENT_KEY, []), outage]));
  localStorage.removeItem(OPEN_OUTAGE_KEY);
  void sendOutages();
}

async function sendOutages() {
  const unsent = read<Outage[]>(UNSENT_KEY, []);
  if (unsent.length === 0) return;
  try {
    const res = await fetch("/api/offline/outages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: deviceId(), outages: unsent }),
    });
    if (!res.ok) return; // signed out, or the server refused: kept for next time
    const sent = new Set(unsent.map((o) => o.id));
    localStorage.setItem(UNSENT_KEY, JSON.stringify(read<Outage[]>(UNSENT_KEY, []).filter((o) => !sent.has(o.id))));
  } catch {
    /* offline again: kept for next time */
  }
}

/** Starts watching, once per tab. */
export function startConnectivity(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel("gch-connectivity");
    channel.onmessage = (e: MessageEvent<Connection>) => apply(e.data, false);
  }
  window.addEventListener("offline", reportOffline);
  window.addEventListener("online", () => void checkConnection());
  const lead = () => {
    leader = true;
    recordOutage(connection);
    void sendOutages();
    schedule();
  };
  if (navigator.locks) void navigator.locks.request("gch-connectivity-leader", () => (lead(), new Promise<never>(() => {})));
  else lead();
  void checkConnection();
}
