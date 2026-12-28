/**
 * Step 54: the pages this PC keeps so they open with no internet (the service
 * worker, src/sw/sw.ts, answers from these caches when the network doesn't).
 *
 * Warming fetches a page as the signed-in user and stores it. Only the bare
 * pages in the user's sidebar are warmed: never a URL with a query (opening a
 * record logs "viewed" in the activity log), never a /new page (it creates a
 * draft), never an online-only page.
 */

// Must match src/sw/sw.ts.
export const PAGES_CACHE = "gch-pages";
export const RSC_CACHE = "gch-pages-rsc";

/** Online-only (Step 54 F): never kept, so an offline visit says so instead of showing stale figures. */
export const ONLINE_ONLY_PAGES = ["/finance", "/activity", "/settings", "/claims"];

const WARM_EVERY_MS = 60 * 60 * 1000;
const WARMED_KEY = "gch-pages-warmed";

export function isWarmable(href: string): boolean {
  if (!href.startsWith("/") || href.includes("?") || href.includes("#")) return false;
  if (href.startsWith("/api/") || href === "/sign-in" || href.endsWith("/new")) return false;
  return !ONLINE_ONLY_PAGES.some((p) => href === p || href.startsWith(`${p}/`));
}

function readWarmed(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(WARMED_KEY) || "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

/** Fetches and stores each page not stored in the last hour, one at a time. Quietly gives up offline. */
export async function warmPages(hrefs: string[]): Promise<void> {
  if (typeof caches === "undefined") return;
  const cache = await caches.open(PAGES_CACHE);
  const warmed = readWarmed();
  for (const href of hrefs.filter(isWarmable)) {
    if (Date.now() - (warmed[href] ?? 0) < WARM_EVERY_MS) continue;
    try {
      const res = await fetch(href, { credentials: "same-origin", redirect: "error", headers: { Accept: "text/html" } });
      if (!res.ok || !res.headers.get("content-type")?.includes("text/html")) continue;
      await cache.put(href, res);
      warmed[href] = Date.now();
      localStorage.setItem(WARMED_KEY, JSON.stringify(warmed));
    } catch {
      return; // offline or signed out: try again next time
    }
  }
}

/** The pages this PC can open offline. */
export async function savedPages(): Promise<string[]> {
  if (typeof caches === "undefined") return [];
  const cache = await caches.open(PAGES_CACHE);
  const keys = await cache.keys();
  return [...new Set(keys.map((r) => new URL(r.url).pathname).filter(isWarmable))].sort();
}

/**
 * On sign-out: the saved pages show the last person's screens, so they go.
 * (Unsynced work in IndexedDB is kept, filed under its author: docs/OFFLINE.md.)
 */
export async function forgetSavedPages(): Promise<void> {
  localStorage.removeItem(WARMED_KEY);
  if (typeof caches === "undefined") return;
  // Also Serwist's default caches (defaultCache in src/sw/sw.ts) that can hold a page or an API answer.
  await Promise.all([PAGES_CACHE, RSC_CACHE, "pages", "pages-rsc", "pages-rsc-prefetch", "others", "apis"].map((name) => caches.delete(name)));
}
