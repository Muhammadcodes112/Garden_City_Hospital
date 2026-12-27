import * as Sentry from "@sentry/nextjs";
import { scrubBreadcrumb, scrubEvent } from "@/lib/sentry-scrub";

// Step 48: production / preview from Vercel; "development" locally. No tracing
// (spans carry URLs). Network blips and stale-chunk reloads are not bugs.
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? "development",
  tracesSampleRate: 0,
  // Collect nothing about the person or their data; src/lib/sentry-scrub.ts is the second line.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: { allow: ["user-agent"] }, response: false },
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
    stackFrameVariables: false,
    genAI: { inputs: false, outputs: false },
    graphQL: { document: false, variables: false },
  },
  ignoreErrors: [/Failed to fetch/i, /NetworkError/i, /Load failed/i, /network request failed/i, /ChunkLoadError/i, /Loading chunk \d+ failed/i, /AbortError/i],
  beforeSend: (event) => scrubEvent(event as unknown as Record<string, unknown>) as never,
  beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb as unknown as Record<string, unknown>) as never,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
