import { NextResponse } from "next/server";
import { getPublicShareData } from "@/lib/actions/share";
import { renderPdf } from "@/lib/pdf";
import { renderPdfCached } from "@/lib/pdf-cache";
import { publicRoute } from "@/lib/authz";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  publicRoute("a share link: the token is the credential, checked by getPublicShareData");
  const { token } = await ctx.params;
  const url = new URL(req.url);
  const download = url.searchParams.get("download") === "1";
  const wantsHtml = url.searchParams.get("html") === "1";

  const shareData = await getPublicShareData(token);
  const { valid, html, recordId, updatedAt } = shareData;
  if (!valid || !html || !recordId || !updatedAt) {
    return NextResponse.json({ error: "Link expired or invalid" }, { status: 404 });
  }

  if (wantsHtml) {
    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  try {
    const pdf = await renderPdfCached(recordId, updatedAt, () => renderPdf(html));

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${shareData.filename || "HospitalDocument.pdf"}"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error("Failed to render PDF for share link:", err);
    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${(shareData.filename || "HospitalDocument.pdf").replace(/\.pdf$/, ".html")}"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  }
}
