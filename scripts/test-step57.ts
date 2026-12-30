/**
 * Step 57: Settings for every role, notifications for every account, and the
 * white folder renamed "Private".
 *
 *   npx tsx --conditions=react-server scripts/test-step57.ts
 *       who may receive which kind (a patient never anything clinical), every
 *       role's Settings, the toast and sound rules, the wiring. No database.
 *   STEP57_DB=1, run through the Neon-branch wrapper:
 *       also delivers notifications (wards, muted kinds, dedupe, the super
 *       admin's copy, never to a patient), marks them read, prunes, and checks
 *       the timed checks run at most once a minute. Refuses live.
 */
import { readFileSync } from "node:fs";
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

async function main() {
  const { kindsFor, mayReceive, soundByDefault, NOTIFICATION_KINDS } = await import("../src/lib/notification-kinds");
  type K = keyof typeof NOTIFICATION_KINDS;
  const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

  // --- Who is told what (the spec's table) ----------------------------------
  check("doctor: message, discharge of their patient, their prescription dispensed", same(kindsFor("doctor"), ["message", "lab_result", "admission_discharged", "prescription_dispensed"]), kindsFor("doctor").join());
  check("nurse: message, medication due, observations overdue, ward admission", same(kindsFor("nurse"), ["message", "medication_due", "observations_overdue", "ward_admission"]), kindsFor("nurse").join());
  check("pharmacy: message, new prescription, reorder level, batch expiring", same(kindsFor("pharmacist"), ["message", "prescription_to_dispense", "reorder_level", "batch_expiring"]));
  check("cashier: message, folder payment, bill approved", same(kindsFor("cashier"), ["message", "folder_payment", "bill_approved"]));
  check("reception: message, booked, cancelled, arrived", same(kindsFor("reception"), ["message", "appointment_booked", "appointment_cancelled", "patient_arrived"]));
  const staffKinds = (Object.keys(NOTIFICATION_KINDS) as K[]).filter((k) => k !== "patient_appointment");
  check("laboratory: message, a new lab request waiting (Step 59)", same(kindsFor("laboratory"), ["message", "lab_request_waiting"]));
  check("super admin: every staff kind, plus failed sync, errors, flagged roles", same(kindsFor("super_admin"), staffKinds) && ["sync_failed", "app_error", "role_flagged"].every((k) => kindsFor("super_admin").includes(k as K)));
  check("patient: their appointments only", same(kindsFor("patient"), ["patient_appointment"]));
  check("a patient can never receive a clinical kind", staffKinds.every((k) => !mayReceive("patient", k)));
  check("no staff role receives the patient's kind", (["doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist", "super_admin"] as const).every((r) => !mayReceive(r, "patient_appointment")));
  check("sound: off by default for patients, on for staff", !soundByDefault("patient") && soundByDefault("nurse") && soundByDefault("super_admin"));

  // --- Settings for every role ----------------------------------------------
  const { navHrefsFor } = await import("../src/components/layout/nav-items");
  for (const r of ["super_admin", "doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist"] as const) check(`${r} has Settings in the sidebar`, navHrefsFor(r).includes("/settings"));
  const settings = read("src/app/(staff)/settings/page.tsx");
  check("Settings opens for every staff role", settings.includes('requireCan("settings.own")'));
  check("...a non-super role sees only their own sections", /session\.role !== "super_admin"[\s\S]{0,200}<MyAccountSections/.test(settings));
  check("...the super admin keeps its tabs, with My account among them", ['id: "users"', 'id: "account"', 'id: "metrics"', 'id: "offline"'].every((t) => settings.includes(t)));
  check("a patient has Settings in the portal", read("src/components/patient/patient-header.tsx").includes('"/patient/settings"') && read("src/app/(patient)/patient/settings/page.tsx").includes('requireRole("patient")'));
  const sections = read("src/components/settings/my-account-sections.tsx");
  check("Settings has profile, password, devices, notifications, text size", ["<ProfileSection", "<PasswordSection", "<DevicesSection", "<NotificationsSection", "<AppearanceSection"].every((x) => sections.includes(x)));
  check("...no offline PIN (the user chose to keep 'stay signed in')", !/offline pin/i.test(sections));
  check("...Sign out everywhere asks first", sections.includes("Sign out everywhere?") && sections.includes("authClient.revokeSessions()"));
  check("...wards only for a nurse", read("src/lib/my-account.ts").includes('wards: role === "nurse" ? [...WARDS] : []'));
  // Step 59 built lab results: the doctor is now told of them, so Settings no longer explains their absence.
  check("...the lab-result notification is offered to doctors (Step 59)", !sections.includes("today the lab form is the request only") && kindsFor("doctor").includes("lab_result" as K));

  // --- Toasts, sound, bell --------------------------------------------------
  const prov = read("src/components/notifications/notifications-provider.tsx");
  check("a toast stays 10 seconds", prov.includes("const TOAST_MS = 10_000;"));
  check("...and pauses while the pointer is on it", prov.includes("onMouseEnter={() => setPaused(true)}") && prov.includes("left.current -= Date.now() - startedAt.current"));
  check("...three at most, then '+N more'", prov.includes("const MAX_TOASTS = 3;") && prov.includes("+{more} more"));
  check("...top-right", prov.includes("fixed right-3 top-3"));
  check("...click opens it and marks it read", prov.includes("void postRead({ id: n.id });") && prov.includes("if (n.link) router.push(n.link);"));
  check("one chime per batch, not per toast", (prov.match(/chime\(\);/g) ?? []).length === 1 && /setToasts\(\(t\) => \[\.\.\.t, \.\.\.fresh\]\);[\s\S]{0,400}if \(sound && !hiddenTooLong\) chime\(\);/.test(prov));
  check("never a chime from a tab hidden over a minute", prov.includes("const HIDDEN_LIMIT_MS = 60_000;") && prov.includes("now - hiddenSince.current > HIDDEN_LIMIT_MS"));
  check("the slide respects reduced motion", read("src/app/globals.css").includes("@media (prefers-reduced-motion: no-preference)") && prov.includes("prefers-reduced-motion: reduce"));
  check("offline: the cursor stays, so what arrived is shown on reconnect", prov.includes("Offline: the cursor stays"));
  const bell = read("src/components/notifications/notification-bell.tsx");
  check("the bell: unread count, newest first, mark all as read", bell.includes("Mark all as read") && read("src/lib/notifications/in-app.ts").includes("orderBy(desc(notifications.createdAt))"));
  check("the bell is in the staff app bar, the cashier desk and the patient portal", read("src/components/layout/app-shell.tsx").includes("<NotificationBell />") && read("src/app/(cashier)/layout.tsx").includes("<NotificationBell onDark />") && read("src/components/patient/patient-header.tsx").includes("<NotificationBell />"));
  check("staff get notifications on the existing message poll", read("src/app/api/messages/poll/route.ts").includes("notificationsSince(meId, since)") && read("src/hooks/use-messages-poll.tsx").includes("NOTIFICATIONS_EVENT"));
  check("read ones are cleared after 30 days by the daily cron", read("src/lib/notifications/in-app.ts").includes("KEEP_READ_DAYS = 30") && read("src/app/api/cron/expire-drafts/route.ts").includes("pruneNotifications()"));

  // --- Triggers wired -------------------------------------------------------
  const wired: [string, string, string][] = [
    ["message", "src/lib/messages.ts", 'kind: "message"'],
    ["discharge", "src/lib/admissions.ts", 'kind: "admission_discharged"'],
    ["ward admission", "src/lib/admissions.ts", 'kind: "ward_admission"'],
    ["bill approved", "src/lib/admissions.ts", 'kind: "bill_approved"'],
    ["prescription dispensed", "src/lib/stock.ts", 'kind: "prescription_dispensed"'],
    ["reorder level", "src/lib/stock.ts", 'kind: "reorder_level"'],
    ["new prescription", "src/lib/forms/form-sync.ts", 'kind: "prescription_to_dispense"'],
    ["folder payment", "src/lib/patient-registration.ts", 'kind: "folder_payment"'],
    ["appointments", "src/lib/appointments/booking.ts", 'kind: "patient_appointment"'],
    ["arrival", "src/lib/appointments/booking.ts", '"patient_arrived"'],
    ["staff reschedule", "src/app/api/staff/appointments/[id]/reschedule/route.ts", "tellAppointment(updated"],
    ["batch expiring", "src/app/api/cron/pharmacy-digest/route.ts", 'kind: "batch_expiring"'],
    ["failed sync", "src/app/api/offline/failures/route.ts", 'kind: "sync_failed"'],
    ["app error", "src/lib/error-report.ts", 'kind: "app_error"'],
    ["role flagged", "src/app/api/cron/expire-drafts/route.ts", 'kind: "role_flagged"'],
    ["medication due", "src/lib/notifications/in-app.ts", 'kind: "medication_due"'],
    ["observations overdue", "src/lib/notifications/in-app.ts", 'kind: "observations_overdue"'],
  ];
  for (const [what, file, needle] of wired) check(`trigger wired: ${what}`, read(file).includes(needle));

  // --- The white folder ----------------------------------------------------
  const mig = read("scripts/migrate-step57.ts");
  check("the white folder becomes 'Private', same colour and price", mig.includes("SET name = 'White folder — Private'") && mig.includes("folder_colour = 'white'") && !/price_kobo\s*=/.test(mig.split("UPDATE services")[1]!.split("RETURNING")[0]!));
  check("the seed names it 'Private' too", read("scripts/migrate-db.ts").includes('"White folder — Private"'));

  if (process.env.STEP57_DB === "1") await onBranch();
  else console.log("  (database checks skipped: set STEP57_DB=1 and run through the Neon-branch wrapper)");
  console.log(`\nStep 57: ${passed} passed, ${fail} failed`);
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
  const { and, eq, inArray, isNull, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { notificationChecks, notifications, services, user, userPreferences } = await import("../src/db/schema");
  const { notify, listNotifications, markRead, pruneNotifications, runTimedChecks } = await import("../src/lib/notifications/in-app");
  class Rollback extends Error {}

  const [white] = await db.select({ name: services.name }).from(services).where(eq(services.folderColour, "white"));
  check("on the branch the white folder reads 'Private'", white?.name === "White folder — Private", white?.name);

  const pick = async (role: string) => (await db.select({ id: user.id }).from(user).where(and(eq(user.role, role as "nurse"), isNull(user.deletedAt), eq(user.banned, false))).limit(1))[0];
  const [nurse, patient, superAdmin, doctor] = await Promise.all([pick("nurse"), pick("patient"), pick("super_admin"), pick("doctor")]);
  if (!nurse || !patient || !superAdmin || !doctor) {
    check("branch has a nurse, a patient, a super admin and a doctor", false, JSON.stringify({ nurse: !!nurse, patient: !!patient, superAdmin: !!superAdmin, doctor: !!doctor }));
    return;
  }
  const mine = (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], userId: string, kind?: string) =>
    tx.select({ id: notifications.id, kind: notifications.kind }).from(notifications).where(and(eq(notifications.userId, userId), kind ? eq(notifications.kind, kind) : undefined));

  // Delivery rules, inside a transaction rolled back.
  try {
    await db.transaction(async (tx) => {
      await tx.insert(userPreferences).values({ userId: nurse.id, wards: ["Surgical"], mutedKinds: ["medication_due"] }).onConflictDoUpdate({ target: userPreferences.userId, set: { wards: ["Surgical"], mutedKinds: ["medication_due"] } });
      await notify(tx, { roles: ["nurse"] }, { kind: "ward_admission", title: "T57 other ward", ward: "Maternity" });
      check("a nurse who chose wards isn't told of another ward", (await mine(tx, nurse.id, "ward_admission")).length === 0);
      await notify(tx, { roles: ["nurse"] }, { kind: "ward_admission", title: "T57 own ward", ward: "Surgical" });
      check("...and is told of their own", (await mine(tx, nurse.id, "ward_admission")).length === 1);
      check("the super admin gets a copy of a staff kind", (await mine(tx, superAdmin.id, "ward_admission")).length >= 2);
      await notify(tx, { roles: ["nurse"] }, { kind: "medication_due", title: "T57 muted", ward: "Surgical" });
      check("a kind someone turned off isn't delivered", (await mine(tx, nurse.id, "medication_due")).length === 0);

      await notify(tx, { users: [patient.id] }, { kind: "ward_admission", title: "T57 clinical to a patient" });
      await notify(tx, { users: [patient.id] }, { kind: "prescription_dispensed", title: "T57 clinical to a patient" });
      check("a patient account never receives a clinical notification", (await mine(tx, patient.id)).length === 0);
      await notify(tx, { users: [patient.id] }, { kind: "patient_appointment", title: "T57 appointment" });
      check("...but is told of their appointment", (await mine(tx, patient.id, "patient_appointment")).length === 1);

      await notify(tx, { users: [doctor.id] }, { kind: "message", title: "T57 message" });
      const superMsgs = await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, superAdmin.id), eq(notifications.title, "T57 message")));
      check("a message goes to its recipient only, not the super admin", (await mine(tx, doctor.id, "message")).length === 1 && superMsgs.length === 0);

      await notify(tx, { roles: ["nurse"] }, { kind: "observations_overdue", title: "T57 dedupe", dedupeKey: "t57:once", ward: "Surgical" });
      await notify(tx, { roles: ["nurse"] }, { kind: "observations_overdue", title: "T57 dedupe", dedupeKey: "t57:once", ward: "Surgical" });
      check("a timed check never tells anyone twice", (await mine(tx, nurse.id, "observations_overdue")).length === 1);

      await notify(tx, { roles: ["nurse"], except: nurse.id }, { kind: "ward_admission", title: "T57 except", ward: "Surgical" });
      const ex = await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, nurse.id), eq(notifications.title, "T57 except")));
      check("whoever did the thing isn't told of it", ex.length === 0);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  // The bell: list, read one, read all, prune. Committed and deleted afterwards.
  const ids: string[] = [];
  try {
    const rows = await db
      .insert(notifications)
      .values([1, 2, 3].map((i) => ({ userId: doctor.id, kind: "message", title: `T57 bell ${i}`, createdAt: new Date(Date.now() - i * 1000) })))
      .returning({ id: notifications.id });
    ids.push(...rows.map((r) => r.id));
    const before = await listNotifications(doctor.id);
    check("the bell lists newest first", before.items.filter((n) => n.title.startsWith("T57 bell")).map((n) => n.title).join() === "T57 bell 1,T57 bell 2,T57 bell 3");
    await markRead(doctor.id, ids[0]!);
    const after = await listNotifications(doctor.id);
    check("marking one read lowers the count by one", after.unread === before.unread - 1);
    check("...and it stays in the list, read", Boolean(after.items.find((n) => n.id === ids[0])?.readAt));
    await markRead(superAdmin.id, ids[1]!);
    check("no one can mark someone else's read", !(await listNotifications(doctor.id)).items.find((n) => n.id === ids[1])?.readAt);
    await markRead(doctor.id, null);
    check("mark all as read clears the count", (await listNotifications(doctor.id)).unread === 0);
    await db.update(notifications).set({ readAt: sql`now() - interval '31 days'` }).where(eq(notifications.id, ids[2]!));
    await pruneNotifications();
    const left = await db.select({ id: notifications.id }).from(notifications).where(inArray(notifications.id, ids));
    check("read for over 30 days: cleared; recent ones kept", !left.some((l) => l.id === ids[2]) && left.length === 2);
  } finally {
    await db.delete(notifications).where(inArray(notifications.id, ids));
  }

  // The timed checks: at most once a minute.
  await db.update(notificationChecks).set({ checkedAt: new Date(0) }).where(eq(notificationChecks.id, 1));
  await runTimedChecks();
  const [first] = await db.select({ at: notificationChecks.checkedAt }).from(notificationChecks);
  await runTimedChecks();
  const [second] = await db.select({ at: notificationChecks.checkedAt }).from(notificationChecks);
  check("the timed checks ran", Boolean(first && Date.now() - first.at.getTime() < 120_000));
  check("...and not again within the minute", first!.at.getTime() === second!.at.getTime());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
