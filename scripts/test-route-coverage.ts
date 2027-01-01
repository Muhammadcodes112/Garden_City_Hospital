/**
 * Step 37: deny by default. Walks every route in the app and fails if any
 * lacks a role declaration:
 *
 *   - every page (src/app/**\/page.tsx): the default export,
 *   - every route handler (src/app/**\/route.ts): each exported HTTP method,
 *   - every server action (each exported function of a "use server" file),
 *
 * must make its FIRST statement one of
 *
 *   [const x =] await requireRole(...) | await requireCan(...)
 *   publicRoute("why")                 | cronRoute(request)
 *
 * or a call to a function in the same file whose own first statement is one
 * (one hop, so a small `actor()` helper is fine). Anything else, including a
 * check that comes second, fails. This is what keeps a new route from going
 * out with no check because someone forgot it.
 *
 *   npx tsx scripts/test-route-coverage.ts           pass/fail
 *   npx tsx scripts/test-route-coverage.ts --list    also print every route and what it declares
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { NAV_ITEMS, navHrefsFor } from "../src/components/layout/nav-items";
import { ROLES } from "../src/lib/permissions";

const ROOT = join(__dirname, "..");
const GUARDS = new Set(["requireRole", "requireCan", "publicRoute", "cronRoute"]);
const HTTP = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The guard a statement calls, as "requireCan(\"x\")", or null. */
function guardOf(stmt: ts.Statement | undefined, src: ts.SourceFile, locals: Map<string, Fn>, depth = 0): string | null {
  if (!stmt) return null;
  let expr: ts.Expression | undefined;
  if (ts.isExpressionStatement(stmt)) expr = stmt.expression;
  else if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) expr = stmt.declarationList.declarations[0]!.initializer;
  else if (ts.isReturnStatement(stmt)) expr = stmt.expression;
  if (!expr) return null;
  const awaited = ts.isAwaitExpression(expr);
  if (awaited) expr = (expr as ts.AwaitExpression).expression;
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) return null;
  const name = expr.expression.text;
  if (GUARDS.has(name)) {
    // requireRole/requireCan are async: un-awaited, the check would not stop the request.
    if ((name === "requireRole" || name === "requireCan") && !awaited) return null;
    return expr.getText(src).replace(/\s+/g, " ");
  }
  const local = locals.get(name);
  if (local && depth === 0 && awaited) {
    const inner = guardOf(firstStatement(local), src, locals, 1);
    return inner ? `${name}() → ${inner}` : null;
  }
  return null;
}

function firstStatement(fn: Fn): ts.Statement | undefined {
  const body = fn.body;
  if (!body) return undefined;
  if (ts.isBlock(body)) return body.statements[0];
  return ts.factory.createExpressionStatement(body); // arrow with expression body
}

function isExported(node: ts.Node): boolean {
  return !!ts.getCombinedModifierFlags(node as ts.Declaration) && (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
}

type Entry = { file: string; name: string; guard: string | null };

function inspect(file: string): Entry[] {
  const text = readFileSync(file, "utf8");
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = relative(ROOT, file).split(sep).join("/");
  const isPage = /\/page\.tsx$/.test(rel);
  const isRoute = /\/route\.ts$/.test(rel);
  const isAction = /^\s*["']use server["']/.test(text);
  if (!isPage && !isRoute && !isAction) return [];

  const locals = new Map<string, Fn>();
  const exported: { name: string; fn: Fn | null; node: ts.Node }[] = [];

  for (const stmt of src.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      locals.set(stmt.name.text, stmt);
      const isDefault = (ts.getCombinedModifierFlags(stmt) & ts.ModifierFlags.Default) !== 0;
      if (isExported(stmt)) exported.push({ name: isDefault ? "default" : stmt.name.text, fn: stmt, node: stmt });
    } else if (ts.isFunctionDeclaration(stmt) && !stmt.name && isExported(stmt)) {
      exported.push({ name: "default", fn: stmt, node: stmt });
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        const init = d.initializer;
        const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null;
        if (ts.isIdentifier(d.name) && fn) locals.set(d.name.text, fn);
        if (isExported(stmt)) {
          // `export const { GET, POST } = handler(...)` and friends: not a function we can inspect.
          const names = ts.isIdentifier(d.name) ? [d.name.text] : ts.isObjectBindingPattern(d.name) ? d.name.elements.map((e) => e.name.getText(src)) : [];
          for (const n of names) exported.push({ name: n, fn, node: d });
        }
      }
    } else if (ts.isExportAssignment(stmt)) {
      const e = stmt.expression;
      const fn = ts.isIdentifier(e) ? locals.get(e.text) ?? null : ts.isArrowFunction(e) || ts.isFunctionExpression(e) ? e : null;
      exported.push({ name: "default", fn, node: stmt });
    }
  }

  // `export { GET, POST }` / `export { handler as GET }`: resolved once every local is known.
  for (const stmt of src.statements) {
    if (!ts.isExportDeclaration(stmt) || stmt.moduleSpecifier || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue;
    for (const el of stmt.exportClause.elements) {
      exported.push({ name: el.name.text, fn: locals.get((el.propertyName ?? el.name).text) ?? null, node: el });
    }
  }

  const entries: Entry[] = [];
  for (const { name, fn } of exported) {
    if (isPage && name !== "default") continue;
    if (isRoute && !HTTP.has(name)) continue;
    if (isAction && !isPage && !isRoute && !fn) continue; // exported types/consts in a "use server" file
    entries.push({ file: rel, name, guard: fn ? guardOf(firstStatement(fn), src, locals) : null });
  }
  if (isPage && !entries.length) entries.push({ file: rel, name: "default", guard: null });
  return entries;
}

const files = walk(join(ROOT, "src")).filter((f) => /\.(ts|tsx)$/.test(f));
const entries = files.flatMap(inspect).sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
const missing = entries.filter((e) => !e.guard);

if (process.argv.includes("--list")) {
  for (const e of entries) console.log(`${e.guard ? "ok  " : "MISS"} ${e.file} ${e.name}  ${e.guard ?? ""}`);
  console.log("");
}

const pages = entries.filter((e) => e.file.endsWith("/page.tsx")).length;
const routes = entries.filter((e) => e.file.endsWith("/route.ts")).length;
const actions = entries.length - pages - routes;
console.log(`Route coverage: ${entries.length} entry points (${pages} pages, ${routes} route handlers, ${actions} server actions).`);
if (missing.length) {
  console.error(`\nFAIL: ${missing.length} with no role declaration as their first statement:`);
  for (const m of missing) console.error(`  ${m.file}  ${m.name}`);
  process.exit(1);
}
console.log("PASS: every one declares who may call it.");

// --- Step 55: a document is checked by WHAT IT IS, at every way in -----------
// Anything that draws a clinical document (its HTML template, or the viewer
// page) must ask canViewForm() for that document. The one exception is the
// public share link, whose token is the credential (publicRoute / getPublicShareData).
// Step 63: the viewer also shows receipts and statements. Those are billing
// papers, not clinical documents, checked by billing permission as their API
// routes are, so a viewer page whose source is one of them is not counted.
const DRAWS_DOCUMENT = /\b(prescriptionPdfHtml|labRequestPdfHtml|medicalReportPdfHtml|medicalBillHtml)\(|<DocumentViewer\b/;
const BILLING_VIEWER = /source=\{\{\s*kind:\s*"(receipt|statement)"/;
const drawing = files
  .map((f) => ({ rel: relative(ROOT, f).split(sep).join("/"), text: readFileSync(f, "utf8") }))
  .filter(({ rel, text }) => !rel.startsWith("src/lib/pdf-templates/") && !rel.startsWith("src/components/") && DRAWS_DOCUMENT.test(text))
  .filter(({ text }) => !(BILLING_VIEWER.test(text) && !/\b(prescriptionPdfHtml|labRequestPdfHtml|medicalReportPdfHtml|medicalBillHtml)\(/.test(text)));
const unchecked = drawing.filter(({ text }) => !/\bcanViewForm\(/.test(text) && !/\bpublicRoute\(|export async function getPublicShareData\b/.test(text));
console.log(`Documents: ${drawing.length} places draw a clinical document.`);
if (unchecked.length) {
  console.error(`\nFAIL: ${unchecked.length} draw a document without asking canViewForm():`);
  for (const u of unchecked) console.error(`  ${u.rel}`);
  process.exit(1);
}
console.log("PASS: each asks canViewForm() for the document, or is the public share link.");

// --- Step 55: the sidebar comes from the permission table, never the other way round ---
{
  const strays: string[] = [];
  for (const role of ROLES) {
    for (const href of navHrefsFor(role)) {
      const item = NAV_ITEMS.find((i) => i.href === href);
      if (!item || !item.roles.includes(role)) strays.push(`${role} → ${href}`);
    }
  }
  if (strays.length) {
    console.error(`\nFAIL: the sidebar shows links the permission table doesn't give:`);
    for (const x of strays) console.error(`  ${x}`);
    process.exit(1);
  }
  console.log("PASS: every sidebar link is one the permission table gives that role.");
}
