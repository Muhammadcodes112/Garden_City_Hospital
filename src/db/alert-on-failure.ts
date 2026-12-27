/**
 * Step 48: a transaction that fails in Postgres (or loses its connection) is
 * reported (Sentry, Settings → Errors, an email to the super admins) and rethrown
 * unchanged. Errors the app throws itself to roll back are not reported.
 */
export function alertOnFailedTransactions<T extends { transaction: (...args: never[]) => Promise<unknown> }>(client: T): T {
  const original = client.transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;
  (client as { transaction: unknown }).transaction = async (...args: unknown[]) => {
    try {
      return await original(...args);
    } catch (err) {
      try {
        const { isDatabaseFailure, reportError } = await import("@/lib/error-report");
        if (isDatabaseFailure(err)) await reportError(err, { kind: "transaction" });
      } catch {
        // Outside the app (scripts) the reporter isn't loadable; the original error still throws.
      }
      throw err;
    }
  };
  return client;
}

