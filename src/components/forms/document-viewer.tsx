"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Download, Image as ImageIcon, Loader2, Minus, Plus, Printer, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DocumentUnavailable } from "@/components/forms/document-unavailable";
import { describeDocumentFailure, type DocumentFailure } from "@/components/forms/document-failure";
import { printReceipt } from "@/components/cashier/receipt-list";
import { reprintAccountReceipt } from "@/components/accounts/account-payments";
import { recordReceiptPrint } from "@/lib/actions/cashier";
import { recordAccountReceiptPrint } from "@/lib/actions/accounts";
import {
  autofitPages,
  clampScale,
  fitScale,
  pageGeometry,
  paginate,
  viewerHtml,
  type PageGeometry,
  type Pagination,
} from "@/lib/document-pages";

/**
 * Step 63: the one document viewer. Every printed document (lab request,
 * prescription, medical report, receipt, discharge bill, statement) opens
 * here: its own HTML drawn on its paper, page by page, as it prints. Print,
 * Save image and Download PDF give exactly what they gave before.
 */
export type DocumentSource =
  | { kind: "form"; recordId: string }
  | { kind: "share"; token: string }
  | { kind: "receipt"; receiptId: string; accountId?: string | null }
  | { kind: "bill"; billId: string }
  | { kind: "statement"; accountId: string; from?: string; to?: string };

type Endpoints = {
  html: string;
  print: () => void;
  /** Save image: page n (from 0) as a PNG. A receipt records the copy first, as Print does. */
  image: (page: number) => Promise<string | null>;
  pdf: () => Promise<string | null>;
};

function endpoints(src: DocumentSource): Endpoints {
  const open = (url: string) => window.open(url, "_blank", "noopener");
  switch (src.kind) {
    case "form":
    case "share": {
      const base = src.kind === "form" ? `/api/forms/${src.recordId}` : `/api/share/${src.token}`;
      return {
        html: `${base}/pdf?html=1`,
        print: () => open(`${base}/pdf?download=0`),
        image: async (page) => `${base}/image?page=${page}&res=high`,
        pdf: async () => `${base}/pdf?download=1`,
      };
    }
    case "receipt": {
      const { receiptId, accountId } = src;
      const base = accountId ? `/api/accounts/${accountId}/receipts/${receiptId}` : `/api/cashier/receipts/${receiptId}/pdf`;
      // A copy that leaves the desk is a print: recorded, and the 2nd and later marked as copies.
      const copy = async () => {
        const res = accountId ? await recordAccountReceiptPrint(accountId, receiptId) : await recordReceiptPrint(receiptId);
        if (!res.success) {
          toast.error(res.error);
          return null;
        }
        if (res.copy > 1) toast.info(`Copy ${res.copy} of this receipt`);
        return res.printId;
      };
      return {
        html: `${base}?html=1`,
        print: () => void (accountId ? reprintAccountReceipt(accountId, receiptId) : printReceipt(receiptId)),
        image: async (page) => {
          const id = await copy();
          return id ? `${base}?print=${id}&png=1&page=${page}` : null;
        },
        pdf: async () => {
          const id = await copy();
          return id ? `${base}?print=${id}` : null;
        },
      };
    }
    case "bill": {
      const base = `/api/discharge-bills/${src.billId}`;
      return { html: base, print: () => open(`${base}?print=1`), image: async (page) => `${base}?png=1&page=${page}`, pdf: async () => `${base}?pdf=1` };
    }
    case "statement": {
      const q = new URLSearchParams({ ...(src.from ? { from: src.from } : {}), ...(src.to ? { to: src.to } : {}) }).toString();
      const base = `/api/accounts/${src.accountId}/statement?${q}${q ? "&" : ""}`;
      return {
        html: base.replace(/[?&]$/, ""),
        print: () => open(`${base}print=1`),
        image: async (page) => `${base}png=1&page=${page}`,
        pdf: async () => `${base}pdf=1`,
      };
    }
  }
}

async function saveFile(url: string, name: string) {
  let res: Response | null = null;
  try {
    res = await fetch(url);
  } catch {
    res = null;
  }
  if (!res?.ok) {
    toast.error((await describeDocumentFailure(res)).message);
    return;
  }
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

type Tone = "green" | "amber" | "grey" | "blue";
const TONES: Record<Tone, string> = {
  green: "border-[#086639]/25 bg-[#086639]/10 text-[#086639]",
  amber: "border-[#8A5A00]/25 bg-[#8A5A00]/10 text-[#8A5A00]",
  grey: "border-[#E3E6E4] bg-[#F7F8F7] text-[#4A524E]",
  blue: "border-[#1A5FA8]/25 bg-[#1A5FA8]/10 text-[#1A5FA8]",
};

export type DocumentViewerProps = {
  source: DocumentSource;
  /** The document's name: "Prescription", "Receipt Nº 10432". */
  title: string;
  patientName?: string;
  hospitalNumber?: string;
  /** Already in words: "31 Dec 2026". */
  date?: string;
  status?: { label: string; tone: Tone };
  /** The saved files' name, without extension. */
  filename: string;
  /** Beside the status: the allergy line on a prescription. */
  extra?: ReactNode;
  /** Before Print: Edit, for a super admin. */
  actions?: ReactNode;
  /** A line under the title bar: a share link's expiry. */
  notice?: ReactNode;
  /** Known already: the document can't be shown (the page was refused). */
  unavailable?: DocumentFailure;
  /** In a dialog: closes it. Otherwise the back arrow goes back. */
  onClose?: () => void;
};

export function DocumentViewer(props: DocumentViewerProps) {
  const { source, title, patientName, hospitalNumber, date, status, filename, extra, actions, notice, unavailable, onClose } = props;
  const router = useRouter();
  const api = useMemo(() => endpoints(source), [source]);
  const [html, setHtml] = useState<string | null>(null);
  const [failure, setFailure] = useState<DocumentFailure | null>(unavailable ?? null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<"image" | "pdf" | null>(null);

  useEffect(() => {
    if (unavailable) return;
    let cancelled = false;
    // Step 55 B: ask first; a refusal, an outage or an error is said in words in place of the page.
    (async () => {
      let res: Response | null = null;
      try {
        res = await fetch(api.html);
      } catch {
        res = null;
      }
      if (cancelled) return;
      if (!res?.ok) {
        const why = await describeDocumentFailure(res);
        if (!cancelled) setFailure(why);
        return;
      }
      const text = await res.text();
      if (!cancelled) setHtml(text);
    })();
    return () => {
      cancelled = true;
    };
  }, [api, unavailable]);

  const run = async (what: "image" | "pdf") => {
    setBusy(what);
    try {
      const url = what === "image" ? await api.image(page) : await api.pdf();
      if (url) await saveFile(url, what === "image" ? `${filename}_Page${page + 1}.png` : `${filename}.pdf`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#2F3431]">
      <header className="flex h-[52px] shrink-0 items-center gap-3 border-b border-[#E3E6E4] bg-white px-3">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8 shrink-0 text-[#4A524E]"
          onClick={() => (onClose ? onClose() : window.history.length > 1 ? router.back() : window.close())}
          aria-label={onClose ? "Close" : "Back"}
        >
          {onClose ? <X className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
        </Button>
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="shrink-0 text-[15px] font-semibold text-[#141917]">{title}</h1>
          {patientName ? <span className="truncate text-[13px] text-[#4A524E]">{patientName}</span> : null}
          {hospitalNumber ? <span className="shrink-0 font-mono text-[12px] text-[#4A524E]">{hospitalNumber}</span> : null}
          {date ? <span className="shrink-0 text-[12px] text-[#767E7A]">{date}</span> : null}
        </div>
        {status ? <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold", TONES[status.tone])}>{status.label}</span> : null}
        {extra ? <div className="min-w-0 truncate text-[12px]">{extra}</div> : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {actions}
          {!failure ? (
            <>
              <Button type="button" variant="outline" size="sm" className="h-[34px] gap-1.5" onClick={api.print}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-[34px] gap-1.5" disabled={busy !== null} onClick={() => void run("image")}>
                {busy === "image" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />} Save image
              </Button>
              <Button type="button" size="sm" className="h-[34px] gap-1.5" disabled={busy !== null} onClick={() => void run("pdf")}>
                {busy === "pdf" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Download PDF
              </Button>
            </>
          ) : null}
        </div>
      </header>
      {notice ? <div className="shrink-0 border-b border-[#E3E6E4] bg-[#F7F8F7] px-4 py-1.5 text-center text-[12px] text-[#4A524E]">{notice}</div> : null}
      <div className="relative min-h-0 flex-1">
        {failure ? (
          <div className="flex h-full items-start justify-center px-4 pt-16">
            <DocumentUnavailable kind={failure.kind} message={failure.message} />
          </div>
        ) : html ? (
          <PageStage html={html} title={title} onPage={setPage} />
        ) : (
          <div className="flex h-full items-center justify-center gap-2 text-[13px] text-white/70">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the document…
          </div>
        )}
      </div>
    </div>
  );
}

/** Space between stacked pages, in document px (scaled with them). */
const GAP = 16;
const PAD = 22;
const STEP = 1.25;
/** The zoom bar's height and its gap above the stage's bottom edge, kept twice so the fitted page stays centred. */
const BAR_ROOM = 2 * (16 + 44 - PAD);
type Mode = "page" | "width" | "actual" | "manual";

const SANDBOX = "allow-same-origin allow-scripts";

/** Waits for the document's fonts and pictures, then makes the PDF's last fitting pass. */
async function settle(frame: HTMLIFrameElement | null) {
  const doc = frame?.contentDocument;
  if (!doc) return null;
  await doc.fonts.ready;
  await Promise.all(Array.from(doc.images).map((img) => img.decode().catch(() => undefined)));
  autofitPages(doc);
  return doc;
}

/**
 * The stage: a scrolling box with the canvas centred in it by margin:auto.
 * The canvas is sized to the SCALED pages, so it is centred while smaller
 * than the stage and scrolls when bigger; the pages inside are drawn at
 * paper size and scaled from their top left corner.
 */
function PageStage({ html, title, onPage }: { html: string; title: string; onPage: (page: number) => void }) {
  const geo: PageGeometry = useMemo(() => pageGeometry(html), [html]);
  const doc = useMemo(() => viewerHtml(html), [html]);
  const contentW = geo.pageW - geo.margin.left - geo.margin.right;
  const contentH = geo.pageH - geo.margin.top - geo.margin.bottom;
  const [layout, setLayout] = useState<Pagination | null>(null);
  const measureRef = useRef<HTMLIFrameElement>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [mode, setMode] = useState<Mode>("page");
  const scaleRef = useRef(scale);
  const modeRef = useRef(mode);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [current, setCurrent] = useState(0);
  const [hint, setHint] = useState(true);
  const [drag, setDrag] = useState<{ x: number; y: number; left: number; top: number } | null>(null);

  // The scale the canvas is drawn at, and the point to bring back under the pointer once it is.
  const rendered = useRef(scale);
  const pending = useRef<{ cx: number; cy: number; docX: number; docY: number } | null>(null);
  const applyAnchor = useCallback(() => {
    const el = stageRef.current;
    const canvas = canvasRef.current;
    const a = pending.current;
    if (!el || !canvas || !a) return;
    pending.current = null;
    // The sheet starts at canvas.offsetLeft + PAD (margin:auto moved it if it is narrower than the stage).
    const left = a.docX * rendered.current + canvas.offsetLeft + PAD - a.cx;
    const top = a.docY * rendered.current + canvas.offsetTop + PAD - a.cy;
    el.scrollTo(left, top);
  }, []);
  useLayoutEffect(() => {
    rendered.current = scale;
    applyAnchor();
  }, [scale, applyAnchor]);

  const count = layout?.pages.length ?? 1;
  const totalH = count * geo.pageH + (count - 1) * GAP;

  async function measure() {
    const d = await settle(measureRef.current);
    if (!d) return;
    await new Promise((r) => requestAnimationFrame(r));
    setLayout(paginate(d, contentH));
  }

  /**
   * Zooms to `next`, keeping the document point under (cx, cy) (stage
   * coordinates) under it: the point is read in document px before the
   * scale changes and put back after, so reading never jumps.
   */
  const zoomTo = useCallback((next: number, nextMode: Mode, anchor?: { cx: number; cy: number; docX?: number; docY?: number }) => {
    const el = stageRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    // Read against what is on screen now (several wheel steps can come before a render).
    const s = rendered.current;
    const cx = anchor?.cx ?? el.clientWidth / 2;
    const cy = anchor?.cy ?? el.clientHeight / 2;
    pending.current = {
      cx,
      cy,
      docX: anchor?.docX ?? (el.scrollLeft + cx - (canvas.offsetLeft + PAD)) / s,
      docY: anchor?.docY ?? (el.scrollTop + cy - (canvas.offsetTop + PAD)) / s,
    };
    const ns = clampScale(next);
    scaleRef.current = ns;
    modeRef.current = nextMode;
    setMode(nextMode);
    if (ns === rendered.current) applyAnchor();
    else setScale(ns);
  }, [applyAnchor]);

  /** Fit page or Fit width, keeping the page being read at the top. */
  const fit = useCallback(
    (m: "page" | "width") => {
      const el = stageRef.current;
      if (!el) return;
      // A whole page is fitted clear of the zoom bar floating over the bottom of the stage.
      const s = fitScale(m, { width: el.clientWidth, height: el.clientHeight - BAR_ROOM }, { width: geo.pageW, height: geo.pageH });
      const top = current * (geo.pageH + GAP);
      zoomTo(s, m, { cx: el.clientWidth / 2, cy: PAD, docX: geo.pageW / 2, docY: top });
    },
    [current, geo.pageW, geo.pageH, zoomTo],
  );

  const actual = useCallback(() => zoomTo(1, "actual"), [zoomTo]);
  const step = useCallback((dir: 1 | -1) => zoomTo(scaleRef.current * (dir > 0 ? STEP : 1 / STEP), "manual"), [zoomTo]);

  // Opens on Fit page once the pages are known; refits on resize only while on a fit.
  const fitRef = useRef(fit);
  useLayoutEffect(() => {
    fitRef.current = fit;
  }, [fit]);
  useLayoutEffect(() => {
    if (layout) fitRef.current("page");
  }, [layout]);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setStage({ width: el.clientWidth, height: el.clientHeight });
      if (modeRef.current === "page" || modeRef.current === "width") fitRef.current(modeRef.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ctrl + wheel zooms about the pointer (and never the browser); Shift + wheel goes sideways; the wheel alone scrolls.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        const unit = e.deltaMode === 1 ? 0.05 : 0.0015;
        zoomTo(scaleRef.current * Math.exp(-e.deltaY * unit), "manual", { cx: e.clientX - r.left, cy: e.clientY - r.top });
      } else if (e.shiftKey && Math.abs(e.deltaX) < 1) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  // + − zoom, 0 Fit page, 1 actual size; with Ctrl too, so the browser's own zoom never fires here.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
      const act = { "+": () => step(1), "=": () => step(1), "-": () => step(-1), _: () => step(-1), "0": () => fitRef.current("page"), "1": actual }[e.key];
      if (!act) return;
      e.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, actual]);

  useEffect(() => {
    const t = setTimeout(() => setHint(false), 4000);
    return () => clearTimeout(t);
  }, []);

  // Which page is in the middle of the stage.
  const onScroll = () => {
    const el = stageRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas || count < 2) return;
    const mid = (el.scrollTop + el.clientHeight / 2 - canvas.offsetTop - PAD) / scaleRef.current;
    const p = Math.max(0, Math.min(count - 1, Math.floor((mid + GAP / 2) / (geo.pageH + GAP))));
    if (p !== current) {
      setCurrent(p);
      onPage(p);
    }
  };

  // Drag to move, when the page is bigger than the stage.
  const canPan = scale * geo.pageW + 2 * PAD > stage.width + 1 || scale * totalH + 2 * PAD > stage.height + 1;
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = stageRef.current;
    if (!el || e.button !== 0 || !canPan) return;
    const r = el.getBoundingClientRect();
    if (e.clientX - r.left >= el.clientWidth || e.clientY - r.top >= el.clientHeight) return; // on a scrollbar
    el.setPointerCapture(e.pointerId);
    setDrag({ x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = stageRef.current;
    if (!el || !drag) return;
    el.scrollLeft = drag.left - (e.clientX - drag.x);
    el.scrollTop = drag.top - (e.clientY - drag.y);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    stageRef.current?.releasePointerCapture(e.pointerId);
    setDrag(null);
  };

  const band = (content: string, top: number, height: number, key: string) => (
    <iframe
      key={key}
      title={`${title} ${key}`}
      tabIndex={-1}
      sandbox=""
      srcDoc={`<html><body style="margin:0">${content}</body></html>`}
      className="pointer-events-none absolute left-0 border-0"
      style={{ top, width: geo.pageW, height }}
    />
  );

  return (
    <div className="absolute inset-0">
      <div
        ref={stageRef}
        role="region"
        aria-label={`${title}: Ctrl + scroll to zoom, drag to move`}
        className={cn("flex h-full w-full select-none overflow-auto [overflow-anchor:none]", canPan && (drag ? "cursor-grabbing" : "cursor-grab"))}
        onScroll={onScroll}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{ position: "relative" }}
      >
        <div
          ref={canvasRef}
          data-canvas
          className="m-auto shrink-0"
          style={{ boxSizing: "border-box", padding: PAD, width: geo.pageW * scale + 2 * PAD, height: totalH * scale + 2 * PAD }}
        >
          <div style={{ width: geo.pageW, height: totalH, transform: `scale(${scale})`, transformOrigin: "top left" }}>
            {layout
              ? layout.pages.map((pg, i) => (
                  <div
                    key={i}
                    data-sheet={i}
                    className="relative overflow-hidden bg-white shadow-[0_2px_12px_rgba(0,0,0,0.35)]"
                    style={{ width: geo.pageW, height: geo.pageH, marginBottom: i < count - 1 ? GAP : 0 }}
                  >
                    {geo.header ? band(geo.header, 0, geo.margin.top, `header ${i + 1}`) : null}
                    {/* The page's slices of the document, one under the other: a repeated table header, then its rows. */}
                    {pg.parts.map((part, j) => (
                      <div
                        key={j}
                        className="absolute overflow-hidden"
                        style={{ left: geo.margin.left, top: geo.margin.top + pg.parts.slice(0, j).reduce((h, p) => h + p.bottom - p.top, 0), width: contentW, height: part.bottom - part.top }}
                      >
                        <iframe
                          title={`${title}, page ${i + 1}`}
                          tabIndex={-1}
                          sandbox={SANDBOX}
                          srcDoc={doc}
                          onLoad={(e) => void settle(e.currentTarget)}
                          className="pointer-events-none absolute left-0 border-0 bg-white"
                          style={{ top: -part.top, width: contentW, height: layout.height }}
                        />
                      </div>
                    ))}
                    {geo.footer ? band(geo.footer, geo.pageH - geo.margin.bottom, geo.margin.bottom, `footer ${i + 1}`) : null}
                  </div>
                ))
              : <div className="bg-white" style={{ width: geo.pageW, height: geo.pageH }} />}
          </div>
        </div>
      </div>
      {!layout ? (
        // Laid out once, off screen, at the printed width, to find where the pages break.
        <iframe
          ref={measureRef}
          title={`${title} (measuring)`}
          aria-hidden
          tabIndex={-1}
          sandbox={SANDBOX}
          srcDoc={doc}
          onLoad={() => void measure()}
          className="pointer-events-none invisible absolute left-[-100000px] top-0 border-0"
          style={{ width: contentW, height: contentH }}
        />
      ) : null}

      <div
        className={cn(
          "pointer-events-none absolute bottom-[68px] left-1/2 -translate-x-1/2 rounded-[10px] bg-[#141917]/90 px-3 py-1.5 text-[12px] text-white transition-opacity duration-700",
          hint ? "opacity-100" : "opacity-0",
        )}
      >
        Ctrl + scroll to zoom · drag to move
      </div>
      <div
        role="toolbar"
        aria-label="Zoom"
        className="absolute bottom-4 left-1/2 flex h-11 -translate-x-1/2 items-center gap-0.5 rounded-[10px] bg-[#141917] px-1.5 text-white shadow-[0_6px_24px_rgba(0,0,0,0.35)]"
      >
        <ZoomButton label="Zoom out (−)" onClick={() => step(-1)}>
          <Minus className="h-4 w-4" />
        </ZoomButton>
        <span aria-live="polite" className="w-[52px] text-center font-mono text-[12px] tabular-nums">
          {Math.round(scale * 100)}%
        </span>
        <ZoomButton label="Zoom in (+)" onClick={() => step(1)}>
          <Plus className="h-4 w-4" />
        </ZoomButton>
        <span className="mx-1 h-5 w-px bg-white/20" />
        <ZoomButton active={mode === "width"} onClick={() => fit("width")}>Fit width</ZoomButton>
        <ZoomButton active={mode === "page"} label="Fit page (0)" onClick={() => fit("page")}>Fit page</ZoomButton>
        <ZoomButton active={mode === "actual"} label="Actual size (1)" onClick={actual}>100%</ZoomButton>
        {count > 1 ? (
          <>
            <span className="mx-1 h-5 w-px bg-white/20" />
            <span className="px-2 text-[12px] text-white/75">
              Page {current + 1} of {count}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

function ZoomButton({ children, onClick, active = false, label }: { children: ReactNode; onClick: () => void; active?: boolean; label?: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-8 min-w-8 items-center justify-center rounded-md px-2.5 text-[13px] text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/60",
        active && "bg-white/15 font-semibold text-white",
      )}
    >
      {children}
    </button>
  );
}

export function ExpiredLinkCard() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F7F8F7] px-4 py-12">
      <div className="w-full max-w-md space-y-3 rounded-[10px] border border-[#E3E6E4] bg-white p-8 text-center">
        <AlertCircle className="mx-auto h-8 w-8 text-[#8A5A00]" />
        <h1 className="text-[17px] font-semibold text-[#141917]">Link expired or unavailable</h1>
        <p className="text-[13px] leading-relaxed text-[#4A524E]">This shared document link has expired, been revoked, or is no longer valid.</p>
        <p className="border-t border-[#EEF0EF] pt-3 text-[12px] text-[#767E7A]">Garden City Specialist Hospital · Kaduna, Nigeria</p>
      </div>
    </div>
  );
}
