import "server-only";
import { NextResponse } from "next/server";
import { renderPdf } from "@/lib/pdf";
import { documentImageResponse } from "@/lib/pdf-templates/document-response";

// Step 63: apart from loadReceiptDocument (receipt-document.ts), so the receipt's
// viewer page, which only reads the receipt, doesn't bring in the PDF renderer.

/** The receipt as HTML (?html=1, or when the PDF can't be rendered) or as an inline PDF. */
export async function receiptResponse(doc: { html: string; filename: string }, wantsHtml: boolean, url?: URL): Promise<Response> {
  // Step 63: Save image in the viewer (?png=1&page=N); the viewer records the copy first, as for Print.
  if (url?.searchParams.get("png") === "1") return documentImageResponse(doc.html, doc.filename.replace(/\.pdf$/, ""), url);
  if (wantsHtml) {
    return new NextResponse(doc.html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  try {
    const pdf = await renderPdf(doc.html);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${doc.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Failed to render receipt PDF:", err);
    return new NextResponse(doc.html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
