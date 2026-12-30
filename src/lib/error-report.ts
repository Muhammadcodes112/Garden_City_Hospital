import "server-only";
import * as Sentry from "@sentry/nextjs";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { appErrors, user } from "@/db/schema";
import { emailProvider } from "@/lib/notifications/email";
import { shapeMessage } from "@/lib/sentry-scrub";

/**
 * Step 48: what the super admins hear about. Every report goes to Sentry (scrubbed
 * in beforeSend), into app_errors for Settings → Errors, and, for these kinds, an
 * email to every super admin, at most one per kind per 15 minutes:
 *   server       an unhandled server error (src/instrumentation.ts onRequestError)
 *   payment      a receipt, payment or void that failed to write
 *   transaction  a database transaction that failed in Postgres (src/db wrappers)
 * 404s, refusals and client network blips never get here.
 */
export type ErrorKind = "server" | "payment" | "transaction" | "test";

const LABEL: Record<ErrorKind, string> = {
  server: "Unhandled server error",
  payment: "A payment or receipt failed to save",
  transaction: "A database transaction failed",
  test: "Test alert",
};

const REPORTED = Symbol.for("gch.error-reported");
const EMAIL_EVERY_MS = 15 * 60 * 1000;
const lastEmailed = new Map<ErrorKind, number>(); // fallback when the database is the thing that's down

export function alreadyReported(err: unknown): boolean {
  return typeof err === "object" && err !== null && REPORTED in err;
}

/** Next's control flow (redirect, notFound, forbidden, unauthorized) is not an error. */
export function isControlFlow(err: unknown): boolean {
  const digest = typeof err === "object" && err !== null && "digest" in err ? String((err as { digest: unknown }).digest) : "";
  return digest.startsWith("NEXT_") || digest === "DYNAMIC_SERVER_USAGE";
}

export async function reportError(
  err: unknown,
  opts: { kind: ErrorKind; route?: string | null; role?: string | null; sentAlready?: boolean },
): Promise<void> {
  if (alreadyReported(err) || isControlFlow(err)) return;
  if (typeof err === "object" && err !== null) Object.defineProperty(err, REPORTED, { value: true });

  const role = opts.role ?? (Sentry.getIsolationScope().getScopeData().tags.role as string | undefined) ?? null;
  const route = opts.route ? opts.route.split("?")[0]! : null;
  const message = shapeMessage(err instanceof Error ? `${err.name}: ${err.message}` : String(err)) || "Unknown error";

  let sentryEventId: string | undefined;
  if (!opts.sentAlready) {
    sentryEventId = Sentry.withScope((scope) => {
      scope.setTag("kind", opts.kind);
      if (role) scope.setTag("role", role);
      if (route) scope.setTag("route", route);
      return Sentry.captureException(err);
    });
  }

  let rowId: string | null = null;
  try {
    const [row] = await db.insert(appErrors).values({ kind: opts.kind, route, role, message, sentryEventId }).returning({ id: appErrors.id });
    rowId = row?.id ?? null;
    // Step 57: the super admins are told in the app too, once a day per distinct error.
    const { notify } = await import("@/lib/notifications/in-app");
    await notify(db, { roles: [] }, {
      kind: "app_error",
      title: `Error: ${opts.kind}${route ? ` on ${route}` : ""}`,
      body: message.slice(0, 200),
      link: "/settings?tab=errors",
      relatedType: "app_error",
      relatedId: rowId ?? undefined,
      dedupeKey: `err:${opts.kind}:${route ?? ""}:${message.slice(0, 120)}:${new Date().toISOString().slice(0, 10)}`,
    });
  } catch {
    // The table may not exist yet, or the database is what broke. Sentry and email still go.
  }

  try {
    await emailSuperAdmins(opts.kind, { route, role, message, rowId });
  } catch {
    // An alert that can't be sent must never turn into a second error.
  }
}

/** Who alerts go to: every active super admin, else SUPER_ADMIN_EMAIL. */
async function superAdminRecipients(): Promise<string[]> {
  let to: string[] = [];
  try {
    const rows = await db
      .select({ email: user.email })
      .from(user)
      .where(and(eq(user.role, "super_admin"), ne(user.banned, true), isNull(user.deletedAt)));
    to = rows.map((r) => r.email).filter(Boolean);
  } catch {
    /* database down: fall back to the configured owner below */
  }
  if (to.length === 0 && process.env.SUPER_ADMIN_EMAIL) to = [process.env.SUPER_ADMIN_EMAIL];
  return to;
}

/** Step 54: a plain alert that isn't an error (a PC ran out of receipt numbers). Never throws. */
export async function alertSuperAdmins(subject: string, lines: string[]): Promise<void> {
  try {
    const to = await superAdminRecipients();
    const env = process.env.VERCEL_ENV ?? "development";
    const full = `Garden City Hospital${env === "production" ? "" : ` (${env})`}: ${subject}`;
    await Promise.all(to.map((addr) => emailProvider.sendEmail(addr, full, [...lines, "", "No patient data is included in this email."].join("\n"))));
  } catch (err) {
    console.error("[alert email] not sent:", err instanceof Error ? err.message : err);
  }
}

async function emailSuperAdmins(kind: ErrorKind, e: { route: string | null; role: string | null; message: string; rowId: string | null }) {
  const now = Date.now();
  if (now - (lastEmailed.get(kind) ?? 0) < EMAIL_EVERY_MS) return;
  // Across serverless instances: skip if another instance emailed about this kind recently.
  if (e.rowId) {
    try {
      const [recent] = await db
        .select({ id: appErrors.id })
        .from(appErrors)
        .where(and(eq(appErrors.kind, kind), gt(appErrors.emailedAt, new Date(now - EMAIL_EVERY_MS))))
        .limit(1);
      if (recent) return;
    } catch {
      /* fall through on the in-memory throttle */
    }
  }
  const to = await superAdminRecipients();
  if (to.length === 0) return;

  const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(new Date(now));
  const base = process.env.BETTER_AUTH_URL ?? "";
  const env = process.env.VERCEL_ENV ?? "development";
  const subject = `Garden City Hospital${env === "production" ? "" : ` (${env})`}: ${LABEL[kind]}`;
  const text = [
    `${LABEL[kind]} at ${when}.`,
    "",
    `Where: ${e.route ?? "unknown"}`,
    `Role: ${e.role ?? "unknown"}`,
    `Error: ${e.message}`,
    "",
    `Recent errors: ${base}/settings?tab=errors`,
    "Full details are in Sentry. No patient data is included in this email.",
    "You won't get another email about this kind of error for 15 minutes.",
  ].join("\n");
  const results = await Promise.all(to.map((addr) => emailProvider.sendEmail(addr, subject, text)));
  const failed = results.filter((r) => !r.success);
  if (failed.length > 0) {
    // Shows in the Vercel logs; addresses are masked because Resend's reasons can name them.
    const reasons = [...new Set(failed.map((r) => (r.error ?? "unknown").replace(/\S+@\S+/g, "[email]")))];
    console.error(`[alert email] ${failed.length} of ${results.length} not sent: ${reasons.join("; ")}`);
  }
  if (!results.some((r) => r.success)) return; // nothing went out: the next error tries again
  lastEmailed.set(kind, now);
  if (e.rowId) {
    await db.update(appErrors).set({ emailedAt: new Date(now) }).where(eq(appErrors.id, e.rowId)).catch(() => {});
  }
}

/**
 * Wrap a payment, receipt or void write: a throw is reported as `payment`
 * (Sentry, the log, an email) and rethrown, so the caller fails exactly as before.
 */
export async function withPaymentAlert<T>(where: { route: string; role: string }, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    await reportError(err, { kind: "payment", ...where });
    throw err;
  }
}

/**
 * A failure Postgres reported, or a lost connection: worth an alert. An error
 * the app threw itself inside a transaction (a validation refusal) is not, and
 * nor are integrity violations (class 23), which callers catch and explain.
 */
export function isDatabaseFailure(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    const code = typeof e.code === "string" ? e.code : "";
    if (/^[0-9A-Z]{5}$/.test(code)) return !code.startsWith("23");
    if (/^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|CONNECT_TIMEOUT|CONNECTION_)/.test(code)) return true;
  }
  return false;
}

/** The last 50, newest first, for Settings → Errors. null when the table isn't there yet. */
export async function recentErrors(limit = 50) {
  try {
    return await db.select().from(appErrors).orderBy(desc(appErrors.occurredAt)).limit(limit);
  } catch (err) {
    if (/app_errors/.test(String((err as { message?: string })?.message ?? "")) || (err as { cause?: { code?: string } })?.cause?.code === "42P01") return null;
    throw err;
  }
}

export function errorsInLastDay(rows: { occurredAt: Date }[]): number {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  return rows.filter((e) => e.occurredAt.getTime() > dayAgo).length;
}

/** Is the database answering right now? Used by /api/health and the Errors tab. */
export async function databaseAnswers(timeoutMs = 8000): Promise<boolean> {
  try {
    await Promise.race([
      db.execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}
