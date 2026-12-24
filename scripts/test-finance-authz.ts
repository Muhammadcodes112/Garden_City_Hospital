/**
 * Step 34: the money page is super admin ONLY, enforced on the server. Hits a
 * REAL running server (BASE_URL, default http://localhost:3000) with a REAL
 * admin session and asserts the HTTP status of the page and its endpoints:
 * 403 for an admin, 401 with no session. The admin account is created for the
 * run (@test-authz.invalid) and deleted at the end, pass or fail.
 *
 *   npx tsx scripts/test-finance-authz.ts     (with the app running)
 */
import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { account as accountTable, session as sessionTable, user as userTable } from "../src/db/schema";
import { auth } from "../src/lib/auth";

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const created: string[] = [];
let failed = 0;

function expect(actual: number, wanted: number, what: string) {
  if (actual === wanted) console.log(`  PASS: ${what} → ${actual}`);
  else {
    failed++;
    console.error(`  FAIL: ${what} → ${actual} (expected ${wanted})`);
  }
}

async function adminSession(): Promise<string> {
  const email = `finance-authz-${Date.now()}@test-authz.invalid`;
  const password = "TestPassw0rd!23";
  const res = await auth.api.signUpEmail({ body: { name: "Finance Authz Admin", email, password }, asResponse: true });
  const userId: string = (await res.clone().json()).user.id;
  created.push(userId);
  await db.update(userTable).set({ role: "doctor" }).where(eq(userTable.id, userId));
  const signIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  return (signIn.headers.get("set-cookie") || "")
    .split(/,(?=[^;]+?=)/)
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function status(path: string, cookie = ""): Promise<number> {
  return (await fetch(`${BASE_URL}${path}`, { headers: cookie ? { cookie } : {}, redirect: "manual" })).status;
}

async function main() {
  const cookie = await adminSession();
  const paths = ["/finance?period=month", "/finance?period=custom&from=2026-01-01&to=2026-12-31", "/api/finance/export?period=month", "/api/finance/summary?period=month&html=1"];
  console.log("An admin (not a super admin):");
  for (const p of paths) expect(await status(p, cookie), 403, `GET ${p}`);
  console.log("No session at all:");
  for (const p of paths.filter((x) => x.startsWith("/api/"))) expect(await status(p), 401, `GET ${p}`);
}

main()
  .catch((err) => {
    failed++;
    console.error(err);
  })
  .finally(async () => {
    if (created.length) {
      await db.delete(sessionTable).where(inArray(sessionTable.userId, created)).catch((e) => console.error("cleanup sessions:", e.message));
      await db.delete(accountTable).where(inArray(accountTable.userId, created)).catch((e) => console.error("cleanup accounts:", e.message));
      await db.delete(userTable).where(inArray(userTable.id, created)).catch((e) => console.error("cleanup user:", e.message));
      console.log(`Cleaned up ${created.length} test account(s).`);
    }
    console.log(failed ? `\n${failed} check(s) failed` : "\nAll finance authorization checks passed.");
    process.exit(failed ? 1 : 0);
  });
