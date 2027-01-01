import "server-only";
import { NextResponse } from "next/server";
import { renderPdf } from "@/lib/pdf";
import { renderDocumentPageImage } from "@/lib/pdf-page-renderer";

/**
 * Serves a standalone printed document (Medical Bill, Statement of Account):
 * the HTML itself (its own @page rules, nothing from the app), with
 * `?print=1` opening the browser's print dialog, or `?pdf=1` for an A4 PDF.
 * Step 63: `?png=1&page=N` is page N (from 0) as an image, for Save image.
 */
export async function documentResponse(req: Request, html: string, filename: string): Promise<Response> {
  const url = new URL(req.url);
  if (url.searchParams.get("png") === "1") return documentImageResponse(html, filename, url);
  if (url.searchParams.get("pdf") === "1") {
    const pdf = await renderPdf(html);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  }
  const body = url.searchParams.get("print") === "1" ? html.replace("</body>", "<script>window.addEventListener('load',()=>window.print())</script></body>") : html;
  return new NextResponse(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/** Step 63: one page of a document as a PNG (Save image in the viewer); the page count rides along in X-Page-Count. */
export async function documentImageResponse(html: string, filename: string, url: URL): Promise<Response> {
  const pageIndex = Math.max(0, parseInt(url.searchParams.get("page") ?? "0", 10) || 0);
  const { buffer, pageCount } = await renderDocumentPageImage(html, pageIndex);
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "image/png",
      "Content-Disposition": `inline; filename="${filename}_Page${pageIndex + 1}.png"`,
      "X-Page-Count": String(pageCount),
      "Cache-Control": "no-store",
    },
  });
}
