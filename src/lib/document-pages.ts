/**
 * Step 63: how a printed document is laid out on paper, worked out from its
 * own HTML, so the viewer (src/components/forms/document-viewer.tsx) and the
 * page images (src/lib/pdf-page-renderer.ts) show the pages as they print.
 *
 * The functions that run inside a document (autofitPages, paginate) use
 * nothing from outside themselves: Puppeteer sends them to the page as text.
 */

const PX_PER_MM = 96 / 25.4;

const PAPER_MM: Record<string, [number, number]> = { a3: [297, 420], a4: [210, 297], a5: [148, 210], letter: [215.9, 279.4] };

export type PageGeometry = {
  /** The sheet, in CSS px. */
  pageW: number;
  pageH: number;
  /** The printed margins, in CSS px (from <meta name="pdf-margin">; zero when it has none). */
  margin: { top: number; right: number; bottom: number; left: number };
  /** Puppeteer's repeating header and footer, drawn in the top and bottom margins of every page. */
  header: string | null;
  footer: string | null;
};

function toPx(v: string): number {
  const m = /^(-?[\d.]+)(mm|cm|in|px|pt)?$/.exec(v.trim());
  if (!m) return 0;
  const n = parseFloat(m[1]!);
  return { mm: n * PX_PER_MM, cm: n * 10 * PX_PER_MM, in: n * 96, pt: (n * 96) / 72, px: n }[m[2] ?? "px"] ?? n;
}

function meta(html: string, name: string): string | null {
  return new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(html)?.[1] ?? null;
}

function fromBase64(b64: string): string {
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** The paper size from the document's `@page { size }`, its margins and header/footer from the meta tags src/lib/pdf.ts reads. */
export function pageGeometry(html: string): PageGeometry {
  const size = /@page\s*\{[^}]*size:\s*([^;}]+)/i.exec(html)?.[1]?.trim().toLowerCase() ?? "a4";
  const [w, h] = PAPER_MM[size.split(/\s+/)[0]!] ?? PAPER_MM.a4!;
  const landscape = /landscape/.test(size);
  const parts = (meta(html, "pdf-margin") ?? "").trim().split(/\s+/).filter(Boolean).map(toPx);
  const [top = 0, right = top, bottom = top, left = right] = parts;
  const header = meta(html, "pdf-header-b64");
  const footer = meta(html, "pdf-footer-b64");
  return {
    pageW: (landscape ? h : w) * PX_PER_MM,
    pageH: (landscape ? w : h) * PX_PER_MM,
    margin: { top, right, bottom, left },
    header: header ? fromBase64(header) : null,
    footer: footer ? fromBase64(footer) : null,
  };
}

/**
 * The document as it prints, for reading on screen: its screen-only rules are
 * switched off (they widen the page to the window or add a grey backdrop),
 * so it lays out as it does on paper.
 */
export function viewerHtml(html: string): string {
  return html.replace(/@media\s+screen\b/g, "@media not all");
}

/**
 * The last fitting pass src/lib/pdf.ts makes before printing: a fixed page
 * whose content runs long is shrunk (to 85% at most) to stay on one page.
 */
export function autofitPages(doc: Document = document): void {
  const MIN_SCALE = 0.85;

  doc.querySelectorAll<HTMLElement>(".page[data-autofit]").forEach((page) => {
    const inner = page.querySelector<HTMLElement>(".autofit-inner");
    if (!inner) return;

    inner.style.transform = "none";
    inner.style.width = "100%";

    const style = (doc.defaultView || window).getComputedStyle(page);
    const paddingV = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const budgetPx = page.clientHeight - paddingV;
    const actualPx = inner.scrollHeight;

    if (actualPx > budgetPx) {
      const scale = Math.max(MIN_SCALE, budgetPx / actualPx);
      inner.style.transformOrigin = "top left";
      inner.style.transform = `scale(${scale})`;
      inner.style.width = `${100 / scale}%`;
    }
  });
}

export type Slice = { top: number; bottom: number };
/** A page is one slice of the laid-out document, or two: a table's repeated header, then the rows under it. */
export type Pagination = { height: number; pages: { parts: Slice[] }[] };

/**
 * Where the pages break, for a document laid out at its printed width, as
 * Chrome breaks it when printing. Each `.page` starts a new sheet (the
 * templates break after every one); a page, or a document with none, taller
 * than a sheet runs on, breaking under the last element that fits and never
 * inside one marked break-inside: avoid (a table row, a signature). A table
 * that runs on repeats its <thead> at the top of the next sheet.
 */
export function paginate(doc: Document, contentH: number): Pagination {
  const win = doc.defaultView!;
  const height = Math.ceil(Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight));
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: r.top + win.scrollY, bottom: r.bottom + win.scrollY, height: r.height };
  };
  const sheets = Array.from(doc.querySelectorAll(".page")).map(box);
  const segments = sheets.length ? sheets : [{ top: 0, bottom: height, height }];
  const elements = Array.from(doc.body.querySelectorAll("*"));
  const all = elements.map(box).filter((b) => b.height > 0);
  const avoid = elements.filter((el) => win.getComputedStyle(el).breakInside === "avoid").map(box);
  const heads = Array.from(doc.querySelectorAll("table")).flatMap((t) => {
    const head = t.tHead;
    return head && win.getComputedStyle(head).display === "table-header-group" ? [{ table: box(t), head: box(head) }] : [];
  });
  const pages: { parts: Slice[] }[] = [];
  for (const seg of segments) {
    let start = seg.top;
    let repeat: Slice | null = null;
    for (;;) {
      const budget = contentH - (repeat ? repeat.bottom - repeat.top : 0);
      const lead: Slice[] = repeat ? [repeat] : [];
      // A pixel's grace: a 297mm page measures 1122.52px against a 1122.52px sheet.
      if (seg.bottom - start <= budget + 1) {
        pages.push({ parts: [...lead, { top: start, bottom: seg.bottom }] });
        break;
      }
      const limit = start + budget;
      let cut = 0;
      for (const b of all) {
        if (b.bottom > limit || b.bottom <= cut || b.bottom <= start + budget / 2 || b.top < seg.top) continue;
        if (avoid.some((a) => a.top < b.bottom - 0.5 && b.bottom < a.bottom - 0.5 && a.height <= budget)) continue;
        cut = b.bottom;
      }
      if (!cut) cut = limit;
      pages.push({ parts: [...lead, { top: start, bottom: cut }] });
      const running = heads.find((h) => h.head.bottom <= cut + 0.5 && h.table.bottom > cut + 0.5 && h.table.top < cut);
      repeat = running ? { top: running.head.top, bottom: running.head.bottom } : null;
      start = cut;
    }
  }
  return { height, pages };
}

/** The zoom that shows a whole page, or the page's width, inside a stage of this size (22px of canvas padding a side). */
export function fitScale(mode: "page" | "width", stage: { width: number; height: number }, page: { width: number; height: number }): number {
  const byWidth = (stage.width - 44) / page.width;
  const scale = mode === "width" ? byWidth : Math.min(byWidth, (stage.height - 44) / page.height);
  return clampScale(scale);
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 6;
export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
