import "server-only";
import * as Sentry from "@sentry/nextjs";
import vercel from "../../vercel.json";

/**
 * Step 48: a Sentry cron monitor for a Vercel cron route. Sentry alerts when the
 * job fails (throws or answers 5xx), runs too long, or doesn't run at all. Only
 * "started / finished / failed" is sent, never the job's data.
 *
 * Explicit check-ins rather than the SDK's vercelCronsMonitoring option: that one
 * records results on tracing spans, and tracing is off in this app, so jobs would
 * never be marked finished. Only Vercel's own cron calls check in, so a stranger
 * hitting the URL (and getting a 401) never raises an alarm.
 *
 * The free Sentry plan includes one cron monitor: only appointment-reminders uses this.
 */
export async function monitorCron(path: string, request: Request, run: () => Promise<Response>): Promise<Response> {
  const schedule = vercel.crons.find((c) => c.path === path)?.schedule;
  if (!schedule || !request.headers.get("user-agent")?.includes("vercel-cron")) return run();

  const monitorSlug = path.replace(/^\/api\/cron\//, "cron-");
  const monitorConfig = {
    schedule: { type: "crontab" as const, value: schedule },
    timezone: "Etc/UTC", // Vercel runs crons in UTC
    checkinMargin: 10, // minutes late before it counts as missed
    maxRuntime: 5, // minutes; the route's maxDuration is far shorter
    failureIssueThreshold: 1,
    recoveryThreshold: 1,
  };
  const started = Date.now();
  const checkInId = Sentry.captureCheckIn({ monitorSlug, status: "in_progress" }, monitorConfig);
  const finish = async (status: "ok" | "error") => {
    Sentry.captureCheckIn({ checkInId, monitorSlug, status, duration: (Date.now() - started) / 1000 }, monitorConfig);
    await Sentry.flush(2000);
  };
  try {
    const res = await run();
    await finish(res.status >= 500 ? "error" : "ok");
    return res;
  } catch (err) {
    await finish("error");
    throw err;
  }
}
