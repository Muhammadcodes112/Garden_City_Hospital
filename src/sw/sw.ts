/// <reference lib="esnext" />
/// <reference lib="webworker" />
/**
 * Step 54: the service worker, served at /serwist/sw.js (src/app/serwist/[path]/route.ts).
 * It lets the app open with no internet: the built JS and CSS, fonts and logo
 * are precached at install; a page loaded online is kept so it opens offline.
 *
 * Writes never go through here: forms and receipts are queued in IndexedDB
 * and sent by the sync queue with an idempotency key (docs/OFFLINE.md).
 * Built by esbuild with its own tsconfig (src/sw/tsconfig.json).
 */
import { defaultCache } from "@serwist/turbopack/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

// Must match src/lib/offline/page-cache.ts.
const PAGES = "gch-pages";
const RSC = "gch-pages-rsc";

// A router with dead fibre behind it makes a request hang rather than fail:
// give the network this long, then answer from what this PC saved.
const NETWORK_TIMEOUT_SECONDS = 4;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    // The connection check must always be a real request.
    { matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname === "/api/health", handler: new NetworkOnly() },
    // A page: the network when it answers, else this PC's last copy.
    {
      matcher: ({ request, sameOrigin, url }) => sameOrigin && request.mode === "navigate" && !url.pathname.startsWith("/api/"),
      handler: new NetworkFirst({
        cacheName: PAGES,
        networkTimeoutSeconds: NETWORK_TIMEOUT_SECONDS,
        matchOptions: { ignoreVary: true },
        plugins: [new ExpirationPlugin({ maxEntries: 64, maxAgeSeconds: 7 * 24 * 3600 })],
      }),
    },
    // The data behind an in-app link (React Server Components).
    {
      matcher: ({ request, sameOrigin, url }) => sameOrigin && request.headers.get("RSC") === "1" && !url.pathname.startsWith("/api/"),
      handler: new NetworkFirst({
        cacheName: RSC,
        networkTimeoutSeconds: NETWORK_TIMEOUT_SECONDS,
        plugins: [new ExpirationPlugin({ maxEntries: 64, maxAgeSeconds: 7 * 24 * 3600 })],
      }),
    },
    // Server Actions and other writes are never answered from a cache.
    { matcher: ({ request }) => request.method !== "GET", handler: new NetworkOnly() },
    ...defaultCache,
  ],
  fallbacks: {
    entries: [{ url: "/offline", matcher: ({ request }) => request.destination === "document" }],
  },
});

serwist.addEventListeners();
