/**
 * Step 44 / docs/UI.md rule 18: every dialog sits on the one shell, so no
 * dialog can grow past the window and push its buttons off-screen.
 *
 *   npx tsx scripts/test-step44.ts
 *
 * Reads every .tsx under src (no server, no database):
 * - Every <DialogContent> lets the shell pin its footer: the DialogFooter is a
 *   direct child, or inside plain elements / conditionals with at most one
 *   wrapper element (usually the <form>). A footer buried inside another
 *   component can't be lifted out, so it fails here. layout="custom" dialogs
 *   must mark their own scroll region (dialog-body) or scroll as a whole.
 * - Every hand-rolled Radix DialogPrimitive.Content carries the .dialog class,
 *   except the full-screen viewers listed below.
 * - The shell itself: the .dialog ceiling in globals.css, DialogContent on it,
 *   and rule 18 in docs/UI.md.
 * The 768px screenshots are the other half of the check; this keeps it true
 * for dialogs added later.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

const ROOT = join(__dirname, "..");
const SRC = join(ROOT, "src");
let fail = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

/** Full-screen viewers and the side drawer, not centred dialogs: they take the window's full height on purpose. */
const VIEWERS = new Set(["components/messages/image-lightbox.tsx", "components/forms/pdf-preview-dialog.tsx", "components/ui/sheet.tsx"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const tagOf = (n: ts.Node): string | null =>
  ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : null;

function attr(n: ts.JsxElement, name: string): string | null {
  for (const a of n.openingElement.attributes.properties) {
    if (ts.isJsxAttribute(a) && a.name.getText() === name && a.initializer) return a.initializer.getText();
  }
  return null;
}

let dialogs = 0;
for (const file of walk(SRC)) {
  const rel = relative(SRC, file).split(sep).join("/");
  if (rel === "components/ui/dialog.tsx") continue;
  const src = readFileSync(file, "utf8");
  if (!src.includes("DialogContent") && !src.includes("DialogPrimitive.Content")) continue;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const visit = (n: ts.Node) => {
    const tag = tagOf(n);
    if (tag === "DialogContent" && ts.isJsxElement(n)) {
      dialogs++;
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const where = `${rel}:${line}`;
      if (attr(n, "layout")?.includes("custom")) {
        const text = n.getText();
        check(`${where} (custom layout) marks its scroll region`, /dialog-body/.test(text) || /overflow-y-auto/.test(attr(n, "className") ?? ""));
      } else {
        // Each path from DialogContent down to a DialogFooter: how many elements it passes through.
        const paths: string[][] = [];
        const find = (m: ts.Node, trail: string[]) => {
          const t = tagOf(m);
          if (t === "DialogFooter") return void paths.push(trail);
          const next = t && m !== n ? [...trail, t] : trail;
          ts.forEachChild(m, (c) => find(c, next));
        };
        find(n, []);
        for (const p of paths) {
          const components = p.filter((t) => /^[A-Z]/.test(t));
          check(`${where} footer is not inside another component`, components.length === 0, p.join(" > "));
          check(`${where} footer is at most one wrapper deep`, p.length <= 1, p.join(" > "));
        }
      }
    }
    if (tag === "DialogPrimitive.Content" && !VIEWERS.has(rel)) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const el = ts.isJsxElement(n) ? n : null;
      const cls = el ? (attr(el, "className") ?? "") : "";
      check(`${rel}:${line} hand-rolled dialog uses the .dialog shell`, /["'`\s]dialog\s/.test(cls));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
check("dialogs were found", dialogs > 40, String(dialogs));

const css = readFileSync(join(SRC, "app", "globals.css"), "utf8");
check("globals.css: .dialog ceiling is min(90vh, 640px)", /\.dialog\s*\{[^}]*max-height:\s*min\(90vh,\s*640px\)/.test(css));
check("globals.css: .dialog-body scrolls", /\.dialog-body\s*\{[^}]*overflow-y:\s*auto/.test(css));
check("globals.css: header and footer pinned", /\.dialog-header\s*\{\s*flex:\s*none/.test(css) && /\.dialog-footer\s*\{\s*flex:\s*none/.test(css));
const ui = readFileSync(join(SRC, "components", "ui", "dialog.tsx"), "utf8");
check("DialogContent sits on the shell", /"dialog fixed/.test(ui) && /arrange\(children\)/.test(ui));
const doc = readFileSync(join(ROOT, "docs", "UI.md"), "utf8");
check("docs/UI.md has rule 18", /18\. A dialog never grows past the window/.test(doc));

console.log(fail ? `\n${fail} FAILED, ${passed} passed (${dialogs} dialogs).` : `\nAll ${passed} passed (${dialogs} dialogs).`);
process.exit(fail ? 1 : 0);
