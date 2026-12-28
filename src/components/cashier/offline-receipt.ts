"use client";

import type { ReceiptPrint } from "@/lib/offline/store";

/**
 * Step 54 phase 3: a receipt issued with no internet is printed from the PC,
 * with the same template the server uses (src/lib/pdf-templates/receipt.ts).
 * The template carries its fonts and logo inline (≈700 KB), so it is loaded
 * only when a receipt is printed this way; the service worker already keeps
 * the file on the PC.
 */
export async function offlineReceiptHtml(r: ReceiptPrint, copy: number): Promise<string> {
  const [{ receiptPdfHtml }, { nairaAmountInWords }] = await Promise.all([import("@/lib/pdf-templates/receipt"), import("@/lib/amount-words")]);
  return receiptPdfHtml({
    receiptNo: r.receiptNo,
    issuedAt: new Date(r.issuedAt),
    payerName: r.payerName,
    totalKobo: r.totalKobo,
    amountInWords: nairaAmountInWords(r.totalKobo),
    scheme: r.scheme
      ? {
          ...r.scheme,
          valueKobo: r.lines.reduce((s, l) => s + l.lineTotalKobo, 0),
          coveredKobo: r.lines.reduce((s, l) => s + l.coveredKobo, 0),
        }
      : null,
    paymentMode: r.paymentMode,
    tellerOrTransferRef: r.tellerOrTransferRef,
    chequeNo: r.chequeNo,
    issuedByName: r.issuedByName,
    lines: r.lines.map((l) => ({ description: l.description, qty: l.qty })),
    status: "issued",
    voidReason: null,
    voidedAt: null,
    voidedByName: null,
    copy,
  });
}

/** Prints HTML through a hidden frame: no new window, nothing fetched. */
export function printHtml(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
