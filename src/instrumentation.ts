import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

/**
 * Every unhandled server error (pages, route handlers, server actions, proxy) goes to
 * Sentry; on Node it is also logged for Settings → Errors and emailed to the super
 * admins (Step 48, src/lib/error-report.ts). Redirects, 404s and refusals are not errors.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  // Sentry first, with nothing before it that can fail: the error must reach Sentry
  // even if the reporter below can't load. Redirects, 404s and refusals are skipped.
  const digest = typeof err === "object" && err !== null && "digest" in err ? String((err as { digest: unknown }).digest) : "";
  if (digest.startsWith("NEXT_")) return;
  if (typeof err === "object" && err !== null && Symbol.for("gch.error-reported") in err) return; // a payment alert already sent it
  Sentry.withScope((scope) => {
    scope.setTag("kind", "server");
    Sentry.captureRequestError(err, request, context);
  });
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { reportError } = await import("@/lib/error-report");
    await reportError(err, { kind: "server", route: context.routePath || request.path, sentAlready: true });
  } catch (e) {
    // Shows in the Vercel logs: the error log and alert email failed, Sentry already has it.
    console.error("[onRequestError] could not log or email this error:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  }
};
