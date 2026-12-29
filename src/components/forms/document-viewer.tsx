"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import {
  TransformWrapper,
  TransformComponent,
  useControls,
} from "react-zoom-pan-pinch";
import {
  Download,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Image as ImageIcon,
  Clock,
  ShieldCheck,
  AlertCircle,
  FileText,
  Printer,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/date";
import { toast } from "sonner";
import { DocumentUnavailable } from "@/components/forms/document-unavailable";
import { describeDocumentFailure, type DocumentFailure } from "@/components/forms/document-failure";

type DocumentViewerProps = {
  token?: string;
  recordId?: string;
  formType?: string;
  filename?: string;
  expiresAt?: string;
  formDate?: string;
  initialPageCount?: number;
  isPublic?: boolean;
};

function ZoomControls({ scale }: { scale: number }) {
  const { zoomIn, zoomOut, resetTransform } = useControls();

  return (
    <div className="flex items-center gap-1 rounded-full border border-slate-700/80 bg-slate-900/90 p-1 text-white shadow-xl backdrop-blur">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-8 w-8 text-slate-300 hover:bg-slate-800 hover:text-white"
        onClick={() => zoomOut()}
        title="Zoom Out (−)"
      >
        <ZoomOut className="h-4 w-4" />
      </Button>
      <span className="min-w-[42px] text-center font-mono text-xs font-semibold text-slate-200">
        {Math.round(scale * 100)}%
      </span>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-8 w-8 text-slate-300 hover:bg-slate-800 hover:text-white"
        onClick={() => zoomIn()}
        title="Zoom In (+)"
      >
        <ZoomIn className="h-4 w-4" />
      </Button>
      <div className="h-4 w-px bg-slate-700 mx-0.5" />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-8 px-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
        onClick={() => resetTransform()}
        title="Fit Page"
      >
        <Maximize2 className="mr-1 h-3.5 w-3.5" /> Fit
      </Button>
    </div>
  );
}

/**
 * One page: the rendered image, with the document's own HTML drawn in a
 * sandboxed frame while it loads or if it fails. Step 55: the frame is only
 * ever given HTML already fetched and allowed, never a URL, so it can't show
 * a browser error page for a refusal.
 */
function PageImageItem({
  imageUrlHigh,
  htmlContent,
  pageIndex,
  altText,
}: {
  imageUrlHigh: string;
  htmlContent: string;
  pageIndex: number;
  altText: string;
}) {
  const [highLoaded, setHighLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  const frame = (title: string, extra = "") => (
    <iframe srcDoc={htmlContent} title={title} className={`w-full h-full border-0 bg-white ${extra}`} sandbox="allow-same-origin allow-scripts" />
  );

  if (imgError) {
    return (
      <div className="relative w-full max-w-[794px] min-h-[1050px] aspect-[210/297] rounded-sm bg-white shadow-2xl overflow-hidden border border-slate-700">
        {frame(`${altText} - Page ${pageIndex + 1}`, "min-h-[1050px]")}
      </div>
    );
  }

  return (
    <div className="relative w-full max-w-[794px] min-h-[1050px] aspect-[210/297] rounded-sm bg-white shadow-2xl overflow-hidden border border-slate-700">
      {/* High-res image */}
      <img
        src={imageUrlHigh}
        alt={`${altText} - Page ${pageIndex + 1}`}
        onLoad={() => setHighLoaded(true)}
        onError={() => setImgError(true)}
        className={`relative w-full h-full object-contain transition-opacity duration-300 ${
          highLoaded ? "opacity-100" : "opacity-0"
        }`}
      />
      {/* The document's HTML while the image loads */}
      {!highLoaded && <div className="absolute inset-0 z-10 w-full h-full bg-white">{frame(`${altText} - Preview`)}</div>}
    </div>
  );
}

export function DocumentViewer({
  token,
  recordId,
  formType = "Form Document",
  filename = "Document.pdf",
  expiresAt,
  formDate,
  initialPageCount = 1,
  isPublic = true,
}: DocumentViewerProps) {
  const [pageCount, setPageCount] = useState(initialPageCount);
  const [loading, setLoading] = useState(true);
  const [htmlContent, setHtmlContent] = useState<string>("");
  const [failure, setFailure] = useState<DocumentFailure | null>(null);

  const getFormTitle = (type?: string) => {
    if (type === "lab") return "Laboratory Request Form";
    if (type === "prescription") return "Prescription Form";
    if (type === "medical_report") return "Medical Report";
    return "Hospital Document";
  };

  const pdfUrl = isPublic && token ? `/api/share/${token}/pdf` : `/api/forms/${recordId}/pdf`;
  const htmlUrl = `${pdfUrl}?html=1`;

  const getImageApi = (pIdx: number, res: "low" | "high") =>
    isPublic && token
      ? `/api/share/${token}/image?page=${pIdx}&res=${res}`
      : `/api/forms/${recordId}/image?page=${pIdx}&res=${res}`;

  useEffect(() => {
    let cancelled = false;
    // Step 55 B: ask first. Nothing is drawn until the server has said yes;
    // a refusal, an outage or an error is shown in words in place of the page.
    (async () => {
      let res: Response | null = null;
      try {
        res = await fetch(htmlUrl);
      } catch {
        res = null;
      }
      if (cancelled) return;
      if (!res?.ok) {
        const why = await describeDocumentFailure(res);
        if (!cancelled) {
          setFailure(why);
          setLoading(false);
        }
        return;
      }
      setHtmlContent(await res.text());
      // The real page count, from the rendered first page.
      try {
        const count = await fetch(getImageApi(0, "low"));
        const n = parseInt(count.headers.get("X-Page-Count") ?? "", 10);
        if (!cancelled && n > 0) setPageCount(n);
      } catch {
        // One page until told otherwise.
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // getImageApi only reads token, recordId and isPublic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, recordId, isPublic, htmlUrl]);

  const handleSaveImage = async (pIdx: number) => {
    toast.info("Preparing image download...");
    const imgUrl = isPublic && token
      ? `/api/share/${token}/image?page=${pIdx}&res=high`
      : `/api/forms/${recordId}/image?page=${pIdx}&res=high`;

    try {
      const res = await fetch(imgUrl);
      if (res.ok) {
        const blob = await res.blob();
        if (blob.type.includes("image") || blob.size > 1000) {
          const blobUrl = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = blobUrl;
          link.download = filename.replace(/\.pdf$/, `_Page${pIdx + 1}.png`);
          link.click();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
          toast.success("Image downloaded!");
          return;
        }
      }
    } catch {
      // Fallback to client-side SVG/Canvas rendering
    }

    // Client-side SVG foreignObject to PNG rasterizer fallback
    try {
      let rawHtml = htmlContent;
      if (!rawHtml) {
        const htmlRes = await fetch(htmlUrl);
        if (htmlRes.ok) rawHtml = await htmlRes.text();
      }

      if (rawHtml) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123">
          <foreignObject width="100%" height="100%">
            <div xmlns="http://www.w3.org/1999/xhtml" style="width:794px;height:1123px;background:#ffffff;">
              ${rawHtml}
            </div>
          </foreignObject>
        </svg>`;

        const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const img = new window.Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          const canvas = document.createElement("canvas");
          canvas.width = 794;
          canvas.height = 1123;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, 794, 1123);
            ctx.drawImage(img, 0, 0);
            URL.revokeObjectURL(url);
            const pngUrl = canvas.toDataURL("image/png");
            const link = document.createElement("a");
            link.href = pngUrl;
            link.download = filename.replace(/\.pdf$/, `_Page${pIdx + 1}.png`);
            link.click();
            toast.success("Image downloaded!");
          }
        };
        img.src = url;
        return;
      }
    } catch (err) {
      console.error("Client side image capture error:", err);
    }
    toast.error("Could not generate image file");
  };

  const handlePrint = () => {
    window.open(`${pdfUrl}?download=0`, "_blank");
  };

  return (
    <div className="flex h-full min-h-screen w-full flex-col bg-slate-900 text-slate-100">
      {/* SLIM STICKY HEADER */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-800 bg-slate-950/90 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3 min-w-0">
          <Image
            src="/brand/logo-mark-dark.svg"
            alt="Garden City Specialist Hospital"
            width={32}
            height={32}
            className="h-8 w-8 rounded bg-white/10 p-1 shrink-0"
          />
          <div className="min-w-0">
            <h1 className="text-sm font-bold truncate text-white">
              Garden City Specialist Hospital
            </h1>
            <p className="text-xs text-slate-400 flex items-center gap-1.5 truncate">
              <span className="font-semibold text-emerald-400">{getFormTitle(formType)}</span>
              {formDate ? <span>· {formatDate(formDate)}</span> : null}
            </p>
          </div>
        </div>

        {/* ACTION BUTTONS: only for a document that can be shown */}
        <div className={failure ? "hidden" : "flex items-center gap-2 shrink-0"}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="hidden sm:inline-flex gap-1.5 border-slate-700 bg-slate-900 text-xs text-slate-200 hover:bg-slate-800 hover:text-white"
            onClick={handlePrint}
          >
            <Printer className="h-3.5 w-3.5 text-slate-400" /> Print
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="hidden md:inline-flex gap-1.5 border-slate-700 bg-slate-900 text-xs text-slate-200 hover:bg-slate-800 hover:text-white"
            onClick={() => handleSaveImage(0)}
          >
            <ImageIcon className="h-3.5 w-3.5 text-blue-400" /> Save Image
          </Button>
          <Button asChild size="sm" className="gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">
            <a href={`${pdfUrl}?download=1`} download={filename}>
              <Download className="h-3.5 w-3.5" /> Download PDF
            </a>
          </Button>
        </div>
      </header>

      {/* EXPIRY INFO BAR */}
      {expiresAt ? (
        <div className="bg-slate-800/80 text-slate-300 px-4 py-1.5 text-center text-xs flex items-center justify-center gap-1.5 border-b border-slate-700">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          <span>Verified Secure Link — Expires on <strong>{formatDate(expiresAt)}</strong></span>
        </div>
      ) : null}

      {/* DOCUMENT VIEWER MAIN CANVAS WITH ZOOM PAN PINCH & SCROLL */}
      <main className="relative flex-1 bg-slate-950 overflow-auto flex flex-col items-center">
        <TransformWrapper
          initialScale={1}
          minScale={0.5}
          maxScale={5}
          centerOnInit={true}
          wheel={{ disabled: false, step: 0.08 }}
          panning={{ disabled: false }}
          doubleClick={{ mode: "reset" }}
        >
          {({ state }) => (
            <>
              {/* Floating Zoom Controls Bar */}
              <div className="sticky bottom-4 z-30 my-2 flex justify-center pointer-events-auto">
                <ZoomControls scale={state.scale} />
              </div>

              {/* Floating Multi-page Indicator */}
              {pageCount > 1 ? (
                <div className="absolute top-4 right-4 z-20 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-1 text-xs font-semibold text-slate-300 backdrop-blur shadow-lg">
                  {pageCount} Pages
                </div>
              ) : null}

              <TransformComponent
                wrapperClass="!w-full !min-h-full overflow-visible"
                contentClass="!w-full min-h-full flex flex-col items-center justify-start p-4 md:p-8"
              >
                <div className="w-full max-w-[850px] flex flex-col items-center gap-6 my-auto">
                  {failure ? (
                    <div className="flex w-full justify-center pt-16">
                      <DocumentUnavailable kind={failure.kind} message={failure.message} />
                    </div>
                  ) : loading ? (
                    <div className="w-full aspect-[210/297] rounded-sm bg-slate-900 animate-pulse border border-slate-800 flex items-center justify-center text-slate-600">
                      <FileText className="h-12 w-12 opacity-50" />
                    </div>
                  ) : (
                    Array.from({ length: pageCount }).map((_, pIdx) => (
                      <PageImageItem
                        key={pIdx}
                        imageUrlHigh={getImageApi(pIdx, "high")}
                        htmlContent={htmlContent}
                        pageIndex={pIdx}
                        altText={getFormTitle(formType)}
                      />
                    ))
                  )}
                </div>
              </TransformComponent>
            </>
          )}
        </TransformWrapper>
      </main>

      {/* FOOTER */}
      <footer className="border-t border-slate-800 py-2.5 text-center text-[11px] text-slate-500 bg-slate-950">
        Garden City Specialist Hospital · No. 2 Sultan Road, U/Rimi G.R.A., Kaduna
      </footer>
    </div>
  );
}

export function ExpiredLinkCard() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 px-4 py-12 text-slate-100">
      <div className="w-full max-w-md text-center space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-8 shadow-2xl">
        <div className="mx-auto w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center text-red-500">
          <AlertCircle className="h-8 w-8" />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-white">
          Link Expired or Unavailable
        </h1>
        <p className="text-sm text-slate-400 leading-relaxed">
          This shared document link has expired, been revoked, or is no longer valid.
        </p>
        <div className="pt-4 border-t border-slate-800 text-xs text-slate-500">
          Garden City Specialist Hospital · Kaduna, Nigeria
        </div>
      </div>
    </div>
  );
}
