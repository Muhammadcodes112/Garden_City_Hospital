/**
 * Step 38 Section G: the Billing page's checks.
 *
 * Part 1 (any database, nothing kept): seeds a handful of accounts INSIDE A
 * TRANSACTION THAT IS ROLLED BACK, then checks the page's own query:
 *   - "Dauda" finds the account; so does a dependant's first name alone;
 *   - Cover=NHIS + Oldest debt=90+ returns only NHIS accounts with an unpaid
 *     charge older than 90 days, and the count line matches the rows;
 *   - Total owed = the sum of every owing account's balance = the Money
 *     page's receivables at the same moment (and says which differs if not).
 *
 *   npx tsx --conditions=react-server scripts/test-step38.ts
 *
 * Part 2 (a throwaway branch only, with the dev server running against it):
 * the same seed, committed; then over HTTP the Excel export under a filter
 * holds exactly the rows the page shows, and /billing answers 403 to a
 * doctor, nurse and pharmacist, 200 to the cashier, reception, super admin.
 *
 *   STEP37_TEST_DB_HOST=<branch host> npx tsx --conditions=react-server scripts/test-step38.ts --http
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import * as schema from "../src/db/schema";
import type { Client } from "../src/lib/accounts";
import { lagosToday } from "../src/lib/accounts";
import { billingQuery, billingSummary, listBillingAccounts, parseBillingFilter } from "../src/lib/billing-list";
import { getFinanceReport } from "../src/lib/finance";
import { resolvePeriod } from "../src/lib/finance-period";
import { readXlsxMoney } from "../src/lib/xlsx";

const RUN = Date.now().toString(36).toUpperCase();
let pass = 0;
let fail = 0;
function check(ok: boolean, message: string, detail = "") {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${message}${detail ? ` (${detail})` : ""}`);
}

const daysAgo = (n: number) => new Date(Date.parse(`${lagosToday()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

type Seed = { dauda: string; nhisOld: string; nhisRecent: string; nhisPaid: string; billingOld: string; dependant: string };

/** Raw SQL, so it runs on a database with or without the Step 37 columns. */
async function seed(tx: Client): Promise<Seed> {
  const userId = `test38-${randomUUID()}`;
  await tx.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES (${userId}, 'Step 38 test', ${`${userId}@test-step38.invalid`}, 'patient')`);
  const account = async (no: string, name: string, cover: string, holder: string, members: [string, string][]) => {
    const [a] = (await tx.execute(sql`
      INSERT INTO accounts (hospital_no, display_name, holder_name, holder_phone, type, payment_arrangement)
      VALUES (${no}, ${name}, ${holder}, '08031234567', 'family', ${cover}::payment_arrangement) RETURNING id`)) as unknown as { id: string }[];
    for (const [first, surname] of members) {
      await tx.execute(sql`INSERT INTO patients (account_id, surname, first_names, hospital_number) VALUES (${a.id}, ${surname}, ${first}, ${`${no}-${first}`})`);
    }
    return a.id;
  };
  const entry = (accountId: string, date: string, kind: string, kobo: number) =>
    tx.execute(sql`INSERT INTO account_entries (account_id, entry_date, kind, category, description, amount_kobo, posted_by)
                   VALUES (${accountId}, ${date}::date, ${kind}::account_entry_kind, 'other', 'Step 38 test', ${kobo}, ${userId})`);

  const dependant = `Zuwaira${RUN}`;
  const dauda = await account(`T38-${RUN}-1`, "DAUDA FAMILY", "billing", "Sani Dauda", [["Sani", "Dauda"], [dependant, "Dauda"]]);
  await entry(dauda, daysAgo(10), "charge", 1_500_000);
  const nhisOld = await account(`T38-${RUN}-2`, "BELLO FAMILY", "nhis", "Musa Bello", [["Musa", "Bello"]]);
  await entry(nhisOld, daysAgo(120), "charge", 800_000);
  await entry(nhisOld, daysAgo(100), "adjustment", -300_000); // a credit (a payment needs a receipt) settles part of the 120-day charge: still owing from it
  const nhisRecent = await account(`T38-${RUN}-3`, "ADO FAMILY", "nhis", "Ado Ali", [["Ado", "Ali"]]);
  await entry(nhisRecent, daysAgo(20), "charge", 400_000);
  const nhisPaid = await account(`T38-${RUN}-4`, "GARBA FAMILY", "nhis", "Garba Sule", [["Garba", "Sule"]]);
  await entry(nhisPaid, daysAgo(130), "charge", 200_000);
  await entry(nhisPaid, daysAgo(125), "adjustment", -200_000); // the old charge is settled
  await entry(nhisPaid, daysAgo(5), "charge", 100_000);
  const billingOld = await account(`T38-${RUN}-5`, "IDRIS FAMILY", "billing", "Idris Umar", [["Idris", "Umar"]]);
  await entry(billingOld, daysAgo(150), "charge", 900_000);
  return { dauda, nhisOld, nhisRecent, nhisPaid, billingOld, dependant };
}

async function serviceChecks(tx: Client, s: Seed) {
  console.log("Search");
  const ids = async (q: Record<string, string>) => (await listBillingAccounts(tx, parseBillingFilter(q))).rows.map((r) => r.id);
  check((await ids({ q: "Dauda" })).includes(s.dauda), `"Dauda" finds the account`);
  check((await ids({ q: s.dependant })).includes(s.dauda), "a dependant's first name alone finds the father's account", s.dependant);
  check((await ids({ q: "0803 123 4567" })).includes(s.dauda), "a phone typed with spaces finds it");

  console.log("\nCover=NHIS + Oldest debt=90+");
  const nhis90 = await listBillingAccounts(tx, parseBillingFilter({ cover: "nhis", age: "90" }));
  const cutoff = daysAgo(90);
  check(nhis90.rows.every((r) => r.cover === "nhis" && r.oldestUnpaid !== null && r.oldestUnpaid <= cutoff), "every row is NHIS with an unpaid charge older than 90 days");
  const got = nhis90.rows.map((r) => r.id);
  check(got.includes(s.nhisOld), "includes the NHIS account still owing on a 120-day charge");
  check(!got.includes(s.nhisRecent), "leaves out an NHIS account whose debt is 20 days old");
  check(!got.includes(s.nhisPaid), "leaves out an NHIS account whose old charge was paid");
  check(!got.includes(s.billingOld), "leaves out a Billing account with old debt");
  check(nhis90.count === nhis90.rows.length, "the count line matches the rows", `${nhis90.count} vs ${nhis90.rows.length}`);
  check(nhis90.owedKobo === nhis90.rows.reduce((t, r) => t + Math.max(0, r.balanceKobo), 0), "the owed figure is the rows' sum");

  console.log("\nTotal owed");
  const all = await listBillingAccounts(tx, parseBillingFilter({}));
  const summary = await billingSummary(tx);
  const owingSum = all.rows.filter((r) => r.balanceKobo > 0).reduce((t, r) => t + r.balanceKobo, 0);
  const netSum = all.rows.reduce((t, r) => t + r.balanceKobo, 0);
  check(summary.totalOwedKobo === owingSum, "Total owed = the sum of every owing account's balance", `${summary.totalOwedKobo}`);
  check(summary.patientsOwedKobo + summary.schemesOwedKobo === summary.totalOwedKobo, "patients + schemes = total owed");
  const today = lagosToday();
  const money = await getFinanceReport(tx, resolvePeriod("custom", today, today));
  check(
    money.receivables.totalKobo === summary.totalOwedKobo,
    "Total owed = the Money page's receivables at the same moment",
    `billing ${summary.totalOwedKobo}, money ${money.receivables.totalKobo}`,
  );
  const ageSum = all.rows.reduce((t, r) => t + r.aging.currentKobo + r.aging.d30Kobo + r.aging.d60Kobo + r.aging.d90Kobo, 0);
  check(ageSum === owingSum, "the per-account ageing adds up to Total owed");
  const buckets = all.rows.reduce(
    (b, r) => ({ c: b.c + r.aging.currentKobo, d30: b.d30 + r.aging.d30Kobo, d60: b.d60 + r.aging.d60Kobo, d90: b.d90 + r.aging.d90Kobo }),
    { c: 0, d30: 0, d60: 0, d90: 0 },
  );
  const m = money.receivables;
  check(
    buckets.c === m.currentKobo && buckets.d30 === m.d30Kobo && buckets.d60 === m.d60Kobo && buckets.d90 === m.d90Kobo,
    "and its ageing buckets match the Money page's",
    JSON.stringify(buckets),
  );
  console.log(`  note: the sum of ALL balances, credits netted in, is ${netSum} (credits ${summary.creditKobo}); Total owed leaves credits out, as the Money page does.`);
}

class Rollback extends Error {}

async function main() {
  console.log("Part 1: the page's query, in a rolled-back transaction\n");
  try {
    await db.transaction(async (tx) => {
      await serviceChecks(tx, await seed(tx));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  if (process.argv.includes("--http")) await httpChecks();
  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
}

async function httpChecks() {
  const url = new URL(process.env.DATABASE_URL!);
  if (process.env.STEP37_TEST_DB_HOST !== url.host) throw new Error(`--http commits test data: set STEP37_TEST_DB_HOST=${url.host} only for a throwaway branch.`);
  const BASE = process.env.BASE_URL ?? "http://localhost:3000";
  const { auth } = await import("../src/lib/auth");
  console.log(`\nPart 2: over HTTP (${BASE}), data committed to ${url.host}\n`);
  await db.transaction((tx) => seed(tx).then(() => undefined));

  const cookies: Record<string, string> = {};
  for (const role of ["super_admin", "cashier", "reception", "doctor", "nurse", "pharmacist"] as const) {
    const email = `step38-${role}-${RUN}@test-step38.invalid`.toLowerCase();
    const res = await auth.api.signUpEmail({ body: { name: `Test ${role}`, email, password: "TestPassw0rd!38" }, asResponse: true });
    const id: string = (await res.clone().json()).user.id;
    await db.update(schema.user).set({ role }).where(eq(schema.user.id, id));
    const signIn = await auth.api.signInEmail({ body: { email, password: "TestPassw0rd!38" }, asResponse: true });
    cookies[role] = (signIn.headers.get("set-cookie") ?? "").split(/,(?=[^;]+?=)/).map((c) => c.split(";")[0]).join("; ");
  }
  const get = (role: string, path: string) => fetch(`${BASE}${path}`, { headers: { cookie: cookies[role] }, redirect: "manual" });

  for (const [role, expected] of [["doctor", 403], ["nurse", 403], ["pharmacist", 403], ["cashier", 200], ["reception", 200], ["super_admin", 200]] as const) {
    const res = await get(role, "/billing");
    await res.arrayBuffer();
    check(res.status === expected, `${role} opening /billing gets ${expected}`, String(res.status));
  }

  const filter = parseBillingFilter({ cover: "nhis", age: "90" });
  const html = await (await get("cashier", `/billing${billingQuery(filter)}`)).text();
  const onScreen = [...html.matchAll(/data-account="([^"]+)"/g)].map((m) => m[1]!.replace(/&#x2F;|&#47;/g, "/"));
  const countLine = /data-testid="billing-count"[^>]*>([^<]*)/.exec(html)?.[1] ?? "";
  check(countLine.startsWith(`${onScreen.length} account`), "the count line matches the visible rows", `${countLine.trim()} / ${onScreen.length} rows`);
  const xlsx = Buffer.from(await (await get("cashier", `/api/billing/export${billingQuery(filter)}`)).arrayBuffer());
  const sheet = readXlsxMoney(xlsx).Billing ?? [];
  const exported = [...new Set(sheet.map((r) => r.label).filter((l) => !/accounts$/.test(l)))];
  check(JSON.stringify(exported) === JSON.stringify(onScreen), "the Excel export under the filter holds exactly the rows on screen, in order", `${exported.length} vs ${onScreen.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
