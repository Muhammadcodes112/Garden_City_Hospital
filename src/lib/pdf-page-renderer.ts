import fs from "fs";
import type { Browser, Page } from "puppeteer-core";
import { autofitPages, pageGeometry, paginate, viewerHtml, type Pagination } from "@/lib/document-pages";
import { getCachedImage, putCachedImage } from "@/lib/pdf-cache";

async function launchBrowser(): Promise<Browser> {
  const puppeteer = await import("puppeteer-core");

  if (process.env.CHROME_EXECUTABLE_PATH) {
    return puppeteer.launch({
      executablePath: process.env.CHROME_EXECUTABLE_PATH,
      headless: true,
    });
  }

  if (process.platform === "win32") {
    const winPaths = [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
    for (const p of winPaths) {
      if (fs.existsSync(p)) {
        return puppeteer.launch({
          executablePath: p,
          headless: true,
        });
      }
    }
  }

  const chromium = (await import("@sparticuz/chromium")).default;
  const execPath = await chromium.executablePath();
  return await puppeteer.launch({
    args: chromium.args,
    defaultViewport: chromium.defaultViewport,
    executablePath: execPath,
    headless: chromium.headless,
  });
}

export async function renderFormPageImage(opts: {
  html: string;
  recordId: string;
  updatedAt: string | Date;
  pageIndex: number;
  resolution: "low" | "high";
}): Promise<{ buffer: Buffer; pageCount: number }> {
  const { html, recordId, updatedAt, pageIndex, resolution } = opts;

  const cached = await getCachedImage(recordId, updatedAt, pageIndex, resolution);
  if (cached) return cached;

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const scaleFactor = resolution === "high" ? 3 : 1;

    await page.setViewport({
      width: 794,
      height: 1123,
      deviceScaleFactor: scaleFactor,
    });
    await page.emulateMediaType("print");
    await page.setContent(html, { waitUntil: "networkidle0" });

    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        Array.from(document.images).map((img) => img.decode().catch(() => undefined)),
      );
    });

    const pageElements = await page.$$(".page");
    const pageCount = Math.max(1, pageElements.length);

    let screenshotBuffer: Buffer;

    const targetEl = pageElements[pageIndex] || pageElements[0];
    if (targetEl) {
      const pngUint8 = await targetEl.screenshot({ type: "png" });
      screenshotBuffer = Buffer.from(pngUint8);
    } else {
      const pngUint8 = await page.screenshot({ type: "png", fullPage: false });
      screenshotBuffer = Buffer.from(pngUint8);
    }

    await putCachedImage(recordId, updatedAt, pageIndex, resolution, screenshotBuffer, pageCount);

    return { buffer: screenshotBuffer, pageCount };
  } finally {
    await browser.close();
  }
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * Step 63: one page of a receipt, bill or statement as a PNG (Save image),
 * drawn exactly as the viewer draws it: the sheet, its margins, the
 * repeating header and footer, and the slices of the document that print on
 * that page (src/lib/document-pages.ts). Not cached: these are made rarely.
 */
export async function renderDocumentPageImage(html: string, pageIndex: number): Promise<{ buffer: Buffer; pageCount: number }> {
  const geo = pageGeometry(html);
  const contentW = geo.pageW - geo.margin.left - geo.margin.right;
  const contentH = geo.pageH - geo.margin.top - geo.margin.bottom;
  const doc = viewerHtml(html);
  const settle = async (frame: { evaluate: Page["evaluate"] }) => {
    await frame.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => undefined)));
    });
    await frame.evaluate(autofitPages);
  };
  const browser = await launchBrowser();
  try {
    // Lay the document out at its printed width to find the page breaks.
    const page = await browser.newPage();
    await page.setViewport({ width: Math.round(contentW), height: Math.round(contentH) });
    await page.setContent(doc, { waitUntil: "networkidle0" });
    await settle(page);
    const layout = (await page.evaluate(new Function("h", `return (${paginate.toString()})(document, h)`) as (h: number) => Pagination, contentH));
    const { parts } = layout.pages[Math.min(pageIndex, layout.pages.length - 1)]!;

    // Then draw that page on its sheet.
    const band = (content: string, top: number, height: number) =>
      `<iframe srcdoc="${attr(`<html><body style="margin:0">${content}</body></html>`)}" style="position:absolute;left:0;top:${top}px;width:${geo.pageW}px;height:${height}px;border:0"></iframe>`;
    const sheet = `<!DOCTYPE html><html><body style="margin:0"><div style="position:relative;width:${geo.pageW}px;height:${geo.pageH}px;overflow:hidden;background:#fff">
      ${geo.header ? band(geo.header, 0, geo.margin.top) : ""}
      ${parts
        .map((part, j) => {
          const y = geo.margin.top + parts.slice(0, j).reduce((h, p) => h + p.bottom - p.top, 0);
          return `<div style="position:absolute;left:${geo.margin.left}px;top:${y}px;width:${contentW}px;height:${part.bottom - part.top}px;overflow:hidden">
        <iframe srcdoc="${attr(doc)}" style="position:absolute;left:0;top:${-part.top}px;width:${contentW}px;height:${layout.height}px;border:0"></iframe>
      </div>`;
        })
        .join("")}
      ${geo.footer ? band(geo.footer, geo.pageH - geo.margin.bottom, geo.margin.bottom) : ""}
    </div></body></html>`;
    await page.setViewport({ width: Math.ceil(geo.pageW), height: Math.ceil(geo.pageH), deviceScaleFactor: 3 });
    // Nothing here comes from the network (the frames are srcdoc), and their network-idle signal never comes.
    await page.setContent(sheet, { waitUntil: "load" });
    for (const frame of page.frames()) await settle(frame);
    const png = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: geo.pageW, height: geo.pageH } });
    return { buffer: Buffer.from(png), pageCount: layout.pages.length };
  } finally {
    await browser.close();
  }
}
