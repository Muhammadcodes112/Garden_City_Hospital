import "server-only";
import { NextResponse } from "next/server";
import { renderPdf } from "@/lib/pdf";

/**
 * Serves a standalone printed document (Medical Bill, Statement of Account):
 * the HTML itself (its own @page rules, nothing from the app), with
 * `?print=1` opening the browser's print dialog, or `?pdf=1` for an A4 PDF.
 */
export async function documentResponse(req: Request, html: string, filename: string): Promise<Response> {
  const url = new URL(req.url);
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
