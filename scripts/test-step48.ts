/**
 * Step 48: error tracking must send the SHAPE of an error, never its contents.
 *
 *   npx tsx scripts/test-step48.ts
 *
 * Fires errors through the real Sentry SDK, with this app's beforeSend and
 * beforeBreadcrumb, carrying a realistic fake patient record everywhere it could
 * leak: the message, extra, contexts, user, tags, breadcrumbs, the request (body,
 * query, cookies, headers) and stack-frame variables. The transport records the
 * exact bytes that would leave the server; the test fails if any patient value is
 * in them. Also checks the message shaping, which errors raise alerts, and the
 * wiring. No server, no database, no network.
 */
import * as Sentry from "@sentry/node";
import { createTransport } from "@sentry/core";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scrubBreadcrumb, scrubEvent, shapeMessage } from "../src/lib/sentry-scrub";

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

// A realistic record: what a prescription save or a receipt write has in scope.
const patient = {
  surname: "Bello",
  firstNames: "Amina Zainab",
  hospitalNumber: "GCSH/2026/0042",
  dob: "1987-03-14",
  dobDisplay: "14/03/1987",
  phone: "08031234567",
  phoneIntl: "+2348031234567",
  email: "amina.bello@example.com",
  address: "12 Aba Road, Port Harcourt",
};
const clinical = {
  diagnosis: "Severe falciparum malaria with anaemia",
  provisionalDiagnosis: "Query typhoid fever",
  presentingComplaint: "Fever and vomiting for three days",
  items: [
    { drugName: "Artemether-Lumefantrine", dose: "80/480mg", frequency: "bd" },
    { drugName: "Paracetamol", dose: "1g", frequency: "tds" },
  ],
  results: { haemoglobin: "7.2 g/dL", malariaParasites: "+++", wbc: "12.9" },
};
const receipt = {
  receiptNo: 104233,
  payerName: "Musa Bello",
  totalKobo: 4_550_000,
  totalText: "₦45,500.00",
  lines: [{ description: "Full blood count for Amina Bello", amountKobo: 850_000 }],
};

// Every value that must not leave the process, as it could appear in text.
const FORBIDDEN = [
  "Bello", "Amina", "Zainab", "GCSH/2026/0042", "2026/0042", "1987-03-14", "14/03/1987", "08031234567", "8031234567",
  "amina.bello", "example.com", "Aba Road", "falciparum", "malaria", "anaemia", "typhoid", "vomiting",
  "Artemether", "Lumefantrine", "Paracetamol", "80/480", "haemoglobin", "7.2 g/dL", "12.9",
  "Musa", "45,500", "4550000", "850000", "Full blood count", "session_token_abc", "secret-cookie",
];

const sent: string[] = [];
Sentry.init({
  dsn: "https://public@o0.ingest.invalid/1",
  environment: "test",
  defaultIntegrations: false,
  // Deliberately permissive, to prove the scrubber, not the defaults, keeps the data out.
  dataCollection: { userInfo: true, cookies: true, httpHeaders: true, urlQueryParams: true, stackFrameVariables: true },
  transport: (options) =>
    createTransport(options, async (req) => {
      sent.push(typeof req.body === "string" ? req.body : new TextDecoder().decode(req.body as Uint8Array));
      return { statusCode: 200 };
    }),
  beforeSend: (event) => scrubEvent(event as unknown as Record<string, unknown>) as never,
  beforeBreadcrumb: (b) => scrubBreadcrumb(b as unknown as Record<string, unknown>) as never,
});

(async () => {
  // 1. An exception thrown while saving, with everything attached.
  Sentry.setTag("role", "doctor");
  Sentry.setUser({ id: "u_1", email: patient.email, username: "Amina Bello", ip_address: "102.89.1.1" });
  Sentry.setContext("patient", { ...patient, ...clinical });
  Sentry.setExtra("receipt", receipt);
  Sentry.addBreadcrumb({ category: "console", message: `Saving prescription for ${patient.firstNames} ${patient.surname}`, data: { arguments: [patient] } });
  Sentry.addBreadcrumb({ category: "ui.click", message: `button[aria-label="Open Amina Bello"]` });
  Sentry.addBreadcrumb({ category: "fetch", data: { url: `/api/patients/search?q=Amina+Bello&dob=1987-03-14`, method: "GET", status_code: 500 } });
  Sentry.addBreadcrumb({ category: "navigation", data: { from: "/records?q=GCSH/2026/0042", to: "/patients/7c1e0a2e-1111-4a4a-9999-0123456789ab" } });
  Sentry.addBreadcrumb({ category: "app", message: "receipt", data: receipt });
  // What the request-data integration attaches to a server event.
  const request = {
    url: "https://app.example/cashier?patient=Amina%20Bello&hn=GCSH/2026/0042",
      method: "POST",
      query_string: "patient=Amina%20Bello&hn=GCSH/2026/0042",
      data: JSON.stringify({ patient, clinical }),
      cookies: { "better-auth.session_token": "session_token_abc", other: "secret-cookie" },
      headers: { "user-agent": "Mozilla/5.0", cookie: "better-auth.session_token=session_token_abc", referer: "https://app.example/patients?q=Amina+Bello" },
  };
  Sentry.getCurrentScope().addEventProcessor((event) => ({ ...event, request }));
  try {
    const record = { patient, clinical, receipt };
    throw new Error(
      `Could not save prescription for ${record.patient.firstNames} ${record.patient.surname} (${record.patient.hospitalNumber}), DOB ${record.patient.dobDisplay}, phone ${record.patient.phone}, receipt total ${record.receipt.totalText}`,
    );
  } catch (err) {
    Sentry.captureException(err);
  }

  // 2. A drizzle-style query failure: the SQL parameters are the patient.
  Sentry.captureException(new Error(`Failed query: insert into patients (surname, first_names, dob, phone) values ($1, $2, $3, $4)\nparams: Bello,Amina Zainab,1987-03-14,08031234567`));

  // 3. A Postgres unique violation with its detail.
  Sentry.captureException(new Error(`duplicate key value violates unique constraint "patients_hospital_number_key". Key (hospital_number)=(GCSH/2026/0042) already exists.`));

  // 4. An event whose stack frames carry local variables (what includeLocalVariables would add).
  Sentry.captureEvent({
    level: "error",
    exception: {
      values: [
        {
          type: "TypeError",
          value: "Cannot read properties of undefined (reading 'amountKobo')",
          stacktrace: { frames: [{ filename: "cashier-service.ts", function: "issueReceiptAs", lineno: 300, vars: { payerName: "Musa Bello", lines: receipt.lines, patient } }] },
        },
      ],
    },
  });

  // 5. A captured message.
  Sentry.captureMessage(`Stock warning while dispensing Paracetamol to Amina Bello, GCSH/2026/0042`);

  await Sentry.flush(2000);
  const payload = sent.join("\n");
  if (process.argv.includes("--show")) console.log(payload);

  check("five events were sent", (payload.match(/"type":"event"/g) ?? []).length === 5, String((payload.match(/"type":"event"/g) ?? []).length));
  for (const value of FORBIDDEN) check(`payload has no ${JSON.stringify(value)}`, !payload.includes(value));
  check("the error's shape survives: type", payload.includes('"type":"Error"') && payload.includes('"type":"TypeError"'));
  check("the error's shape survives: message skeleton", payload.includes("Could not save prescription for [x] [x]"), payload.match(/Could not save[^"]*/)?.[0]);
  check("the error's shape survives: constraint name", payload.includes("patients_hospital_number_key"));
  check("the error's shape survives: SQL without params", payload.includes("insert into patients (surname, first_names, dob, phone)"));
  check("the error's shape survives: stack frame", payload.includes('"function":"issueReceiptAs"'));
  check("role tag sent", payload.includes('"role":"doctor"'));
  check("environment sent", payload.includes('"environment":"test"'));
  check("no user object", !/"user":\{/.test(payload));
  const firstEvent = sent[0]!.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((o) => o?.exception);
  check("all five breadcrumbs survive scrubbing (none dropped by a throw)", firstEvent?.breadcrumbs?.length === 5, JSON.stringify(firstEvent?.breadcrumbs?.map((b: { category: string }) => b.category)));
  check("no stack-frame variables", !payload.includes('"vars"'));
  check("no cookies", !payload.includes("cookie"));
  check("request URL kept without its query", payload.includes('"url":"https://app.example/cashier"'));

  // Message shaping on its own.
  for (const [input, want] of [
    ["No account for Amina Bello (GCSH/2026/0042), balance ₦12,500", "No account for [x] [x] ([redacted]), balance [redacted]"],
    ["Patient portion not posted: Account closed", "Patient portion not posted: Account closed"],
    ["CASHIER_DATABASE_URL is not set", "CASHIER_DATABASE_URL is not set"],
    ["Cannot read properties of undefined (reading 'diagnosis')", "Cannot read properties of undefined (reading 'diagnosis')"],
    ["select * from receipts where id = $1\nparams: 42", "select * from receipts where id = $#"],
  ] as const) check(`shape ${JSON.stringify(input)}`, shapeMessage(input) === want, shapeMessage(input));

  // Which failures alert (imported without "server-only": the predicate lives in error-report.ts).
  const src = read("src/lib/error-report.ts");
  const fn = src.slice(src.indexOf("export function isDatabaseFailure"), src.indexOf("/** The last 50"));
  const isDatabaseFailure = new Function(`${fn.replace("export function", "return function").replace(/: unknown|: boolean|as \{[^}]*\} \| undefined|as typeof e/g, "")}`)() as (e: unknown) => boolean;
  check("connection lost alerts", isDatabaseFailure({ code: "ECONNRESET" }));
  check("serialization failure alerts", isDatabaseFailure({ cause: { code: "40001" } }));
  check("missing table alerts", isDatabaseFailure({ cause: { code: "42P01" } }));
  check("unique violation does not alert (callers handle it)", !isDatabaseFailure({ cause: { code: "23505" } }));
  check("an app-thrown refusal does not alert", !isDatabaseFailure(new Error("Patient portion not posted")));
  check("a refused alert email is logged, addresses masked", /\[alert email\]/.test(src) && /\\S\+@\\S\+/.test(src));
  check("a failed alert email doesn't hold back the next one", src.indexOf("lastEmailed.set(kind, now)") > src.indexOf("if (!results.some((r) => r.success)) return;"));

  // Wiring.
  // With a src/ folder Next 16 only registers src/instrumentation.ts; a root copy still
  // compiles locally but is left out of the deployed functions, so it never runs on Vercel.
  check("instrumentation.ts is in src/, where Next looks for it", existsSync("src/instrumentation.ts") && !existsSync("instrumentation.ts"));
  const inst = read("src/instrumentation.ts");
  check("unhandled server errors reported", /onRequestError/.test(inst) && /reportError\(err, \{ kind: "server"/.test(inst));
  check("control flow (404, redirect, 403) skipped", /digest\.startsWith\("NEXT_"\)/.test(inst));
  check("Sentry is called before anything that can fail", inst.indexOf("captureRequestError") < inst.indexOf('await import("@/lib/error-report")') && /console\.error\("\[onRequestError\]/.test(inst));
  check("client ignores network blips", /Failed to fetch/.test(read("instrumentation-client.ts")));
  for (const f of ["sentry.server.config.ts", "sentry.edge.config.ts", "instrumentation-client.ts"]) {
    const s = read(f);
    check(`${f}: scrubs, tags environment, collects nothing`, /scrubEvent/.test(s) && /environment:/.test(s) && /userInfo: false/.test(s) && /tracesSampleRate: 0/.test(s));
  }
  check("role tag set where the role is checked", /Sentry\.setTag\("role", role\)/.test(read("src/lib/authz.ts")));
  check("transactions alert", /alertOnFailedTransactions\(drizzle/.test(read("src/db/index.ts")) && /alertOnFailedTransactions\(drizzle/.test(read("src/db/cashier.ts")));
  check("receipt issue alerts", /withPaymentAlert/.test(read("src/app/api/cashier/receipts/route.ts")));
  check("receipt void alerts", /withPaymentAlert/.test(read("src/app/api/cashier/receipts/[id]/void/route.ts")));
  check("account payment and sale alert", (read("src/lib/actions/cashier.ts").match(/withPaymentAlert\(/g) ?? []).length === 2);
  const health = read("src/app/api/health/route.ts");
  check("/api/health queries the database and returns { ok, db, time }", /databaseAnswers/.test(health) && /\{ ok: db, db, time:/.test(health) && /503/.test(health));
  const cron = read("src/lib/cron-monitor.ts");
  check("cron monitor: only Vercel's own calls check in", /vercel-cron/.test(cron) && /status: "in_progress"/.test(cron) && /res\.status >= 500 \? "error" : "ok"/.test(cron));
  check("appointment reminders are monitored (the one free monitor)", /monitorCron\("\/api\/cron\/appointment-reminders"/.test(read("src/app/api/cron/appointment-reminders/route.ts")));
  check("Settings has an Errors tab", /id: "errors"/.test(read("src/app/(staff)/(super)/settings/page.tsx")));
  check("runbook exists and names the monitor", existsSync(join(ROOT, "docs/RUNBOOK.md")) && /Uptime monitor \(Sentry/.test(read("docs/RUNBOOK.md")) && /gardencityhospital\.vercel\.app\/api\/health/.test(read("docs/RUNBOOK.md")));

  if (fail) console.log("\n--- payload sample ---\n" + payload.slice(0, 3000));
  console.log(fail ? `\n${fail} FAILED, ${passed} passed.` : `\nAll ${passed} passed.`);
  process.exit(fail ? 1 : 0);
})();
