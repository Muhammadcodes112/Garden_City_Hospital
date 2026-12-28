/**
 * Step 54 E: this PC's receipt numbers. Every receipt the desk issues, online
 * or offline, takes its number from here: blocks of 200 the server reserved
 * for this cashier on this PC (src/lib/receipt-blocks.ts). Below 40 left, the
 * next block is reserved quietly while online. With none left and no
 * internet, a sale is refused in plain words, and the server is told when the
 * PC is back online.
 *
 * Kept in localStorage per cashier: numbers only. One number is handed out at
 * a time across tabs (a Web Lock), so two tabs never print the same number.
 */
import { deviceId, getConnection } from "@/lib/offline/connectivity";

/** As src/lib/receipt-blocks.ts: below this many left, reserve the next block. */
export const LOW_WATER = 40;

type Block = { id: string; first: number; last: number; next: number };
type State = { blocks: Block[]; exhausted: { at: string; refused: number } | null; returns: { n: number; reason: string }[] };

const key = (staffId: string) => `gch-receipt-blocks:${staffId}`;

function load(staffId: string): State | null {
  try {
    const raw = localStorage.getItem(key(staffId));
    return raw ? (JSON.parse(raw) as State) : null;
  } catch {
    return null;
  }
}
function save(staffId: string, s: State) {
  localStorage.setItem(key(staffId), JSON.stringify(s));
}

export class NoNumbersError extends Error {
  constructor() {
    super("This PC has no receipt numbers left and no internet to get more. Take payment on paper, or wait for the connection: the sale can't be printed until then.");
  }
}

export function remainingNumbers(staffId: string): number {
  return (load(staffId)?.blocks ?? []).reduce((n, b) => n + Math.max(0, b.last - b.next + 1), 0);
}

async function withLock<T>(staffId: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request(`gch-receipt-no:${staffId}`, fn) as Promise<T>;
}

/** The server's open blocks for this PC, merged with ours: ours may be further on (receipts not yet sent). */
function merge(local: State | null, server: Block[]): State {
  const mine = new Map((local?.blocks ?? []).map((b) => [b.id, b]));
  return {
    blocks: server.map((b) => ({ ...b, next: Math.max(b.next, mine.get(b.id)?.next ?? 0) })).sort((a, b) => a.first - b.first),
    exhausted: local?.exhausted ?? null,
    returns: local?.returns ?? [],
  };
}

async function fetchBlocks(method: "GET" | "POST"): Promise<Block[] | null> {
  try {
    const res =
      method === "GET"
        ? await fetch(`/api/cashier/blocks?deviceId=${deviceId()}`, { cache: "no-store" })
        : await fetch("/api/cashier/blocks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: deviceId() }) });
    if (!res.ok) return null;
    return ((await res.json()) as { blocks: Block[] }).blocks;
  } catch {
    return null;
  }
}

/**
 * While online: brings this PC's blocks in line with the server's (a block a
 * super admin closed is dropped), makes sure it holds at least LOW_WATER
 * numbers, and sends anything owed (numbers to return, a report of running
 * out). At desk open, when the connection returns, and when running low.
 */
export async function topUpNumbers(staffId: string): Promise<void> {
  if (getConnection() !== "online") return;
  await sendOwed(staffId);
  await withLock(staffId, async () => {
    const server = await fetchBlocks("GET");
    if (!server) return;
    save(staffId, merge(load(staffId), server));
    if (remainingNumbers(staffId) < LOW_WATER) {
      const more = await fetchBlocks("POST");
      if (more) save(staffId, merge(load(staffId), more));
    }
  });
}

async function sendOwed(staffId: string) {
  const s = load(staffId);
  if (!s) return;
  if (s.exhausted) {
    try {
      const res = await fetch("/api/cashier/blocks/exhausted", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: deviceId(), ...s.exhausted }) });
      if (res.ok) save(staffId, { ...load(staffId)!, exhausted: null });
    } catch {
      /* next time */
    }
  }
  const owed = load(staffId)?.returns ?? [];
  for (const reason of [...new Set(owed.map((r) => r.reason))]) {
    const numbers = owed.filter((r) => r.reason === reason).map((r) => r.n);
    try {
      const res = await fetch("/api/cashier/blocks/return", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: deviceId(), numbers, reason }) });
      if (res.ok) {
        const now = load(staffId)!;
        save(staffId, { ...now, returns: now.returns.filter((r) => !(r.reason === reason && numbers.includes(r.n))) });
      }
    } catch {
      /* next time */
    }
  }
}

/** The next number for a receipt. Throws NoNumbersError when there is none and no internet to get one. */
export async function takeReceiptNumber(staffId: string): Promise<number> {
  const n = await withLock(staffId, async () => {
    let s = load(staffId);
    let block = s?.blocks.find((b) => b.next <= b.last);
    if (!block && getConnection() === "online") {
      // A PC with no count yet asks where its blocks got to; with none left, it reserves one.
      if (!s) s = merge(null, (await fetchBlocks("GET")) ?? []);
      if (!s.blocks.some((b) => b.next <= b.last)) {
        const server = await fetchBlocks("POST");
        if (server) s = merge(s, server);
      }
      save(staffId, s);
      block = s.blocks.find((b) => b.next <= b.last);
    }
    if (!block && getConnection() === "online") throw new Error("The server gave no receipt numbers");
    if (!s || !block) {
      // Ran out with no internet: refused, and the super admins are told once the PC is back online.
      const base = s ?? { blocks: [], exhausted: null, returns: [] };
      save(staffId, { ...base, exhausted: { at: base.exhausted?.at ?? new Date().toISOString(), refused: (base.exhausted?.refused ?? 0) + 1 } });
      throw new NoNumbersError();
    }
    const taken = block.next;
    block.next += 1;
    save(staffId, s);
    return taken;
  });
  if (remainingNumbers(staffId) < LOW_WATER) void topUpNumbers(staffId);
  return n;
}

/**
 * A number taken for a receipt that will never exist: told to the server with
 * why (now, or when online). Then the blocks are checked: a refusal may mean
 * a super admin closed this PC's block.
 */
export async function returnReceiptNumber(staffId: string, n: number, reason: string): Promise<void> {
  await withLock(staffId, async () => {
    const s = load(staffId) ?? { blocks: [], exhausted: null, returns: [] };
    save(staffId, { ...s, returns: [...s.returns, { n, reason }] });
  });
  await topUpNumbers(staffId);
}
