/**
 * Step 54, phase 1: the app opens offline, knows when it is offline, and
 * counts outages. Phase 2: forms save to the PC first and sync with an
 * idempotency key and a version check. Phase 3: receipt numbers come from
 * blocks of 200 per cashier PC, and a sale made offline is accepted as printed.
 * Phase 4: hospital numbers from blocks of 50 per registering PC; a patient
 * registered offline is accepted as written on the folder. Phase 5: a
 * prescription dispensed offline is recorded whatever changed meanwhile, with
 * the differences, and listed for a stock reconciliation; the online-only
 * controls are greyed out with the reason.
 *
 *   npx tsx --conditions=react-server scripts/test-step54.ts
 *       the warm-up rules, the connection check driven through an outage with a
 *       fake network, and the wiring. No database. Checks the built service
 *       worker too if .next/ has a build (`next build` first).
 *   STEP54_DB=1, run through the Neon-branch wrapper:
 *       also stores an outage twice and checks it is there once, and drives the
 *       form sync through replays, a two-PC conflict, a choice and completion.
 *       Refuses live.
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
  check("Settings has an Offline tab", read("src/app/(staff)/settings/page.tsx").includes('id: "offline"'));
  // Phase 2: the queue.
  const { backoffMs, MAX_ATTEMPTS } = await import("../src/lib/offline/sync");
  check("backoff 30s, 1m, 2m, 4m", [1, 2, 3, 4].map(backoffMs).join() === "30000,60000,120000,240000");
  check("backoff capped at 10 minutes", backoffMs(20) === 600_000);
  check("failed after 5 attempts", MAX_ATTEMPTS === 5);
  const syncSrc = read("src/lib/offline/sync.ts");
  check("every request carries the idempotency key", syncSrc.includes("key: `${sent.id}:${sent.rev}`"));
  check("a choice, a retry or a refused completion is a new key", (syncSrc.match(/rev: x\.rev \+ 1/g) ?? []).length === 3);
  check("oldest first", read("src/lib/offline/store.ts").includes("a.created_at.localeCompare(b.created_at)"));
  check("store keeps the spec's fields", ["id", "type", "payload", "created_by", "created_at", "device_id", "sync_state", "attempts", "last_error"].every((f) => new RegExp(`(\\n  |\\{ |; )${f}: `).test(read("src/lib/offline/store.ts"))));
  check("store reads only the signed-in person's work", read("src/lib/offline/store.ts").includes('getAllFromIndex("outbox", "by_staff", staffId)'));
  check("store deletes after 7 days", read("src/lib/offline/store.ts").includes("KEEP_DAYS = 7"));
  check("sync runs when the connection returns", syncSrc.includes("whenOnline(() => void syncNow(staffId))"));
  check("sync runs every 2 minutes with work waiting", syncSrc.includes("EVERY_MS = 120_000"));
  const statusSrc = read("src/components/forms/save-status.tsx");
  check("form status words", statusSrc.includes("Saved on this PC") && statusSrc.includes("Syncing…") && statusSrc.includes("Saved online ✓"));
  check("pill counts this person's waiting work", read("src/components/layout/app-shell.tsx").includes("<ConnectionPill staffId={sidebar.userId} />"));
  for (const f of ["src/components/lab/lab-form-editor.tsx", "src/components/prescription/prescription-form-editor.tsx", "src/components/medical-report/medical-report-editor.tsx"]) {
    const src = read(f);
    // Step 62: the prescription and report pass what they complete (signed): autosave.complete({ ... }).
    check(`${f.split("/").pop()} saves through the queue`, src.includes("useFormAutosave({") && src.includes("autosave.complete(") && !/save(Lab|Prescription|MedicalReport)Form\(/.test(src));
  }
  check("new forms start on the PC", read("src/lib/routes.ts").includes("return `${FORM_ROUTES[type]}/draft`;"));
  check("draft pages are warmable", isWarmable("/lab/draft") && isWarmable("/medical-report/draft"));
  check("the version is bumped by the database, not the app", read("scripts/migrate-step54.ts").includes("CREATE TRIGGER form_records_version"));
  check("sync endpoint answers retries from client_ops", read("src/app/api/offline/sync/route.ts").includes("runOnce(key"));

  // --- Phase 3: receipt numbers -----------------------------------------------
  check("blocks of 200, more reserved below 40", read("src/lib/receipt-blocks.ts").includes("BLOCK_SIZE = 200") && read("src/lib/offline/receipt-numbers.ts").includes("LOW_WATER = 40"));
  check("the receipt route requires the PC's number", read("src/app/api/cashier/receipts/route.ts").includes('typeof body?.receiptNo !== "number"'));
  check("account payments require it", read("src/lib/actions/cashier.ts").includes('typeof n?.receiptNo !== "number"'));
  check("bill settlement requires it", read("src/lib/actions/admissions.ts").includes('typeof input.receiptNo !== "number"'));
  check("one number at a time across tabs", read("src/lib/offline/number-blocks.ts").includes("navigator.locks.request(`${cfg.lock}:${staffId}`") && read("src/lib/offline/receipt-numbers.ts").includes('lock: "gch-receipt-no"'));
  const desk = read("src/components/cashier/cashier-desk.tsx");
  check("the desk sells offline from its block", desk.includes("await takeReceiptNumber(staffId)") && desk.includes("await issueOnPc(body, finalMode)"));
  check("the desk greys out what needs the internet", (desk.match(/disabled=\{offline/g) ?? []).length >= 4 && desk.includes("!offline && Boolean(shift) && postsToAccount"));
  check("the shift can't close with receipts on the PC", desk.includes("still on this PC. Close the shift once"));
  check("a refused sale returns its number", desk.includes("returnReceiptNumber(staffId, receiptNo, `Sale refused:"));
  check("the cashier area works offline", read("src/app/(cashier)/layout.tsx").includes('<OfflineProvider staffId={session.user.id} hrefs={["/cashier"]}>'));

  // --- Phase 4: hospital numbers and offline registration ---------------------
  const { hospitalNoText } = await import("../src/lib/offline/hospital-numbers");
  check("hospital numbers read GCSH/<year>/<count>", hospitalNoText(10001, new Date("2026-06-01T12:00:00Z")) === "GCSH/2026/10001");
  check("...the year by Lagos time at New Year", hospitalNoText(10002, new Date("2026-12-31T23:30:00Z")) === "GCSH/2027/10002");
  check("blocks of 50", read("src/lib/hospital-number-blocks.ts").includes("HOSPITAL_BLOCK_SIZE = 50"));
  check("the count starts at 10001", read("scripts/migrate-step54.ts").includes("CREATE SEQUENCE IF NOT EXISTS hospital_no_seq START 10001"));
  const reg = read("src/components/patients/register-patient-modal.tsx");
  check("registration takes the PC's number", reg.includes("await takeHospitalNumber(staffId)") && reg.includes("blockNo, deviceId: deviceId()"));
  check("offline, registration is saved on the PC", reg.includes("await saveOnPc(") && reg.includes("Write ${hospitalNo} on"));
  check("offline, adding to an existing account is greyed out", reg.includes('disabled={m === "existing" && (offline || Boolean(correcting))}'));
  check("a registration on the PC can be corrected before it goes", reg.includes("await correctPatient(correcting.id") && read("src/components/patients/patients-view.tsx").includes("<LocalRegistrations"));
  check("a refused or abandoned registration gives its number back", reg.includes("Registration refused:") && reg.includes("Registration abandoned before it was made"));
  check("the route requires a number for a new account", read("src/lib/patient-registration.ts").includes("This page is out of date. Reload it to register patients."));

  // --- Phase 5 wiring -----------------------------------------------------------
  const pharm = read("src/components/pharmacy/pharmacy-view.tsx");
  check("offline Dispense saves to the PC", pharm.includes("void dispenseOffline(rx,") && pharm.includes("await queueDispense(staffId, rx.prescriptionId"));
  check("...and the prescription leaves this PC's queue", pharm.includes("queue.filter((rx) => !onPc.some((r) => r.record_id === rx.prescriptionId))"));
  check("stock controls are greyed out offline with the reason", (pharm.match(/title=\{offline \? STOCK_NEEDS_INTERNET/g) ?? []).length >= 3 && (pharm.match(/title=\{offlineTitle\}/g) ?? []).length === 3);
  check("the queue sends a dispense to the sync route", read("src/lib/offline/sync.ts").includes('kind: "dispense"'));
  check("the sync route records it once per key", read("src/app/api/offline/sync/route.ts").includes('runOnce(key, session.user.id, "dispense"'));
  check("Settings → Offline lists dispenses to reconcile", read("src/components/admin/offline-view.tsx").includes("<ReconciledButton dispenseId={d.id} />"));
  check("online-only pages are greyed in the sidebar", read("src/components/layout/nav-links.tsx").includes("offline && ONLINE_ONLY_PAGES.includes(item.href)"));
  check("prices can't be changed offline", (read("src/components/admin/price-list-view.tsx").match(/offline \? NEEDS_INTERNET/g) ?? []).length === 3);
  check("sign-in says it needs the internet", read("src/app/(public)/sign-in/page.tsx").includes("No internet: signing in needs it."));
  const { parseOfflineDispense } = await import("../src/lib/offline/dispense-input");
  const okBody = { id: crypto.randomUUID(), prescriptionId: crypto.randomUUID(), patientName: "A", dispensedAt: new Date().toISOString(), lines: [{ drugId: crypto.randomUUID(), name: "X", quantity: 2 }] };
  check("a whole dispense parses", parseOfflineDispense(okBody)?.lines.length === 1);
  check("a dispense with a bad line is refused, not half-recorded", parseOfflineDispense({ ...okBody, lines: [...okBody.lines, { drugId: "x", quantity: 1 }] }) === null);
  check("a dispense with no quantity is refused", parseOfflineDispense({ ...okBody, lines: [{ drugId: crypto.randomUUID(), name: "X", quantity: 0 }] }) === null);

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
  await formSyncOnBranch();
  await receiptBlocksOnBranch();
  await registrationOnBranch();
  await dispenseOnBranch();
}

/**
 * Phase 5 on the branch, inside one transaction rolled back at the end: stock
 * movements can only be voided, never deleted, so nothing is committed.
 */
async function dispenseOnBranch() {
  const { and, eq, inArray, isNull, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { formRecords, inventoryItems, offlineDispenses, stockMovements, user } = await import("../src/db/schema");
  const { applyOfflineDispense } = await import("../src/lib/offline/dispense-sync");
  class Rollback extends Error {}

  const [pharmacist] = await db.select({ id: user.id, name: user.name, role: user.role }).from(user).where(inArray(user.role, ["pharmacist", "super_admin"])).limit(1);
  const [rx] = await db
    .select({ id: formRecords.id, patientId: formRecords.patientId })
    .from(formRecords)
    .where(and(eq(formRecords.type, "prescription"), eq(formRecords.status, "completed"), sql`not exists (select 1 from stock_movements m where m.prescription_id = form_records.id and m.voided_at is null)`))
    .limit(1);
  // Two drugs: inside the transaction one is put under stock control (no batch, so its count goes below zero), the other taken out.
  const [stocked, unstocked] = await db.select({ id: inventoryItems.id, name: inventoryItems.name }).from(inventoryItems).limit(2);
  if (!pharmacist || !rx || !stocked || !unstocked) {
    check("branch has a pharmacist, an undispensed prescription and two drugs", false, JSON.stringify({ pharmacist: !!pharmacist, rx: !!rx, drugs: !!unstocked }));
    return;
  }
  const actor = { id: pharmacist.id, name: pharmacist.name, role: pharmacist.role as "pharmacist" };
  const input = (over: Partial<Parameters<typeof applyOfflineDispense>[2]> = {}) => ({
    id: crypto.randomUUID(),
    deviceId: "test-pc",
    prescriptionId: rx.id,
    patientId: rx.patientId,
    patientName: "Steptest Offline",
    dispensedAt: new Date(Date.now() - 3600_000).toISOString(),
    lines: [{ drugId: stocked.id, name: stocked.name, quantity: 2 }],
    ...over,
  });
  try {
    await db.transaction(async (tx) => {
      await tx.update(inventoryItems).set({ isStocked: true }).where(eq(inventoryItems.id, stocked.id));
      await tx.update(inventoryItems).set({ isStocked: false }).where(eq(inventoryItems.id, unstocked.id));
      const movements = async () =>
        (await tx.select({ n: sql<number>`count(*)::int` }).from(stockMovements).where(and(eq(stockMovements.prescriptionId, rx.id), isNull(stockMovements.voidedAt))))[0]!.n;

      const first = input();
      const r1 = await applyOfflineDispense(tx, actor, first);
      const flags1 = (r1.body as { flags: string[] }).flags;
      check("an offline dispense is recorded", r1.status === 200 && (await movements()) >= 1, JSON.stringify(r1.body));
      const [row] = await tx.select().from(offlineDispenses).where(eq(offlineDispenses.id, first.id));
      check("...listed for reconciliation, unreconciled", Boolean(row && row.reconciledAt === null));
      check("...dated when it was handed over", Boolean(row && Math.abs(row.clientDispensedAt.getTime() - new Date(first.dispensedAt).getTime()) < 1000));
      check("...with no 'handed over twice' on a first dispense", !flags1.some((f) => f.includes("handed over twice")), flags1.join(" | "));
      check("...and the count below zero written down, not refused", flags1.some((f) => f.includes("needs reconciling")), flags1.join(" | "));
      const [mv] = await tx.select({ movedAt: stockMovements.movedAt }).from(stockMovements).where(eq(stockMovements.prescriptionId, rx.id)).limit(1);
      check("...its stock movement dated the same", Boolean(mv && Math.abs(mv.movedAt.getTime() - new Date(first.dispensedAt).getTime()) < 1000));

      const before = await movements();
      const again = await applyOfflineDispense(tx, actor, { ...first });
      check("the same hand-over again records nothing more", again.status === 200 && (await movements()) === before);

      const second = await applyOfflineDispense(tx, actor, input());
      check("a second hand-over of the same prescription is recorded, flagged as twice", second.status === 200 && (second.body as { flags: string[] }).flags.some((f) => f.includes("handed over twice")));

      const notCounted = await applyOfflineDispense(tx, actor, input({ lines: [{ drugId: unstocked.id, name: "Unstocked drug", quantity: 1 }] }));
      check("a drug not under stock control is flagged, not counted", notCounted.status === 200 && (notCounted.body as { flags: string[] }).flags.some((f) => f.includes("not under stock control")));

      const future = input({ dispensedAt: new Date(Date.now() + 86_400_000).toISOString() });
      await applyOfflineDispense(tx, actor, future);
      const [f] = await tx.select({ at: offlineDispenses.clientDispensedAt }).from(offlineDispenses).where(eq(offlineDispenses.id, future.id));
      check("a PC clock running fast doesn't date stock into the future", Boolean(f && f.at.getTime() <= Date.now() + 1000));

      const refused = await applyOfflineDispense(tx, { ...actor, role: "doctor" as never }, input());
      check("only the pharmacy can send one", refused.status === 403);

      const open = await tx.select({ id: offlineDispenses.id }).from(offlineDispenses).where(isNull(offlineDispenses.reconciledAt));
      check("every one of them waits for a reconciliation", open.filter((o) => o.id === first.id).length === 1 && open.length >= 4);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const left = await db.select({ id: offlineDispenses.id }).from(offlineDispenses).where(eq(offlineDispenses.patientName, "Steptest Offline"));
  check("nothing from the test was kept", left.length === 0);
}

/**
 * Phase 4 on the branch, through the function POST /api/patients calls:
 * committed (registration uses the shared connection) and deleted afterwards.
 */
async function registrationOnBranch() {
  const { and, eq, ilike, inArray, isNotNull, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const schema = await import("../src/db/schema");
  const { reserveHospitalBlock, deviceHospitalBlocks, returnHospitalNumbers, formatHospitalNo, HOSPITAL_BLOCK_SIZE } = await import("../src/lib/hospital-number-blocks");
  const { registerFromRequest } = await import("../src/lib/patient-registration");

  const [who] =
    (await db.select({ id: schema.user.id, name: schema.user.name, role: schema.user.role }).from(schema.user).where(eq(schema.user.role, "reception")).limit(1)).concat(
      await db.select({ id: schema.user.id, name: schema.user.name, role: schema.user.role }).from(schema.user).where(eq(schema.user.role, "super_admin")).limit(1),
    );
  const [cat] = await db.select({ id: schema.serviceCategories.id }).from(schema.serviceCategories).where(ilike(schema.serviceCategories.name, "registration%")).limit(1);
  if (!who || !cat) {
    check("branch has a registrar and a registration category", false);
    return;
  }
  const registrar = { id: who.id, name: who.name, role: who.role as "reception" };
  const TEST_OCCUPATION = "Step 54 test patient";
  // Left by an earlier run that stopped part-way.
  await removeTestPatients(db, schema, (await db.select({ id: schema.patients.id }).from(schema.patients).where(eq(schema.patients.occupation, TEST_OCCUPATION))).map((r) => r.id));
  await removeTestPatients(
    db,
    schema,
    (
      await db
        .select({ id: schema.patients.id })
        .from(schema.patients)
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.patients.accountId))
        .where(and(ilike(schema.patients.surname, "steptest%"), eq(schema.patients.firstNames, "Offline"), isNotNull(schema.accounts.hospitalNoN)))
    ).map((r) => r.id),
  );
  await db.delete(schema.services).where(ilike(schema.services.name, "T54 Folder %"));
  const pc = crypto.randomUUID();
  const otherPc = crypto.randomUUID();
  const tag = crypto.randomUUID().slice(0, 6);
  const [folder] = await db.insert(schema.services).values({ categoryId: cat.id, name: `T54 Folder ${tag}`, priceKobo: 100_000 }).returning({ id: schema.services.id });
  const patientIds: string[] = [];
  const blockIds: string[] = [];
  // Random names and birth dates, so the duplicate check only sees the duplicate this test makes.
  const word = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => "bcdfghjklmnpqrstvwxz"[b % 20]).join("");
  const people = new Map<string, { surname: string; firstNames: string; dob: string }>();
  const person = (key: string, extra: Record<string, unknown> = {}) => {
    if (!people.has(key)) people.set(key, { surname: word(), firstNames: word(), dob: `19${10 + people.size}-0${1 + (people.size % 9)}-1${people.size % 9}` });
    return {
      ...people.get(key)!,
      sex: "Female",
      occupation: TEST_OCCUPATION,
    arrangement: "cash",
    account: { mode: "new", type: "individual", folderServiceId: folder!.id },
      deviceId: pc,
      ...extra,
    };
  };
  const register = async (body: Record<string, unknown>) => {
    const r = await registerFromRequest(registrar, body);
    const id = (r.body as { id?: string }).id;
    if (id && !patientIds.includes(id)) patientIds.push(id);
    return r;
  };

  try {
    const two = (await reserveHospitalBlock(db, registrar, pc), await reserveHospitalBlock(db, registrar, pc));
    blockIds.push(...two.map((b) => b.id));
    const [b1, b2] = two;
    check("a hospital block holds 50, from 10001 up", b1!.last - b1!.first + 1 === HOSPITAL_BLOCK_SIZE && b1!.first >= 10001);
    check("the next hospital block follows on", b2!.first === b1!.last + 1);

    // Online: the number from the block is the patient's.
    const n1 = b1!.first;
    const r1 = await register(person("a", { blockNo: n1 }));
    const p1 = r1.body as { id: string; hospitalNumber: string };
    check("a registration takes the PC's number", r1.status === 201 && p1.hospitalNumber === formatHospitalNo(n1), JSON.stringify(r1.body).slice(0, 200));
    const [a1] = await db.select().from(schema.accounts).where(eq(schema.accounts.hospitalNoN, n1));
    check("...recorded with its block", a1?.numberBlockId === b1!.id && a1.hospitalNo === p1.hospitalNumber);
    const r1b = await register(person("a", { blockNo: n1 }));
    const accountsWithN1 = (await db.select({ n: sql<number>`count(*)::int` }).from(schema.accounts).where(eq(schema.accounts.hospitalNoN, n1)))[0]!.n;
    check("the same number again is the same patient (a retry)", r1b.status === 200 && (r1b.body as { id: string; replayed?: boolean }).id === p1.id && accountsWithN1 === 1);

    const noNumber = await register(person("b"));
    check("a new account without a number is told to reload", noNumber.status === 400 && /out of date/.test((noNumber.body as { error: string }).error), JSON.stringify(noNumber.body).slice(0, 160));
    const typedNew = await register(person("b", { hospitalNumber: "GCSH/2026/10007" }));
    check("a typed number in the counted shape is refused", typedNew.status === 400, JSON.stringify(typedNew.body).slice(0, 160));
    const fromOther = await register(person("b", { blockNo: n1 + 1, deviceId: otherPc }));
    check("another PC's number is refused", fromOther.status === 409 && /another PC/.test((fromOther.body as { error: string }).error), JSON.stringify(fromOther.body).slice(0, 160));

    // A possible duplicate: online, reception is asked; offline, accepted and flagged.
    const dupOnline = await register(person("a", { blockNo: n1 + 1 }));
    check("online, a possible duplicate is asked about", dupOnline.status === 409 && Array.isArray((dupOnline.body as { duplicates?: unknown[] }).duplicates));
    const pid = crypto.randomUUID();
    const at = new Date(Date.now() - 2 * 3600_000);
    const dupOffline = await register(person("a", { blockNo: n1 + 1, patientId: pid, offline: { registeredAt: at.toISOString() } }));
    const [a2] = await db.select().from(schema.accounts).where(eq(schema.accounts.hospitalNoN, n1 + 1));
    check("offline, the same person is accepted under the folder's number", dupOffline.status === 201 && (dupOffline.body as { id: string }).id === pid, JSON.stringify(dupOffline.body).slice(0, 200));
    check("...marked registered offline, at the time on the PC", a2?.registeredOffline === true && Math.abs((a2.clientRegisteredAt?.getTime() ?? 0) - at.getTime()) < 1000);
    check("...with the possible duplicate listed for review", Boolean(a2?.offlineFlags?.some((f) => f.includes(p1.hospitalNumber))), JSON.stringify(a2?.offlineFlags));
    const { flaggedOfflineRegistrations } = await import("../src/lib/outages");
    check("...on the super admin's list", Boolean((await flaggedOfflineRegistrations())?.some((r) => r.accountId === a2?.id)));

    // Returned numbers, and a closed block.
    const back = await returnHospitalNumbers(db, registrar, pc, [n1, n1 + 2], "Registration abandoned: test");
    check("a returned number is recorded, a used one skipped", back.returned.length === 1 && back.returned[0] === n1 + 2);
    const reuse = await register(person("c", { blockNo: n1 + 2 }));
    check("a returned number can't be used", reuse.status === 409 && /returned/.test((reuse.body as { error: string }).error), JSON.stringify(reuse.body).slice(0, 160));
    check("the server's count moves past used and returned numbers", (await deviceHospitalBlocks(db, registrar.id, pc))[0]?.next === n1 + 3);
    await db.update(schema.hospitalNumberBlocks).set({ closedAt: new Date(), closeReason: "test" }).where(eq(schema.hospitalNumberBlocks.id, b1!.id));
    const closedOnline = await register(person("d", { blockNo: n1 + 3 }));
    check("a closed block's number is refused online", closedOnline.status === 409 && /withdrawn/.test((closedOnline.body as { error: string }).error), JSON.stringify(closedOnline.body).slice(0, 160));
    const closedOffline = await register(person("e", { blockNo: n1 + 4, offline: { registeredAt: new Date().toISOString() } }));
    const [a5] = await db.select().from(schema.accounts).where(eq(schema.accounts.hospitalNoN, n1 + 4));
    check("...but one registered offline with it is accepted, flagged", closedOffline.status === 201 && Boolean(a5?.offlineFlags?.some((f) => /closed/.test(f))));
    const existingOffline = await register({ ...person("f", { blockNo: n1 + 5, offline: { registeredAt: new Date().toISOString() } }), account: { mode: "existing", accountId: a1!.id } });
    check("only a new account can be registered offline", existingOffline.status === 400);
  } finally {
    await removeTestPatients(db, schema, patientIds);
    if (blockIds.length) {
      await db.delete(schema.hospitalNumberReturns).where(inArray(schema.hospitalNumberReturns.blockId, blockIds));
      await db.delete(schema.hospitalNumberBlocks).where(inArray(schema.hospitalNumberBlocks.id, blockIds));
    }
    await db.delete(schema.services).where(eq(schema.services.id, folder!.id));
  }
}

class Rollback extends Error {}

/**
 * Phase 3 on the branch: blocks, number checks, replay, accept-and-flag and
 * returns, through the service functions the routes call, in a transaction
 * that is rolled back. (reserve_receipt_block moves the branch's real
 * sequence: those numbers are simply skipped.) Then two PCs reserving at the
 * same moment, committed and cleaned up.
 */
async function receiptBlocksOnBranch() {
  const { and, eq, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const schema = await import("../src/db/schema");
  const { reserveBlock, deviceBlocks, checkNumber, returnNumbers, BLOCK_SIZE } = await import("../src/lib/receipt-blocks");
  const { issueReceiptAs, recordAccountPaymentAs } = await import("../src/lib/cashier-service");
  type Client = Parameters<typeof reserveBlock>[0];

  try {
    await db.transaction(async (tx) => {
      const c = tx as unknown as Client;
      const id = `test54-cashier-${crypto.randomUUID()}`;
      await tx.insert(schema.user).values({ id, name: "Block Cashier", email: `${id}@test.invalid`, role: "cashier" });
      const cashier = { id, name: "Block Cashier", role: "cashier" as const };
      const [shift] = await tx.insert(schema.cashierShifts).values({ cashierId: id, cashierName: "Desk", openingFloatKobo: 0 }).returning({ id: schema.cashierShifts.id });
      const [cat] = await tx.insert(schema.serviceCategories).values({ name: `T54 ${crypto.randomUUID().slice(0, 6)}` }).returning({ id: schema.serviceCategories.id });
      const [svc] = await tx.insert(schema.services).values({ categoryId: cat!.id, name: "T54 Consultation", priceKobo: 100_000 }).returning({ id: schema.services.id });
      const pc = crypto.randomUUID();
      const otherPc = crypto.randomUUID();

      // Blocks: 200 each, contiguous, at most two open per PC.
      const one = await reserveBlock(c, cashier, pc);
      const two = await reserveBlock(c, cashier, pc);
      const three = await reserveBlock(c, cashier, pc);
      const [b1, b2] = two;
      check("a block holds 200 numbers", one.length === 1 && b1!.last - b1!.first + 1 === BLOCK_SIZE);
      check("the next block follows on", b2!.first === b1!.last + 1, `${b1?.last} → ${b2?.first}`);
      check("a PC holds at most two open blocks", three.length === 2 && three.every((b) => two.some((t) => t.id === b.id)));
      check("another PC sees none of them", (await deviceBlocks(c, id, otherPc)).length === 0);

      const sale = (receiptNo: number | undefined, extra: Record<string, unknown> = {}) =>
        issueReceiptAs(cashier, { receiptNo, deviceId: pc, patientId: null, payerName: "Walk In", paymentMode: "cash", lines: [{ serviceId: svc!.id, qty: 1 }], ...extra }, c);

      // A number from the block becomes the receipt's number.
      const n1 = b1!.first;
      const r1 = await sale(n1);
      const [row1] = r1.status === 200 ? await tx.select().from(schema.receipts).where(eq(schema.receipts.id, r1.body.receiptId)) : [];
      check("a sale takes the PC's number", r1.status === 200 && row1?.receiptNo === n1 && row1.blockId === b1!.id, JSON.stringify(r1.body));
      const r1b = await sale(n1);
      const count = async (n: number) => (await tx.select({ n: sql<number>`count(*)::int` }).from(schema.receipts).where(eq(schema.receipts.receiptNo, n)))[0]!.n;
      check("the same number again is the same receipt (a retry)", r1b.status === 200 && r1.status === 200 && r1b.body.receiptId === r1.body.receiptId && (await count(n1)) === 1);

      const fromOther = await issueReceiptAs(cashier, { receiptNo: n1 + 1, deviceId: otherPc, patientId: null, payerName: "X", paymentMode: "cash", lines: [{ serviceId: svc!.id, qty: 1 }] }, c);
      check("a number from another PC's block is refused", fromOther.status === 409 && /another PC/.test((fromOther.body as { error: string }).error));
      const outside = await sale(b2!.last + 5000);
      check("a number outside the cashier's blocks is refused", outside.status === 409);
      const noNumber = await issueReceiptAs(cashier, { deviceId: pc, patientId: null, payerName: "X", paymentMode: "cash", lines: [{ serviceId: svc!.id, qty: 1 }], offline: { issuedAt: new Date().toISOString(), shiftId: shift!.id, lines: [{ description: "X", qty: 1, unitPriceKobo: 1, lineTotalKobo: 1, coveredKobo: 0, paidKobo: 1 }], printCount: 0 } }, c);
      check("an offline receipt without its number is refused", noNumber.status === 400);

      // Returned numbers: never a receipt afterwards; a used number can't be returned.
      const back = await returnNumbers(c as never, cashier, pc, [n1, n1 + 1], "Sale refused: test");
      check("a returned number is recorded, a used one skipped", back.returned.length === 1 && back.returned[0] === n1 + 1);
      const reuse = await sale(n1 + 1);
      check("a returned number can't become a receipt", reuse.status === 409 && /returned/.test((reuse.body as { error: string }).error));
      check("the server's count moves past used and returned numbers", (await deviceBlocks(c, id, pc))[0]?.next === n1 + 2);

      // Offline: accepted exactly as printed, with the differences flagged.
      const n3 = n1 + 2;
      const printed = { description: "T54 Consultation", qty: 1, unitPriceKobo: 50_000, lineTotalKobo: 50_000, coveredKobo: 0, paidKobo: 50_000 };
      const off = await sale(n3, { offline: { issuedAt: new Date(Date.now() - 3600_000).toISOString(), shiftId: shift!.id, lines: [printed], printCount: 2 } });
      const [row3] = off.status === 200 ? await tx.select().from(schema.receipts).where(eq(schema.receipts.id, off.body.receiptId)) : [];
      check("an offline sale at an old price is accepted as printed", off.status === 200 && row3?.totalKobo === 50_000 && row3.issuedOffline === true, JSON.stringify(off.body));
      check("...with the price difference flagged", Boolean(row3?.offlineFlags?.some((f) => /printed ₦500,.*now gives ₦1,000/.test(f))), JSON.stringify(row3?.offlineFlags));
      const prints = row3 ? await tx.select().from(schema.receiptPrints).where(eq(schema.receiptPrints.receiptId, row3.id)) : [];
      check("...and its prints on the PC counted", prints.length === 2);
      check("...under the hour it was printed", Boolean(row3 && Math.abs(row3.issuedAt.getTime() - (Date.now() - 3600_000)) < 60_000));

      await tx.update(schema.cashierShifts).set({ status: "closed", closedAt: new Date() }).where(eq(schema.cashierShifts.id, shift!.id));
      const late = await sale(n1 + 3, { offline: { issuedAt: new Date().toISOString(), shiftId: shift!.id, lines: [{ ...printed, unitPriceKobo: 100_000, lineTotalKobo: 100_000, paidKobo: 100_000 }], printCount: 1 } });
      const [row4] = late.status === 200 ? await tx.select().from(schema.receipts).where(eq(schema.receipts.id, late.body.receiptId)) : [];
      check("an offline sale arriving after its shift closed is accepted", late.status === 200 && row4?.shiftId === shift!.id, JSON.stringify(late.body));
      check("...flagged, with no price flag when the price matches", row4?.offlineFlags?.length === 1 && /shift was closed/.test(row4.offlineFlags[0]!), JSON.stringify(row4?.offlineFlags));
      const onlineNoShift = await sale(n1 + 4);
      check("online, a closed shift still refuses", onlineNoShift.status === 409);
      await tx.insert(schema.cashierShifts).values({ cashierId: id, cashierName: "Desk", openingFloatKobo: 0 });

      // A super admin closed the block: online refused, a receipt already printed offline accepted.
      await tx.update(schema.receiptBlocks).set({ closedAt: new Date(), closeReason: "PC replaced" }).where(eq(schema.receiptBlocks.id, b1!.id));
      const closedOnline = await sale(n1 + 5);
      check("a closed block's number is refused online", closedOnline.status === 409 && /withdrawn/.test((closedOnline.body as { error: string }).error));
      const closedOffline = await sale(n1 + 6, { offline: { issuedAt: new Date().toISOString(), shiftId: shift!.id, lines: [{ ...printed, unitPriceKobo: 100_000, lineTotalKobo: 100_000, paidKobo: 100_000 }], printCount: 1 } });
      check("...but a receipt printed offline with one is accepted, flagged", closedOffline.status === 200 && (await checkNumber(c, id, pc, n1 + 6)).ok);
      check("a closed block is no longer offered to the PC", (await deviceBlocks(c, id, pc)).every((b) => b.id !== b1!.id));

      // A deposit retried with the same number credits the account once.
      const [acct] = await tx.insert(schema.accounts).values({ hospitalNo: `T54-${crypto.randomUUID().slice(0, 8)}`, displayName: "T54 Account", holderName: "T54 Holder", type: "individual" }).returning({ id: schema.accounts.id });
      const dep = () => recordAccountPaymentAs(cashier, { receiptNo: b2!.first, deviceId: pc, accountId: acct!.id, kind: "deposit", amount: "5000", payerName: "T54", paymentMode: "cash" }, c);
      const d1 = await dep();
      const d2 = await dep();
      const credits = (await tx.select({ n: sql<number>`count(*)::int` }).from(schema.accountEntries).where(and(eq(schema.accountEntries.accountId, acct!.id))))[0]!.n;
      check("a deposit sent twice with one number credits the account once", d1.status === 200 && d2.status === 200 && credits === 1, `${d1.status} ${d2.status} ${credits}`);

      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  // Two tabs (or PCs racing on one login) asking at once: two blocks, not overlapping, not four.
  const [cashierUser] = await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(eq(schema.user.role, "cashier")).limit(1);
  if (!cashierUser) {
    console.log("  (no cashier on the branch: the concurrent reservation check skipped)");
    return;
  }
  const pc = crypto.randomUUID();
  const actor = { id: cashierUser.id, name: cashierUser.name, role: "cashier" as const };
  try {
    const all = await Promise.all([reserveBlock(db as never, actor, pc), reserveBlock(db as never, actor, pc), reserveBlock(db as never, actor, pc)]);
    const held = await db.select().from(schema.receiptBlocks).where(eq(schema.receiptBlocks.deviceId, pc));
    const sorted = held.sort((p, q) => p.firstNo - q.firstNo);
    check("three reservations at once give two blocks", held.length === 2 && all.every((r) => r.length >= 1), String(held.length));
    check("...that don't overlap", sorted.length === 2 && sorted[1]!.firstNo > sorted[0]!.lastNo);
  } finally {
    await db.delete(schema.receiptBlocks).where(eq(schema.receiptBlocks.deviceId, pc));
  }
}

/** Phase 2 on the branch: the server half of form sync, through the same functions the endpoint calls. */
async function formSyncOnBranch() {
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { activityEvents, clientOps, formRecords, patients, user } = await import("../src/db/schema");
  const { runOnce } = await import("../src/lib/offline/idempotency");
  const { applyFormSave } = await import("../src/lib/forms/form-sync");
  const { defaultMedicalReportData } = await import("../src/lib/validators/medical-report");

  const staff = await db.select({ id: user.id, name: user.name, role: user.role }).from(user).where(inArray(user.role, ["doctor", "super_admin"])).limit(2);
  if (staff.length < 1) {
    check("branch has a doctor to act as", false);
    return;
  }
  const a = { id: staff[0]!.id, name: staff[0]!.name, role: staff[0]!.role as "doctor" };
  const other = staff[1] ?? staff[0]!;
  const recordId = crypto.randomUUID();
  const patientId = crypto.randomUUID();
  const keys: string[] = [];
  const key = () => {
    const k = `${crypto.randomUUID()}:1`;
    keys.push(k);
    return k;
  };
  const patient = { id: patientId, surname: "Steptest", firstNames: "Offline", age: "40", sex: "Female", phone: "", address: "", hospitalNumber: "" };
  const data0 = { ...defaultMedicalReportData(""), addressee: "To whom it may concern" };
  // jsonb keeps its own key order: compare answers by content.
  const same = (p: unknown, q: unknown) => JSON.stringify(p, Object.keys(p as object).sort()) === JSON.stringify(q, Object.keys(q as object).sort());
  const send = (k: string, input: Partial<Parameters<typeof applyFormSave>[2]>) =>
    runOnce(k, a.id, "form", (tx) => applyFormSave(tx, a, { type: "medical_report", recordId, patient, data: data0, baseVersion: null, complete: false, ...input }));
  const events = async (action: string) =>
    (await db.select({ n: sql<number>`count(*)::int` }).from(activityEvents).where(and(eq(activityEvents.targetId, recordId), eq(activityEvents.action, action))))[0]!.n;

  try {
    // 1. A form made offline: its first sync creates it, with the PC's ids.
    const k1 = key();
    const r1 = await send(k1, {});
    const body1 = r1.body as { version: number; hospitalNumber: string; refNo?: string };
    check("first sync creates the form made offline", r1.status === 200 && body1.version === 1, JSON.stringify(r1.body));
    check("...and its patient, with the PC's id, as a draft", body1.hospitalNumber?.startsWith("DRAFT-"));
    check("...and a report number", /^GCSH\/MR\/\d{4}\/\d{4}$/.test(body1.refNo ?? ""), body1.refNo);

    // 2. The same request again (a timeout, then a retry): answered, nothing written twice.
    const r1b = await send(k1, {});
    const rows = await db.select({ id: formRecords.id }).from(formRecords).where(eq(formRecords.id, recordId));
    const pats = await db.select({ id: patients.id }).from(patients).where(eq(patients.id, patientId));
    check("a replayed request is answered from the first", r1b.replayed && same(r1b.body, r1.body));
    check("...and creates exactly one form and one patient", rows.length === 1 && pats.length === 1);
    check("...logged once", (await events("record.created")) === 1);

    // 3. Two copies of one request at the same moment: one applies.
    const k2 = key();
    const data1 = { ...data0, refNo: body1.refNo!, addressee: "The Medical Director" };
    const [x, y] = await Promise.all([send(k2, { data: data1, baseVersion: 1 }), send(k2, { data: data1, baseVersion: 1 })]);
    check("two copies at once: same answer", x.status === 200 && same(x.body, y.body));
    check("...one of them a replay", x.replayed !== y.replayed);
    check("...one edit logged", (await events("record.edited")) === 1);
    const v2 = (x.body as { version: number }).version;
    check("an edit moves the version", v2 === 2, String(v2));

    // 4. Another PC, still on version 1, saves something else: a conflict, nothing written.
    const data2 = { ...data0, addressee: "Written on the other PC" };
    const r4 = await send(key(), { data: data2, baseVersion: 1 });
    const c = (r4.body as { conflict?: { version: number; data: { addressee: string } } }).conflict;
    check("a stale save is a conflict (409)", r4.status === 409, String(r4.status));
    check("...carrying the online version", c?.version === 2 && c?.data.addressee === "The Medical Director");
    const [still] = await db.select({ version: formRecords.version, data: formRecords.data }).from(formRecords).where(eq(formRecords.id, recordId));
    check("...and nothing was overwritten", still!.version === 2 && (still!.data as { addressee: string }).addressee === "The Medical Director");
    check("...the conflict is logged", (await events("record.sync_conflict")) === 1);

    // 5. A stale save identical to what's stored is a retry that went through: fine.
    const r5 = await send(key(), { data: data1, baseVersion: 1 });
    check("a stale save matching the record is not a conflict", r5.status === 200);

    // 6. The person chooses field by field: saved on top of version 2, the choice logged.
    const merged = { ...data1, addressee: "Written on the other PC" };
    const r6 = await send(key(), { data: merged, baseVersion: 2, resolution: "merge" });
    check("the choice saves on top of the online version", r6.status === 200 && (r6.body as { version: number }).version === 3);
    check("...and is logged", (await events("record.sync_conflict_resolved")) === 1);

    // 7. Completing: refused while a required field is empty, then done once.
    const r7 = await send(key(), { data: { ...merged, doctorName: "" }, baseVersion: 3, complete: true });
    check("completion with a field missing is refused (422) with the reason", r7.status === 422 && /Doctor/.test((r7.body as { error: string }).error));
    const k8 = key();
    // Step 62: a report completes with its presenting complaint, diagnosis and treatment and plan.
    const done = { ...merged, doctorName: "Dr Test", reportDate: "2026-12-28", sections: { ...merged.sections, presentingComplaint: { enabled: true, content: "Test only" }, diagnosis: { enabled: true, content: "Test only" }, treatmentManagement: { enabled: true, content: "Test only" } } };
    const r8 = await send(k8, { data: done, baseVersion: 3, complete: true });
    check("completion goes through", r8.status === 200 && (r8.body as { formStatus: string }).formStatus === "completed", JSON.stringify(r8.body));
    const r8b = await send(k8, { data: done, baseVersion: 3, complete: true });
    check("...a replayed completion completes once", r8b.replayed && (await events("record.completed")) === 1);
    const r9 = await send(key(), { data: { ...done, addressee: "Late change" }, baseVersion: 4 });
    check("a change to a form completed online is refused, kept on the PC", r9.status === 422 && /completed online/.test((r9.body as { error: string }).error));

    // 8. A key is the person's own.
    const r10 = await runOnce(k8, other.id === a.id ? "someone-else" : other.id, "form", async () => ({ status: 200, body: {} }));
    check("someone else's key is refused, not answered", r10.status === 409 && !r10.replayed);

    // 9. Stuck work reaches the super admin's list, and leaves it when it goes through.
    const { syncFailures } = await import("../src/db/schema");
    const { stuckSyncs } = await import("../src/lib/outages");
    const fkey = crypto.randomUUID();
    keys.push(fkey);
    await db.insert(syncFailures).values({ key: fkey, userId: a.id, deviceId: crypto.randomUUID(), kind: "form.lab", recordId, reason: "Server error (503)", attempts: 5, createdAt: new Date() });
    check("stuck work is listed for the super admin", Boolean((await stuckSyncs())?.some((f) => f.key === fkey && f.reason === "Server error (503)")));
    await db.update(syncFailures).set({ resolvedAt: new Date() }).where(eq(syncFailures.key, fkey));
    check("...and leaves the list once through", !(await stuckSyncs())?.some((f) => f.key === fkey));
    await db.delete(syncFailures).where(eq(syncFailures.key, fkey));
  } finally {
    await db.delete(clientOps).where(inArray(clientOps.key, keys));
    await db.delete(formRecords).where(eq(formRecords.id, recordId));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/** Test patients and their own accounts, gone (an account must keep a holder until it goes). */
async function removeTestPatients(db: typeof import("../src/db").db, schema: typeof import("../src/db/schema"), patientIds: string[]) {
  if (!patientIds.length) return;
  const { inArray } = await import("drizzle-orm");
  const accountIds = (await db.select({ id: schema.patients.accountId }).from(schema.patients).where(inArray(schema.patients.id, patientIds))).map((r) => r.id);
  await db.update(schema.accounts).set({ holderPatientId: null, holderName: "deleted test" }).where(inArray(schema.accounts.id, accountIds));
  await db.delete(schema.patients).where(inArray(schema.patients.id, patientIds));
  await db.delete(schema.accounts).where(inArray(schema.accounts.id, accountIds));
}
