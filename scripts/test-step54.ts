/**
 * Step 54, phase 1: the app opens offline, knows when it is offline, and
 * counts outages.
 *
 *   npx tsx --conditions=react-server scripts/test-step54.ts
 *       the warm-up rules, the connection check driven through an outage with a
 *       fake network, and the wiring. No database. Checks the built service
 *       worker too if .next/ has a build (`next build` first).
 *   STEP54_DB=1, run through the Neon-branch wrapper:
 *       also stores an outage twice and checks it is there once. Refuses live.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
let fail = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

// --- A browser, enough of one --------------------------------------------------
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};
const events = new Map<string, () => void>();
g.window = { addEventListener: (t: string, f: () => void) => events.set(t, f) };
// "up": the server answers. "down": refused at once (cable out). "hang": the router is up, the fibre isn't.
let network: "up" | "down" | "hang" = "up";
const posted: { url: string; body: unknown }[] = [];
g.fetch = async (url: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => {
  if (network === "down") throw new TypeError("Failed to fetch");
  if (network === "hang") {
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))));
  }
  if (init?.method === "POST") posted.push({ url, body: JSON.parse(init.body ?? "null") });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

async function main() {
  const { isWarmable } = await import("../src/lib/offline/page-cache");
  for (const [href, want] of [
    ["/cashier", true],
    ["/patients", true],
    ["/lab", true],
    ["/lab?recordId=abc", false], // opening a record logs "viewed"
    ["/prescription/new", false], // creates a draft
    ["/finance", false], // online-only
    ["/settings", false],
    ["/activity", false],
    ["/api/health", false],
    ["/sign-in", false],
  ] as const) check(`warmable ${href}`, isWarmable(href) === want);

  const c = await import("../src/lib/offline/connectivity");
  let backOnline = 0;
  c.whenOnline(() => backOnline++);
  c.startConnectivity();
  await c.checkConnection();
  check("opens online", c.getConnection() === "online");
  check("'online' hook ran at open", backOnline === 1);
  check("a device id is made and kept", /^[0-9a-f-]{36}$/.test(c.deviceId()) && c.deviceId() === c.deviceId());

  network = "hang";
  const t0 = Date.now();
  await c.checkConnection();
  check("router up, fibre dead: Offline, not Online", c.getConnection() === "offline");
  check("...decided within the 5-second probe timeout", Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
  check("an outage is opened", store.has("gch-outage-open"));

  network = "down";
  await c.checkConnection();
  check("still offline, same outage", c.getConnection() === "offline" && JSON.parse(store.get("gch-outage-open")!).id);

  network = "up";
  events.get("online")?.();
  await c.checkConnection();
  check("'online' event + a real answer: Online", c.getConnection() === "online");
  check("'online' hook ran on return", backOnline === 2);
  await new Promise((r) => setTimeout(r, 50));
  const sent = posted.find((p) => p.url === "/api/offline/outages")?.body as { deviceId: string; outages: { id: string; startedAt: string; endedAt: string }[] } | undefined;
  check("the outage was sent with this PC's id", sent?.deviceId === c.deviceId() && sent?.outages.length === 1);
  check("...with a start and an end", Boolean(sent && new Date(sent.outages[0]!.endedAt) >= new Date(sent.outages[0]!.startedAt)));
  check("...and forgotten once the server had it", !store.has("gch-outage-open") && (store.get("gch-outages-unsent") ?? "[]") === "[]");

  c.reportOffline();
  check("a failed save is believed at once", c.getConnection() === "offline");

  // --- Wiring ---------------------------------------------------------------
  const sw = read("src/sw/sw.ts");
  check("sw: the connection check is never cached", /url\.pathname === "\/api\/health", handler: new NetworkOnly\(\)/.test(sw));
  check("sw: pages fall back to the saved copy after 4 seconds", sw.includes("NETWORK_TIMEOUT_SECONDS = 4") && sw.includes("networkTimeoutSeconds: NETWORK_TIMEOUT_SECONDS"));
  check("sw: writes never come from a cache", sw.includes('request.method !== "GET", handler: new NetworkOnly()'));
  check("sw: unsaved pages show /offline", sw.includes('url: "/offline"'));
  check("sw: cache names match the page cache", read("src/lib/offline/page-cache.ts").includes('PAGES_CACHE = "gch-pages"') && sw.includes('PAGES = "gch-pages"'));
  const provider = read("src/components/offline/offline-provider.tsx");
  check("no reload when the connection returns", provider.includes("reloadOnOnline={false}"));
  check("no re-fetch of visited pages (a /new page makes a draft)", provider.includes("cacheOnNavigation={false}"));
  check("health probe skips the database", read("src/app/api/health/route.ts").includes('searchParams.has("probe")'));
  check("outages stored once per id", read("src/app/api/offline/outages/route.ts").includes("onConflictDoNothing"));
  const shell = read("src/components/layout/app-shell.tsx");
  check("pill in the app bar, staff only", shell.includes("staff ? <ConnectionPill") && shell.includes('sidebar.role !== "patient"'));
  check("sign-out forgets saved pages (both buttons)", shell.includes("await forgetSavedPages()") && read("src/components/layout/user-menu.tsx").includes("await forgetSavedPages()"));
  check("pill words", read("src/components/offline/connection-pill.tsx").includes("`Offline — ${waiting ? items : \"nothing waiting\"}`"));
  check("Settings has an Offline tab", read("src/app/(staff)/(super)/settings/page.tsx").includes('id: "offline"'));
  check("OFFLINE.md says the store is not encrypted", /NOT encrypted/.test(read("docs/OFFLINE.md")) && read("docs/OFFLINE.md").includes("separate Windows account"));

  // --- The built worker, if there is a build ---------------------------------
  const built = join(ROOT, ".next/server/app/serwist");
  const swFile = existsSync(built) ? readdirSync(built, { recursive: true }).map(String).find((f) => f.endsWith("sw.js.body") || f.endsWith("sw.js")) : undefined;
  if (swFile) {
    const js = readFileSync(join(built, swFile), "utf8");
    check("built worker precaches /offline", js.includes('"/offline"'));
    check("built worker precaches the logo and fonts", js.includes("/brand/logo-mark.svg") && js.includes(".woff2"));
    check("built worker leaves out the test PDFs", !js.includes("pdf-checks"));
  } else console.log("  (no build found: built-worker checks skipped)");

  if (process.env.STEP54_DB === "1") await onBranch();
  else console.log("  (database checks skipped: set STEP54_DB=1 and run through the Neon-branch wrapper)");
  console.log(`\nStep 54: ${passed} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

async function onBranch() {
  const liveLine = read(".env").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
  const liveHost = liveLine ? new URL(liveLine.slice(13).trim().replace(/^["']|["']$/g, "")).hostname.replace("-pooler", "") : "";
  if (!liveHost || new URL(process.env.DATABASE_URL!).hostname.replace("-pooler", "") === liveHost) {
    console.log("  REFUSING the database checks: DATABASE_URL is live. Run through the branch wrapper.");
    fail++;
    return;
  }
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { deviceOutages } = await import("../src/db/schema");
  const id = crypto.randomUUID();
  const row = { id, deviceId: crypto.randomUUID(), startedAt: new Date(Date.now() - 3600_000), endedAt: new Date() };
  try {
    await db.insert(deviceOutages).values(row).onConflictDoNothing({ target: deviceOutages.id });
    await db.insert(deviceOutages).values(row).onConflictDoNothing({ target: deviceOutages.id });
    const got = await db.select().from(deviceOutages).where(eq(deviceOutages.id, id));
    check("an outage sent twice is stored once", got.length === 1);
    const { outageMonths } = await import("../src/lib/outages");
    const months = await outageMonths();
    check("the monthly summary counts it", Boolean(months?.[0] && months[0].outages >= 1 && months[0].longestMinutes >= 59));
  } finally {
    await db.delete(deviceOutages).where(eq(deviceOutages.id, id));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
