/**
 * Step 63 checks: one document viewer for every printed document.
 *
 *   npx tsx scripts/test-step63.ts        static and unit checks (no database)
 *
 * The interaction checks (Fit page at 1280 and 1440, Ctrl + wheel anchored on
 * the pointer, drag, keys, resize) need a real browser and were run by hand
 * against a dev server on a Neon branch; this covers what can be checked here.
 *
 *   A  page geometry from the template: paper size, pdf-margin, header/footer
 *   B  pagination as Chrome prints: .page sheets, breaks under whole elements,
 *      never inside break-inside: avoid, a table's <thead> repeated
 *   C  Fit page / Fit width arithmetic and the 10–600% range
 *   D  one viewer everywhere: every entry point uses DocumentViewer, the old
 *      header component and the zoom library are gone from it
 *   E  print and PDF untouched: pdf.ts uses the same autofit, only ?png=1 is new
 */
import { readFileSync, existsSync } from "node:fs";
import { clampScale, fitScale, MAX_SCALE, MIN_SCALE, pageGeometry, paginate, viewerHtml } from "../src/lib/document-pages";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}
const read = (p: string) => readFileSync(p, "utf8");
const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

function geometryChecks() {
  const a4 = pageGeometry("<html><body>x</body></html>");
  check("A: A4 by default", near(a4.pageW, 793.7) && near(a4.pageH, 1122.5), `${a4.pageW}x${a4.pageH}`);
  check("A: no margins, header or footer by default", a4.margin.top === 0 && a4.margin.left === 0 && !a4.header && !a4.footer);
  const a5 = pageGeometry("<style>@page { size: A5 landscape; margin: 0 }</style>");
  check("A: A5 landscape (the receipt)", near(a5.pageW, 793.7) && near(a5.pageH, 559.4), `${a5.pageW}x${a5.pageH}`);
  const st = pageGeometry('<meta name="pdf-margin" content="10mm 10mm 12mm 10mm">');
  check("A: pdf-margin in mm, four values", near(st.margin.top, 37.8) && near(st.margin.bottom, 45.35) && near(st.margin.left, 37.8), JSON.stringify(st.margin));
  const one = pageGeometry('<meta name="pdf-margin" content="1in">');
  check("A: one margin value applies to all four sides", one.margin.top === 96 && one.margin.right === 96 && one.margin.bottom === 96 && one.margin.left === 96);
  const head = Buffer.from('<div style="height:30mm">Garden City — Nº</div>', "utf8").toString("base64");
  const withHead = pageGeometry(`<meta name="pdf-header-b64" content="${head}"><meta name="pdf-footer-b64" content="${head}">`);
  check("A: header and footer templates decoded as UTF-8", withHead.header?.includes("Garden City — Nº") === true && withHead.footer === withHead.header);
  const v = viewerHtml("<style>@media screen { body { background: #333 } } @media print { p { color: red } }</style>");
  check("A: on screen the page is drawn with its print styles (@media screen switched off)", v.includes("@media not all") && !/@media\s+screen/.test(v) && v.includes("@media print"));
}

// A stand-in Document: paginate reads only boxes, computed break-inside/display, .page, tables and heights.
type Box = { top: number; bottom: number; avoid?: boolean; display?: string; cls?: string; tHead?: Box | null; tag?: string };
function fakeDoc(height: number, boxes: Box[]) {
  const el = (b: Box): Box & { getBoundingClientRect: () => { top: number; bottom: number; height: number }; tHead: unknown } => ({ ...b, getBoundingClientRect: () => ({ top: b.top, bottom: b.bottom, height: b.bottom - b.top }), tHead: b.tHead ? el(b.tHead) : null });
  const els = boxes.map((b) => Object.assign(el(b), { __box: b }));
  const win = { scrollY: 0, getComputedStyle: (e: { avoid?: boolean; display?: string }) => ({ breakInside: e.avoid ? "avoid" : "auto", display: e.display ?? "block" }) };
  return {
    defaultView: win,
    documentElement: { scrollHeight: height },
    body: { scrollHeight: height, querySelectorAll: () => els },
    querySelectorAll: (sel: string) => (sel === ".page" ? els.filter((e) => e.cls === "page") : sel === "table" ? els.filter((e) => e.tag === "table") : []),
  } as unknown as Document;
}
const rows = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) }, (_, i) => ({ top: from + i * step, bottom: from + (i + 1) * step }));
const spans = (p: { parts: { top: number; bottom: number }[] }) => p.parts.map((s) => `${Math.round(s.top)}-${Math.round(s.bottom)}`).join("+");

function paginationChecks() {
  const flow = paginate(fakeDoc(2500, rows(0, 2500, 40)), 1000);
  check("B: a flowing document breaks under the last whole row that fits", flow.pages.map(spans).join(" | ") === "0-1000 | 1000-2000 | 2000-2500", flow.pages.map(spans).join(" | "));
  const avoid = paginate(fakeDoc(1500, [{ top: 0, bottom: 980 }, { top: 980, bottom: 1020, avoid: true }, { top: 985, bottom: 1000 }, { top: 1020, bottom: 1500 }]), 1000);
  check("B: never inside an element marked break-inside: avoid", spans(avoid.pages[0]!) === "0-980", avoid.pages.map(spans).join(" | "));
  const head = { top: 0, bottom: 100, display: "table-header-group" };
  const table = paginate(fakeDoc(2500, [{ top: 0, bottom: 2500, tag: "table", tHead: head }, head, ...rows(100, 2500, 50)]), 1000);
  check(
    "B: a table that runs on repeats its <thead> at the top of the next page",
    table.pages.map(spans).join(" | ") === "0-1000 | 0-100+1000-1900 | 0-100+1900-2500",
    table.pages.map(spans).join(" | "),
  );
  const sheets = paginate(fakeDoc(2245, [{ top: 0, bottom: 1122.5, cls: "page" }, { top: 1122.5, bottom: 2245, cls: "page" }]), 1122.52);
  check("B: each .page is one sheet (a pixel's grace for 297mm)", sheets.pages.length === 2 && spans(sheets.pages[1]!) === "1123-2245", sheets.pages.map(spans).join(" | "));
  check("B: the paginator is self-contained (it is serialised into the page for Save image)", !/\b(require|import)\b/.test(paginate.toString()));
}

function scaleChecks() {
  const a4 = { width: 793.7, height: 1122.5 };
  check("C: Fit page at 1280x748 shows the whole height", near(fitScale("page", { width: 1280, height: 748 }, a4), (748 - 44) / 1122.5));
  check("C: Fit width fills the stage less the 22px padding each side", near(fitScale("width", { width: 1440, height: 800 }, a4), (1440 - 44) / 793.7));
  check("C: Fit page of a wide receipt is held by the width", near(fitScale("page", { width: 900, height: 2000 }, { width: 793.7, height: 559.4 }), (900 - 44) / 793.7));
  check("C: range 10–600%", MIN_SCALE === 0.1 && MAX_SCALE === 6 && clampScale(0.01) === 0.1 && clampScale(9) === 6 && clampScale(1.5) === 1.5);
}

function staticChecks() {
  const viewer = read("src/components/forms/document-viewer.tsx");
  check("D: the viewer no longer uses the zoom library", !viewer.includes("react-zoom-pan-pinch"));
  check("D: stage / canvas / scaled sheet", viewer.includes("overflow-auto") && viewer.includes("data-canvas") && /scale\(/.test(viewer));
  check("D: Ctrl + wheel is taken from the browser (non-passive listener)", viewer.includes("passive: false") && viewer.includes("ctrlKey") && viewer.includes("preventDefault"));
  check("D: the hint", viewer.includes("Ctrl + scroll to zoom · drag to move"));
  check("D: the zoom bar presets", ["Fit width", "Fit page", "100%"].every((t) => viewer.includes(t)));
  check("D: keys + − 0 1", ['"0"', '"1"', '"+"', '"-"'].every((k) => viewer.includes(k)));
  check("D: Page n of N", viewer.includes("Page ") && viewer.includes(" of "));
  check("D: Print, Save image, Download PDF", ["Print", "Save image", "Download PDF"].every((t) => viewer.includes(t)));
  check("D: the old title-bar component is gone", !existsSync("src/components/forms/document-view-header.tsx"));
  const entries = [
    "src/app/(public)/s/[token]/page.tsx",
    "src/app/(staff)/documents/[recordId]/page.tsx",
    "src/app/(staff)/documents/receipt/[id]/page.tsx",
    "src/app/(staff)/documents/bill/[id]/page.tsx",
    "src/app/(staff)/documents/statement/[accountId]/page.tsx",
    "src/components/forms/pdf-preview-dialog.tsx",
  ];
  for (const f of entries) check(`D: ${f} uses DocumentViewer`, read(f).includes("<DocumentViewer") && !read(f).includes("document-view-header"));
  for (const f of entries.slice(2, 5)) {
    const body = read(f).split(/export default async function \w+\([^)]*\)[^{]*\{/)[1] ?? "";
    check(`D: ${f} checks access first`, /^\s*(const \w+ = )?await requireCan\(/.test(body));
  }
  check("D: admissions opens the bill in the viewer", read("src/components/admissions/admissions-view.tsx").includes("/documents/bill/"));
  check("D: the account opens the statement in the viewer", read("src/components/accounts/account-view.tsx").includes("/documents/statement/"));
  check("D: account receipts open in the viewer", read("src/components/accounts/account-payments.tsx").includes("/documents/receipt/"));
  check("D: the cashier's receipt list has View", read("src/components/cashier/receipt-list.tsx").includes("/documents/receipt/"));

  const pdf = read("src/lib/pdf.ts");
  check("E: pdf.ts autofits with the shared function, as before", pdf.includes('import { autofitPages } from "@/lib/document-pages"') && pdf.includes("page.evaluate(autofitPages)") && !/function autofitPages/.test(pdf));
  check("E: forms answer ?png=1 with a page image, otherwise as before", read("src/lib/pdf-templates/document-response.ts").includes('get("png")'));
  check("E: receipts answer ?png=1 with a page image", read("src/lib/receipt-response.ts").includes("documentImageResponse") && !read("src/lib/receipt-document.ts").includes("\"@/lib/pdf\""));
}

function main() {
  geometryChecks();
  paginationChecks();
  scaleChecks();
  staticChecks();
  console.log(`Step 63: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main();
