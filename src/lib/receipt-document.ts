import "server-only";
import { NextResponse } from "next/server";
import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { accountEntries, accounts, cashierShifts, patients, receiptLines, receiptPrints, receipts, user } from "@/db/schema";
import { chargesSettledBy, getBillingSettings, getLedger, type Client } from "@/lib/accounts";
import { renderPdf } from "@/lib/pdf";
import { receiptPdfFilename, receiptPdfHtml, type ReceiptPdfData } from "@/lib/pdf-templates/receipt";
import { SCHEME_LABELS } from "@/lib/patient-scheme";

/**
 * Builds a receipt's printable HTML, shared by the cashier's receipt route and
 * the account page's (Step 31). Side-effect free: the copy number comes from
 * the recorded print passed as `printId` (2nd and later copies are marked).
 * A receipt that paid money onto an account prints as PAYMENT ON ACCOUNT.
 */
export async function loadReceiptDocument(
  db: Client,
  receiptId: string,
  printId: string | null,
): Promise<{ html: string; filename: string; issuedBy: string; accountId: string | null } | null> {
  const issuer = alias(user, "issuer");
  const voider = alias(user, "voider");
  const [r] = await db
    .select({
      receiptNo: receipts.receiptNo,
      issuedAt: receipts.issuedAt,
      payerName: receipts.payerName,
      totalKobo: receipts.totalKobo,
      amountInWords: receipts.amountInWords,
      paymentMode: receipts.paymentMode,
      tellerOrTransferRef: receipts.tellerOrTransferRef,
      chequeNo: receipts.chequeNo,
      issuedBy: receipts.issuedBy,
      issuedByName: sql<string>`coalesce(${cashierShifts.cashierName}, ${issuer.name})`,
      status: receipts.status,
      voidReason: receipts.voidReason,
      voidedAt: receipts.voidedAt,
      voidedByName: voider.name,
      scheme: receipts.scheme,
      schemeNumber: receipts.schemeNumber,
      companyName: receipts.companyName,
    })
    .from(receipts)
    .innerJoin(issuer, eq(receipts.issuedBy, issuer.id))
    .innerJoin(cashierShifts, eq(receipts.shiftId, cashierShifts.id))
    .leftJoin(voider, eq(receipts.voidedBy, voider.id))
    .where(eq(receipts.id, receiptId));
  if (!r) return null;

  const lines = await db
    .select({ description: receiptLines.description, qty: receiptLines.qty, lineTotalKobo: receiptLines.lineTotalKobo, coveredKobo: receiptLines.coveredKobo })
    .from(receiptLines)
    .where(eq(receiptLines.receiptId, receiptId))
    .orderBy(asc(receiptLines.id));

  // Which copy this is: the recorded print's place among the receipt's prints.
  const [thisPrint] = printId && /^[0-9a-f-]{36}$/i.test(printId)
    ? await db
        .select({ printedAt: receiptPrints.printedAt })
        .from(receiptPrints)
        .where(and(eq(receiptPrints.id, printId), eq(receiptPrints.receiptId, receiptId)))
    : [];
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(receiptPrints)
    .where(and(eq(receiptPrints.receiptId, receiptId), thisPrint ? lte(receiptPrints.printedAt, thisPrint.printedAt) : undefined));
  // Viewed without a recorded print: label by how many copies already exist.
  const copy = Math.max(1, n);
  const [lastPrint] = thisPrint
    ? [thisPrint]
    : await db.select({ printedAt: receiptPrints.printedAt }).from(receiptPrints).where(eq(receiptPrints.receiptId, receiptId)).orderBy(desc(receiptPrints.printedAt)).limit(1);

  const [entry] = await db
    .select({
      id: accountEntries.id,
      accountId: accountEntries.accountId,
      kind: accountEntries.kind,
      amountKobo: accountEntries.amountKobo,
      balanceBeforeKobo: accountEntries.balanceBeforeKobo,
      accountName: accounts.displayName,
      hospitalNo: accounts.hospitalNo,
      memberName: sql<string | null>`nullif(trim(coalesce(${patients.firstNames}, '') || ' ' || coalesce(${patients.surname}, '')), '')`,
    })
    .from(accountEntries)
    .innerJoin(accounts, eq(accountEntries.accountId, accounts.id))
    .leftJoin(patients, eq(accountEntries.patientId, patients.id))
    .where(eq(accountEntries.receiptId, receiptId));

  let onAccount: ReceiptPdfData["onAccount"] = null;
  if (entry) {
    const paidKobo = -entry.amountKobo;
    const itemise = (await getBillingSettings(db)).itemisePaymentReceipt;
    const ledger = entry.balanceBeforeKobo === null || itemise ? await getLedger(db, entry.accountId) : [];
    // Entries from before Step 31 have no stored balance: work it out from the ledger.
    let previousKobo = entry.balanceBeforeKobo;
    if (previousKobo === null) {
      const row = ledger.find((x) => x.id === entry.id);
      previousKobo = row ? row.runningKobo - (row.voidedAt ? 0 : row.amountKobo) : 0;
    }
    onAccount = {
      kind: entry.kind === "deposit" ? "deposit" : "payment",
      accountName: entry.accountName,
      hospitalNo: entry.hospitalNo,
      memberName: entry.memberName,
      previousKobo,
      paidKobo,
      carriedKobo: previousKobo - paidKobo,
      settled: itemise ? chargesSettledBy(ledger, entry.id) : null,
    };
  }

  const html = receiptPdfHtml({
    receiptNo: r.receiptNo,
    issuedAt: r.issuedAt,
    payerName: r.payerName,
    totalKobo: r.totalKobo,
    amountInWords: r.amountInWords,
    scheme:
      r.scheme && r.scheme !== "self_paying"
        ? {
            label: r.scheme === "company" && r.companyName ? r.companyName : SCHEME_LABELS[r.scheme],
            schemeNumber: r.schemeNumber,
            numberLabel: r.scheme === "company" ? "HMO no." : "enrollee",
            valueKobo: lines.reduce((s, l) => s + l.lineTotalKobo, 0),
            coveredKobo: lines.reduce((s, l) => s + l.coveredKobo, 0),
          }
        : null,
    paymentMode: r.paymentMode,
    tellerOrTransferRef: r.tellerOrTransferRef,
    chequeNo: r.chequeNo,
    issuedByName: r.issuedByName,
    lines,
    status: r.status,
    voidReason: r.voidReason,
    voidedAt: r.voidedAt,
    voidedByName: r.voidedByName,
    copy,
    printedAt: lastPrint?.printedAt ?? null,
    onAccount,
  });
  return { html, filename: receiptPdfFilename(r.receiptNo), issuedBy: r.issuedBy, accountId: entry?.accountId ?? null };
}

/** The receipt as HTML (?html=1, or when the PDF can't be rendered) or as an inline PDF. */
export async function receiptResponse(doc: { html: string; filename: string }, wantsHtml: boolean): Promise<NextResponse> {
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
