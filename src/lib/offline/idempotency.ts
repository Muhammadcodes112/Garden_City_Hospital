import "server-only";
import { eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { clientOps } from "@/db/schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type OpResult = { status: number; body: unknown };

/** How long an answer is kept for retries: far past any outage this is built for (a day). */
export const KEEP_ANSWERS_DAYS = 30;

/**
 * Step 54: runs a write from a PC's queue at most once per key.
 *
 * The key is claimed, the write done and its answer stored in ONE transaction:
 *   - a retry after a timeout finds the key and gets the stored answer, with
 *     nothing written again;
 *   - two copies of a request arriving together: the second waits on the key's
 *     row lock until the first commits, then gets the first's answer;
 *   - a write that throws rolls back with its key, so a retry runs it for real.
 * A key another member of staff used is refused, never answered.
 */
export async function runOnce(key: string, userId: string, kind: string, op: (tx: Tx) => Promise<OpResult>): Promise<OpResult & { replayed: boolean }> {
  return db.transaction(async (tx) => {
    const claimed = await tx.insert(clientOps).values({ key, userId, kind, status: 0, response: {} }).onConflictDoNothing().returning({ key: clientOps.key });
    if (claimed.length === 0) {
      const [prev] = await tx.select().from(clientOps).where(eq(clientOps.key, key));
      if (!prev || prev.userId !== userId) return { status: 409, body: { error: "That request id is already used" }, replayed: false };
      return { status: prev.status, body: prev.response, replayed: true };
    }
    const result = await op(tx);
    await tx.update(clientOps).set({ status: result.status, response: result.body as object }).where(eq(clientOps.key, key));
    return { ...result, replayed: false };
  });
}

/** Daily (the expire-drafts cron): answers older than KEEP_ANSWERS_DAYS go. */
export async function pruneClientOps(): Promise<number> {
  const gone = await db.delete(clientOps).where(lt(clientOps.createdAt, sql`now() - make_interval(days => ${KEEP_ANSWERS_DAYS})`)).returning({ key: clientOps.key });
  return gone.length;
}
