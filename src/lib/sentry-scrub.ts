/**
 * Strips patient- and message-identifying data from Sentry events before
 * they leave the process, in both directions:
 *  - by key name, wherever it appears in the event/breadcrumb object graph
 *    (covers patients.*, form_records.data, message bodies/notes, etc.)
 *  - by pattern, for values that look like this app's hospital number
 *    format even when found under an unrelated key (defense in depth).
 *
 * Must stay edge-runtime-safe (no Node-only APIs) — it's imported by the
 * server, edge, and client Sentry configs alike.
 */

const SENSITIVE_KEYS = new Set(
  [
    "surname",
    "firstNames",
    "firstName",
    "lastName",
    "patientName",
    "fullName",
    "name",
    "hospitalNumber",
    "xRayNumber",
    "dob",
    "phone",
    "address",
    "nextOfKinName",
    "nextOfKinRelationship",
    "nextOfKinPhone",
    "nextOfKinAddress",
    "placeOfOrigin",
    "tribe",
    "occupation",
    "religion",
    "bloodGroup",
    "genotype",
    "allergies",
    "data", // form_records.data JSONB — the entire form content
    "caseFileData",
    "searchText",
    "body", // message body
    "note", // send-to-colleague note
    // Step 48: clinical content, drugs, lab values, receipts and money.
    "email",
    "userName",
    "displayName",
    "accountName",
    "payerName",
    "payer",
    "nextOfKin",
    "notes",
    "summary", // activity log lines name the patient
    "metadata",
    "description", // receipt and account lines carry names and services
    "diagnosis",
    "diagnoses",
    "provisionalDiagnosis",
    "complaint",
    "presentingComplaint",
    "history",
    "examination",
    "findings",
    "impression",
    "plan",
    "drug",
    "drugName",
    "drugs",
    "medication",
    "medications",
    "dose",
    "items",
    "lines",
    "results",
    "result",
    "labValues",
    "tests",
    "receipt",
    "receipts",
    "receiptLines",
    "amount",
    "amountKobo",
    "totalKobo",
    "paidKobo",
    "valueKobo",
    "coveredKobo",
    "priceKobo",
    "balanceKobo",
    "total",
    "params", // SQL parameters
  ].map((k) => k.toLowerCase()),
);

// Matches this app's hospital number formats (e.g. "GCSH/2026/008") and
// Nigerian-style phone numbers, even inside an otherwise-unredacted string.
const HOSPITAL_NUMBER_PATTERN = /\b[A-Z]{2,}\/\d{4}\/\d+\b/g;
const PHONE_PATTERN = /\b(?:\+?234|0)\d{9,10}\b/g;
// Step 48: money, dates (dates of birth) and email addresses inside any string.
const NAIRA_PATTERN = /(?:₦|NGN\s?|N(?=\d))\s?\d[\d,]*(?:\.\d+)?/g;
const DATE_PATTERN = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b/g;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

const REDACTED = "[redacted]";

function redactString(value: string): string {
  return value
    .replace(HOSPITAL_NUMBER_PATTERN, REDACTED)
    .replace(PHONE_PATTERN, REDACTED)
    .replace(NAIRA_PATTERN, REDACTED)
    .replace(DATE_PATTERN, REDACTED)
    .replace(EMAIL_PATTERN, REDACTED);
}

function scrubValue(value: unknown, depth: number): unknown {
  if (depth > 8) return REDACTED;
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : scrubValue(val, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Step 48: the SHAPE of an error message, never its contents. A message like
 * "No account for Amina Bello (GCSH/2026/0042), balance ₦12,500" becomes
 * "No account for [x] [x] ([redacted]), balance [redacted]": every digit, quoted
 * value, email, SQL parameter list and Title-case word after the first goes.
 * Snake_case identifiers in quotes (constraint and column names) stay, because
 * they say WHERE it broke without saying about whom.
 */
export function shapeMessage(message: unknown): string {
  if (typeof message !== "string") return "";
  let m = message.split(/\n?\s*params:/i)[0]!; // drizzle: "Failed query: … params: Amina,Bello"
  m = m.replace(/=\([^)]*\)/g, "=([redacted])"); // postgres detail: Key (hospital_number)=(GCSH/2026/0042)
  m = m.replace(/(["'`])(.*?)\1/g, (_, q: string, inner: string) => (/^[a-z0-9_.]+$/.test(inner) ? `${q}${inner}${q}` : `${q}[redacted]${q}`));
  m = redactString(m);
  m = m.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]");
  m = m.replace(/\d+(?:[.,]\d+)*/g, "#");
  // A Title-case word that doesn't start a sentence is probably a name.
  m = m.replace(/(^|[.:!?]\s+|\()?(\b[A-Z][a-z]+\b)/g, (all, start: string | undefined, word: string, offset: number) =>
    start !== undefined || offset === 0 ? all : "[x]",
  );
  return m.slice(0, 300);
}

function stripQuery(url: unknown): unknown {
  return typeof url === "string" ? url.split("?")[0]!.split("#")[0] : url;
}

/** Contexts Sentry and Next add that describe the machine, not the person. Anything else is dropped. */
const SAFE_CONTEXTS = new Set(["os", "browser", "runtime", "device", "app", "trace", "nextjs", "cloud_resource", "culture", "response"]);

/**
 * Applied in beforeSend. Scrubs the whole event by key and pattern, then keeps
 * only the error's shape: the type, a shaped message, the stack frames without
 * their variables, the route without its query, and the tags.
 */
export function scrubEvent<T extends Record<string, unknown>>(event: T): T {
  const scrubbed = scrubValue(event, 0) as Record<string, unknown>;

  const request = scrubbed.request as Record<string, unknown> | undefined;
  if (request) {
    delete request.data;
    delete request.cookies;
    delete request.query_string;
    delete request.env;
    request.url = stripQuery(request.url);
    const headers = request.headers as Record<string, unknown> | undefined;
    request.headers = headers?.["user-agent"] ? { "user-agent": headers["user-agent"] } : {};
  }

  delete scrubbed.user; // the role travels as a tag; never a name, email or IP
  delete scrubbed.extra;
  if (scrubbed.contexts && typeof scrubbed.contexts === "object") {
    scrubbed.contexts = Object.fromEntries(Object.entries(scrubbed.contexts as Record<string, unknown>).filter(([k]) => SAFE_CONTEXTS.has(k)));
  }
  if (scrubbed.tags && typeof scrubbed.tags === "object") {
    for (const [k, v] of Object.entries(scrubbed.tags as Record<string, unknown>)) (scrubbed.tags as Record<string, unknown>)[k] = stripQuery(v);
  }

  if (typeof scrubbed.message === "string") scrubbed.message = shapeMessage(scrubbed.message);
  else if (scrubbed.message && typeof scrubbed.message === "object") {
    const msg = scrubbed.message as Record<string, unknown>;
    scrubbed.message = { formatted: shapeMessage(msg.formatted ?? msg.message) };
  }
  if (typeof scrubbed.transaction === "string") scrubbed.transaction = stripQuery(scrubbed.transaction);

  const exception = scrubbed.exception as { values?: Record<string, unknown>[] } | undefined;
  for (const ex of exception?.values ?? []) {
    ex.value = shapeMessage(ex.value);
    const frames = (ex.stacktrace as { frames?: Record<string, unknown>[] } | undefined)?.frames ?? [];
    for (const f of frames) delete f.vars; // local variables are exactly where a patient record sits
  }

  if (Array.isArray(scrubbed.breadcrumbs)) {
    scrubbed.breadcrumbs = (scrubbed.breadcrumbs as Record<string, unknown>[]).map((b) => scrubBreadcrumb(b));
  }
  return scrubbed as T;
}

/**
 * Applied in beforeBreadcrumb. Console breadcrumb messages are free-form
 * text written by our own console.log/error calls — there's no reliable
 * regex for an arbitrary human name, so pattern-matching alone can't
 * guarantee a patient's name never slips through (e.g. "Saving patient
 * Jane Doe" — "Jane Doe" isn't shaped like anything our patterns catch).
 * Dropping the message outright for console breadcrumbs is the only way to
 * make that an actual guarantee rather than a best effort; category/level
 * still make it to Sentry, which is enough to see that a log happened.
 */
export function scrubBreadcrumb<T extends Record<string, unknown>>(breadcrumb: T): T {
  const scrubbed = scrubValue(breadcrumb, 0) as T & { category?: string; message?: unknown; data?: Record<string, unknown> };
  if (scrubbed.category === "console" && typeof scrubbed.message === "string") {
    scrubbed.message = REDACTED;
  } else if (typeof scrubbed.message === "string") {
    // Step 48: click breadcrumbs name the element ("Open Amina Bello"); keep the shape only.
    scrubbed.message = shapeMessage(scrubbed.message);
  }
  // "data" is a sensitive key, so it is usually "[redacted]" by now; only an object has fields to tidy.
  if (scrubbed.data && typeof scrubbed.data === "object") {
    for (const k of ["url", "from", "to"]) if (k in scrubbed.data) scrubbed.data[k] = stripQuery(scrubbed.data[k]);
    delete scrubbed.data.arguments; // console arguments
  }
  return scrubbed;
}
