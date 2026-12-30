import "server-only";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getCashierDb } from "@/db/cashier";
import {
  accountEntries,
  accounts,
  admissions,
  cashierShifts,
  patients,
  receiptLines,
  receiptPrints,
  receipts,
  serviceCategories,
  services,
  shiftReports,
  user,
} from "@/db/schema";
import { logEvent } from "@/lib/activity";
import { nairaAmountInWords } from "@/lib/amount-words";
import { MAX_PRICE_KOBO, formatKobo, parseNairaToKobo } from "@/lib/money";
import { CASHIER_VOID_WINDOW_HOURS, SHIFT_VOID_ALERT_THRESHOLD, describeVariance, isWithinCashierVoidWindow } from "@/lib/cashier-policy";
import {
  PAYMENT_MODES,
  accountPaymentSchema,
  formatReceiptNo,
  issueReceiptSchema,
  postToAccountSchema,
  type PaymentMode,
  type ReceiptLineInput,
} from "@/lib/validators/cashier";
import { categoryForServiceCategory, type EntryCategory } from "@/lib/account-labels";
import { postEntries, voidEntriesForReceipt } from "@/lib/accounts";
import { dispenseStock, voidStockForReceipt } from "@/lib/stock";
import { SCHEME_LABELS, type PatientScheme } from "@/lib/patient-scheme";
import { ARRANGEMENT_LABELS, chargesGoOnAccount, hasPatientPortion, schemeForArrangement, type PaymentArrangement } from "@/lib/payment-arrangement";
import { needsPrice, takesTypedAmount } from "@/lib/service-pricing";
import { checkNumber } from "@/lib/receipt-blocks";
import { payLabRequest, unpayLabRequests } from "@/lib/lab/requests";

/**
 * Receipt issue/void rules and shift-report building, shared by the cashier
 * API routes and server actions. Everything runs on the restricted
 * cashier_app connection (src/db/cashier.ts). Functions return an HTTP-style
 * status so the routes can answer 403/404/409 exactly.
 */

type CashierRole = "cashier" | "super_admin";
type Actor = { id: string; name: string; role: CashierRole };
export type ServiceResult<T> = { status: 200; body: T } | { status: 400 | 403 | 404 | 409; body: { error: string } };

const fail = (status: 400 | 403 | 404 | 409, error: string) => ({ status, body: { error } }) as const;

type Db = ReturnType<typeof getCashierDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

function actorFields(a: Actor) {
  return { actorId: a.id, actorLabel: a.name, actorRoleAtTime: a.role };
}

export async function openShiftOf(cashierId: string, client: Db | Tx = getCashierDb()) {
  const [shift] = await client
    .select({ id: cashierShifts.id })
    .from(cashierShifts)
    .where(and(eq(cashierShifts.cashierId, cashierId), eq(cashierShifts.status, "open")));
  return shift ?? null;
}

/** The arrangement a patient pays under (Step 31): their own override, else their account's. */
export const effectiveArrangement = sql<PaymentArrangement>`coalesce(${patients.paymentArrangement}, ${accounts.paymentArrangement})`;

/** What the desk needs about a patient's account: how they pay, the scheme it implies, and their cover numbers. */
async function patientBilling(db: Db | Tx, patientId: string) {
  const [p] = await db
    .select({
      accountId: patients.accountId,
      hospitalNo: accounts.hospitalNo,
      arrangement: effectiveArrangement,
      allowBillingBalance: accounts.allowBillingBalance,
      accountStatus: accounts.status,
      schemeNumber: patients.schemeNumber,
      companyName: patients.companyName,
    })
    .from(patients)
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .where(eq(patients.id, patientId));
  return p ? { ...p, scheme: schemeForArrangement(p.arrangement) } : null;
}

/** The pharmacy drugs on a sale, in dispense units (Step 33): handing them over takes them out of stock. */
function drugLines(lines: ReceiptLineInput[]) {
  return lines.filter((l) => l.drugId).map((l) => ({ drugId: l.drugId!, quantity: l.qty }));
}

// ---------------------------------------------------------------------------
// Issue
// ---------------------------------------------------------------------------

type PricedLine = {
  serviceId: string | null;
  description: string;
  qty: number;
  unitPriceKobo: number;
  lineTotalKobo: number;
  coveredKobo: number;
  paidKobo: number;
  /** Step 34: the pharmacy drug sold, so drug revenue can meet drug cost. */
  drugId: string | null;
};

/**
 * Prices a sale's lines: catalogue prices come from the server, never the
 * browser, except typed amounts. Shared by receipts and "Post to account",
 * so a sale is worth the same whichever way it is settled.
 */
async function priceLines(
  db: Db | Tx,
  input: ReceiptLineInput[],
  onScheme: boolean,
): Promise<{ ok: true; lines: (PricedLine & { category: EntryCategory })[] } | { ok: false; error: string }> {
  const bad = (error: string) => ({ ok: false, error }) as const;
  // Prices come from the catalogue, never the browser, except services that
  // allow a typed amount ("Others") and free items.
  const serviceIds = [...new Set(input.map((l) => l.serviceId).filter((id): id is string => Boolean(id)))];
  const catalogue = serviceIds.length
    ? await db
        .select({
          id: services.id,
          name: services.name,
          priceKobo: services.priceKobo,
          allowCustomAmount: services.allowCustomAmount,
          active: services.active,
          category: serviceCategories.name,
        })
        .from(services)
        .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
        .where(inArray(services.id, serviceIds))
    : [];
  const byId = new Map(catalogue.map((s) => [s.id, s]));

  const lines: (PricedLine & { category: EntryCategory })[] = [];
  for (const l of input) {
    const svc = l.serviceId ? byId.get(l.serviceId) : undefined;
    if (l.serviceId && (!svc || !svc.active)) return bad("An item on this receipt is no longer on the price list");
    // Step 49: no service is charged without a price, typed or not.
    if (svc && needsPrice(svc, svc.category)) return bad(`${svc.name} has no price yet. A super admin must set it on the price list before it can be charged.`);
    let unitPriceKobo: number;
    let description: string;
    // Allow custom amount if the item has no catalogue entry, if the service allows custom amount,
    // or if the cashier provided a custom amount. A service with no price never gets here (Step 49).
    const isCustomOrUnpriced = !svc || takesTypedAmount(svc, svc.category) || Boolean(l.amount !== undefined);
    if (isCustomOrUnpriced) {
      const amount = l.amount !== undefined ? parseNairaToKobo(l.amount) : (svc && svc.priceKobo > 0 ? svc.priceKobo : null);
      if (amount === null || amount < 0) return bad(`Enter an amount for ${svc?.name ?? "the item"}`);
      unitPriceKobo = amount;
      const trimmedDesc = l.description?.trim();
      if (trimmedDesc) {
        if (svc && svc.name.toLowerCase() !== "others" && !trimmedDesc.toLowerCase().startsWith(svc.name.toLowerCase())) {
          description = `${svc.name}: ${trimmedDesc}`;
        } else {
          description = trimmedDesc;
        }
      } else {
        description = svc?.name || "Payment";
      }
      if (!description) return bad("Describe what the payment is for");
    } else {
      unitPriceKobo = svc.priceKobo;
      const trimmedDesc = l.description?.trim();
      description = trimmedDesc
        ? (trimmedDesc.toLowerCase().startsWith(svc.name.toLowerCase()) ? trimmedDesc : `${svc.name}: ${trimmedDesc}`)
        : svc.name;
    }
    const lineTotalKobo = unitPriceKobo * l.qty;
    // Self-paying: the patient pays the whole line. On a scheme the line keeps its full
    // value (the hospital claims it) and the patient pays only what the cashier typed.
    let paidKobo = lineTotalKobo;
    if (onScheme) {
      if (lineTotalKobo <= 0) return bad(`${description} has no value. Set the price dispensed so it can be claimed.`);
      const typed = l.paid?.trim() ? parseNairaToKobo(l.paid) : 0;
      if (typed === null) return bad(`Enter what the patient pays for ${description}`);
      if (typed > lineTotalKobo) {
        return bad(`The patient can't pay ${formatKobo(typed)} for ${description}: the line is only worth ${formatKobo(lineTotalKobo)}`);
      }
      paidKobo = typed;
    }
    lines.push({
      serviceId: svc?.id ?? null,
      description,
      qty: l.qty,
      unitPriceKobo,
      lineTotalKobo,
      coveredKobo: lineTotalKobo - paidKobo,
      paidKobo,
      drugId: svc ? null : l.drugId ?? null,
      category: svc ? categoryForServiceCategory(svc.category) : l.drugId ? "drugs" : "other",
    });
  }

  return { ok: true, lines };
}


/**
 * `client` defaults to the cashier connection; the shift test passes its own transaction.
 *
 * Step 54: the number comes from the PC's block (receiptNo + deviceId); the
 * routes require one. The number is also the request's idempotency key: the
 * same number from the same cashier again is the same receipt, answered
 * without writing anything. A receipt issued offline (`offline`) is accepted
 * exactly as printed: anything that changed meanwhile (prices, the shift
 * closed, the patient's scheme) is recorded in offline_flags for the super
 * admin, never refused. Called without a number (scripts only), the number
 * comes from receipt_no_seq as before.
 */
export async function issueReceiptAs(
  actor: Actor,
  input: unknown,
  client: Db | Tx = getCashierDb(),
): Promise<ServiceResult<{ receiptId: string; receiptNo: string; onAccountKobo: number; stockWarnings: string[]; replayed?: true; labRequestPaid?: boolean; labRequestNote?: string }>> {
  if (actor.role !== "cashier") return fail(403, "Only cashier accounts issue receipts");
  const parsed = issueReceiptSchema.safeParse(input);
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid receipt");
  const v = parsed.data;
  const db = client;
  const offline = v.offline ?? null;
  const flags: string[] = [];

  // Step 54: the PC's number. The same number again is a retry: the receipt it already made.
  let blockId: string | null = null;
  if (v.receiptNo !== undefined) {
    if (!v.deviceId) return fail(400, "A receipt number needs the PC it came from");
    const [existing] = await db
      .select({ id: receipts.id, issuedBy: receipts.issuedBy })
      .from(receipts)
      .where(eq(receipts.receiptNo, v.receiptNo));
    if (existing) {
      if (existing.issuedBy !== actor.id) return fail(409, `Receipt Nº ${formatReceiptNo(v.receiptNo)} was issued by someone else`);
      return { status: 200, body: { receiptId: existing.id, receiptNo: formatReceiptNo(v.receiptNo), onAccountKobo: 0, stockWarnings: [], replayed: true } };
    }
    const check = await checkNumber(db, actor.id, v.deviceId, v.receiptNo);
    if (!check.ok) return fail(409, check.error);
    if (check.blockClosed) {
      if (!offline) return fail(409, "This PC's receipt numbers were withdrawn by a super admin. Reload the desk to get new ones.");
      flags.push("Its block of numbers had been closed by a super admin before it arrived");
    }
    blockId = check.blockId;
  } else if (offline) return fail(400, "A receipt issued offline must carry its number");

  // Offline: the shift it was issued in, even if closed since; online: the open one.
  let shift = await openShiftOf(actor.id, db);
  if (offline) {
    const [then] = await db
      .select({ id: cashierShifts.id, status: cashierShifts.status })
      .from(cashierShifts)
      .where(and(eq(cashierShifts.id, offline.shiftId), eq(cashierShifts.cashierId, actor.id)));
    if (then) {
      shift = { id: then.id };
      if (then.status !== "open") flags.push("Its shift was closed before it arrived: that shift's report doesn't include it");
    } else if (shift) flags.push("The shift it was issued in wasn't found; filed under the shift open when it arrived");
  }
  if (!shift) return fail(409, "Start a shift before issuing receipts");
  const shiftId = shift.id;

  // The scheme the patient's payment arrangement implies (Step 31); a walk-in with no record is self-paying.
  let recorded: { scheme: PatientScheme; schemeNumber: string | null; companyName: string | null } = {
    scheme: "self_paying",
    schemeNumber: null,
    companyName: null,
  };
  let patientId = v.patientId;
  const billing = patientId ? await patientBilling(db, patientId) : null;
  if (patientId) {
    if (!billing) {
      if (!offline) return fail(404, "That patient no longer exists");
      flags.push("The patient's record was deleted before it arrived: filed under the payer's name only");
      patientId = null;
    } else recorded = billing;
  }
  const recordedScheme = recorded.scheme;
  // A different scheme for this sale is a deliberate override: it needs a reason and
  // is logged. It applies to this receipt only; the cashier role cannot write to patients.
  const overridden = v.scheme !== recordedScheme;
  const overrideReason = v.schemeOverrideReason?.trim() ?? "";
  if (overridden && overrideReason.length < 3) {
    if (!offline) return fail(400, `This patient is ${SCHEME_LABELS[recordedScheme]} on their record. Give a reason to change the scheme for this sale.`);
    flags.push(`Sold as ${SCHEME_LABELS[v.scheme]}; the patient's record now says ${SCHEME_LABELS[recordedScheme]}`);
  }
  const onScheme = v.scheme !== "self_paying";
  // Snapshotted on the receipt for claims. An override has no enrollee number on file.
  const schemeNumber = onScheme && !overridden ? recorded.schemeNumber : null;
  const companyName = v.scheme !== "company" ? null : overridden ? v.schemeCompanyName?.trim() || null : recorded.companyName;

  let priced = await priceLines(db, v.lines, onScheme);
  if (offline) {
    // What was printed is what was paid. The price list today only decides whether to flag it.
    if (offline.lines.length !== v.lines.length) return fail(400, "The printed receipt doesn't match its items");
    if (!priced.ok) flags.push(`The price list no longer takes it as sold (${priced.error})`);
    else {
      offline.lines.forEach((p, i) => {
        const now = (priced as { ok: true; lines: PricedLine[] }).lines[i]!;
        if (now.lineTotalKobo !== p.lineTotalKobo || now.paidKobo !== p.paidKobo) {
          flags.push(`${p.description}: printed ${formatKobo(p.lineTotalKobo)}${p.paidKobo !== p.lineTotalKobo ? ` (patient paid ${formatKobo(p.paidKobo)})` : ""}, the price list now gives ${formatKobo(now.lineTotalKobo)}`);
        }
      });
    }
    const known = priced.ok ? priced.lines : null;
    priced = {
      ok: true,
      lines: offline.lines.map((p, i) => ({
        serviceId: known ? known[i]!.serviceId : null,
        description: p.description,
        qty: p.qty,
        unitPriceKobo: p.unitPriceKobo,
        lineTotalKobo: p.lineTotalKobo,
        coveredKobo: p.coveredKobo,
        paidKobo: p.paidKobo,
        drugId: known ? known[i]!.drugId : v.lines[i]!.drugId ?? null,
        category: known ? known[i]!.category : v.lines[i]!.drugId ? "drugs" : "other",
      })),
    };
    if (v.patientPortionToAccount) return fail(400, "A patient's portion can't go on their account offline");
  }
  if (!priced.ok) return fail(400, priced.error);
  // The ledger category only matters when a sale is posted to an account; a receipt line has none.
  let lines: PricedLine[] = priced.lines.map((l) => ({
    serviceId: l.serviceId,
    description: l.description,
    qty: l.qty,
    unitPriceKobo: l.unitPriceKobo,
    lineTotalKobo: l.lineTotalKobo,
    coveredKobo: l.coveredKobo,
    paidKobo: l.paidKobo,
    drugId: l.drugId,
  }));

  // Step 31: an NHIS/KACHMA patient's portion stays on their account instead of being paid now.
  // The receipt then records only what the scheme covers (for the claim) and takes no money;
  // the portion becomes charges on the account, in the same transaction.
  const portion = v.patientPortionToAccount ? priced.lines.filter((l) => l.paidKobo > 0) : [];
  if (v.patientPortionToAccount) {
    if (!billing || overridden || !hasPatientPortion(billing.arrangement)) {
      return fail(400, "Only an NHIS or KACHMA patient's own portion can go on their account");
    }
    if (!billing.allowBillingBalance) return fail(400, `Account ${billing.hospitalNo} doesn't take a billing balance: the patient pays their portion now`);
    if (billing.accountStatus !== "open") return fail(409, `Account ${billing.hospitalNo} is closed`);
    if (portion.length === 0) return fail(400, "The patient pays nothing on this sale: issue the receipt");
    lines = priced.lines
      .filter((l) => l.coveredKobo > 0)
      .map((l) => {
        const even = l.coveredKobo % l.qty === 0;
        return {
          serviceId: l.serviceId,
          description: l.paidKobo > 0 ? `${l.description} (covered part)` : l.description,
          qty: even ? l.qty : 1,
          unitPriceKobo: even ? l.coveredKobo / l.qty : l.coveredKobo,
          lineTotalKobo: l.coveredKobo,
          coveredKobo: l.coveredKobo,
          paidKobo: 0,
          drugId: l.drugId,
        };
      });
    if (lines.length === 0) return fail(400, "Nothing on this sale is covered by the scheme: post it to the account instead");
  }
  const onAccountKobo = portion.reduce((sum, l) => sum + l.paidKobo, 0);

  // The receipt's total is what the patient handed over; covered amounts are owed by the scheme.
  const totalKobo = lines.reduce((sum, l) => sum + l.paidKobo, 0);
  const valueKobo = lines.reduce((sum, l) => sum + l.lineTotalKobo, 0);
  const coveredKobo = valueKobo - totalKobo;
  if (totalKobo < 0) return fail(400, "The receipt total cannot be negative");
  if (totalKobo > MAX_PRICE_KOBO) return fail(400, `A single receipt can't exceed ${formatKobo(MAX_PRICE_KOBO)}`);

  const ref = v.paymentMode === "transfer" || v.paymentMode === "pos" ? v.tellerOrTransferRef || null : null;
  const chequeNo = v.paymentMode === "cheque" ? v.chequeNo || null : null;

  const created = await db.transaction(async (tx) => {
    // receipt_no defaults to nextval('receipt_no_seq'): unique under concurrency, never reused.
    const [r] = await tx
      .insert(receipts)
      .values({
        ...(v.receiptNo !== undefined ? { receiptNo: v.receiptNo, blockId } : {}),
        ...(offline
          ? { issuedOffline: true, clientIssuedAt: new Date(offline.issuedAt), issuedAt: clampedIssuedAt(offline.issuedAt), offlineFlags: flags.length ? flags : null }
          : {}),
        patientId,
        payerName: v.payerName,
        totalKobo,
        amountInWords: nairaAmountInWords(totalKobo),
        paymentMode: v.paymentMode,
        tellerOrTransferRef: ref,
        chequeNo,
        shiftId: shiftId,
        issuedBy: actor.id,
        scheme: v.scheme,
        schemeNumber,
        companyName,
      })
      .returning({ id: receipts.id, receiptNo: receipts.receiptNo });
    await tx.insert(receiptLines).values(lines.map((l) => ({ ...l, receiptId: r!.id })));
    await logEvent({
      tx,
      category: "billing",
      action: "receipt.issued",
      summary: `${actor.name} issued receipt ${formatReceiptNo(r!.receiptNo)} to ${v.payerName} for ${formatKobo(totalKobo)} (${v.paymentMode})${
        coveredKobo > 0 ? `, ${formatKobo(coveredKobo)} covered by ${SCHEME_LABELS[v.scheme]}` : ""
      }${onAccountKobo > 0 ? `; the patient's ${formatKobo(onAccountKobo)} portion went on account ${billing!.hospitalNo}` : ""}`,
      ...actorFields(actor),
      targetType: "receipt",
      targetId: r!.id,
      metadata: { receiptNo: r!.receiptNo, totalKobo, valueKobo, coveredKobo, onAccountKobo, paymentMode: v.paymentMode, patientId: patientId, shiftId: shiftId, scheme: v.scheme },
    });
    if (portion.length > 0) {
      const posted = await postEntries(
        tx,
        actor,
        billing!.accountId,
        portion.map((l) => ({
          patientId: patientId,
          kind: "charge" as const,
          category: l.category,
          drugId: l.drugId,
          description: `${l.qty > 1 ? `${l.description} ×${l.qty}` : l.description}: patient portion (${ARRANGEMENT_LABELS[billing!.arrangement]}, receipt ${formatReceiptNo(r!.receiptNo)})`,
          amountKobo: l.paidKobo,
        })),
        "desk",
      );
      // Checked before the transaction (an open account, the patient on it): a refusal here is a bug, and rolls the receipt back.
      if (!posted.ok) throw new Error(`Patient portion not posted: ${posted.error}`);
    }
    if (overridden) {
      await logEvent({
        tx,
        category: "billing",
        action: "receipt.scheme_override",
        summary: `${actor.name} changed the scheme for receipt ${formatReceiptNo(r!.receiptNo)} (${v.payerName}) from ${SCHEME_LABELS[recordedScheme]} to ${SCHEME_LABELS[v.scheme]}, this sale only: ${overrideReason}`,
        ...actorFields(actor),
        targetType: "receipt",
        targetId: r!.id,
        metadata: {
          receiptNo: r!.receiptNo,
          patientId: patientId,
          recordedScheme,
          appliedScheme: v.scheme,
          reason: overrideReason,
          shiftId: shiftId,
        },
      });
    }
    if (offline) {
      // Printed on the PC with no internet: those prints count, so the next one says DUPLICATE.
      const at = clampedIssuedAt(offline.issuedAt);
      if (offline.printCount > 0) {
        await tx.insert(receiptPrints).values(Array.from({ length: offline.printCount }, () => ({ receiptId: r!.id, printedBy: actor.id, printedAt: at })));
      }
      await logEvent({
        tx,
        category: "billing",
        action: "receipt.issued_offline",
        summary: `Receipt ${formatReceiptNo(r!.receiptNo)} was issued by ${actor.name} with no internet and accepted as printed when it arrived${
          flags.length ? `; ${flags.length} difference${flags.length === 1 ? "" : "s"} for review` : ""
        }`,
        ...actorFields(actor),
        targetType: "receipt",
        targetId: r!.id,
        metadata: { receiptNo: r!.receiptNo, issuedAt: offline.issuedAt, flags, deviceId: v.deviceId },
      });
    }
    // The drugs leave the pharmacy with this receipt (FEFO); a void puts them back.
    const stock = await dispenseStock(tx, actor, { lines: drugLines(v.lines), receiptId: r!.id, patientId: patientId });
    // Step 37: a receipt for the account's registration folder is the folder fee.
    if (patientId) await settleRegistrationFee(tx, actor, patientId, priced.lines, r!);
    // Step 60: taken from the lab's queue, it pays the lab request, which goes to the lab's Waiting list.
    const lab = v.labRequestId
      ? await payLabRequest(tx, { labRequestId: v.labRequestId, receiptId: r!.id, patientId, lineDescriptions: lines.map((l) => l.description) })
      : null;
    if (lab && !lab.paid) {
      await logEvent({
        tx,
        category: "billing",
        action: "receipt.lab_request_unpaid",
        summary: `Receipt ${formatReceiptNo(r!.receiptNo)} was taken for a lab request but didn't pay it: ${lab.reason}`,
        ...actorFields(actor),
        targetType: "receipt",
        targetId: r!.id,
        metadata: { labRequestId: v.labRequestId, reason: lab.reason },
      });
    }
    return { ...r!, stockWarnings: stock.warnings, lab };
  });

  return {
    status: 200,
    body: {
      receiptId: created.id,
      receiptNo: formatReceiptNo(created.receiptNo),
      onAccountKobo,
      stockWarnings: created.stockWarnings,
      ...(created.lab ? { labRequestPaid: created.lab.paid, labRequestNote: created.lab.reason } : {}),
    },
  };
}

/** Step 54: when an offline receipt says it was issued; never in the future, never before its 8-day window. */
function clampedIssuedAt(iso: string): Date {
  const t = new Date(iso).getTime();
  const now = Date.now();
  return new Date(Math.min(now, Math.max(t, now - 8 * 24 * 3600 * 1000)));
}

/**
 * Step 37: reception opens the account; the cashier takes the folder fee.
 * When a receipt for a patient carries their account's registration folder
 * (or, for an account opened without one, any "Registration" service) while
 * the account still owes it, the account is marked paid and linked to the
 * receipt. Voiding that receipt puts it back (voidReceiptAs).
 */
async function settleRegistrationFee(
  tx: Tx,
  actor: Actor,
  patientId: string,
  lines: { serviceId: string | null }[],
  receipt: { id: string; receiptNo: number },
): Promise<void> {
  const [acc] = await tx
    .select({ id: accounts.id, hospitalNo: accounts.hospitalNo, folderServiceId: accounts.folderServiceId, paid: accounts.registrationPaid })
    .from(patients)
    .innerJoin(accounts, eq(patients.accountId, accounts.id))
    .where(eq(patients.id, patientId));
  if (!acc || acc.paid) return;
  const serviceIds = lines.map((l) => l.serviceId).filter((x): x is string => Boolean(x));
  if (!serviceIds.length) return;
  let isFolder = acc.folderServiceId ? serviceIds.includes(acc.folderServiceId) : false;
  if (!isFolder && !acc.folderServiceId) {
    const [hit] = await tx
      .select({ id: services.id })
      .from(services)
      .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
      .where(and(inArray(services.id, serviceIds), sql`${serviceCategories.name} ILIKE 'registration%'`));
    isFolder = Boolean(hit);
  }
  if (!isFolder) return;
  await tx.update(accounts).set({ registrationPaid: true, registrationReceiptId: receipt.id }).where(eq(accounts.id, acc.id));
  await logEvent({
    tx,
    category: "billing",
    action: "account.registration_paid",
    summary: `${actor.name} took the folder fee for account ${acc.hospitalNo} on receipt ${formatReceiptNo(receipt.receiptNo)}`,
    ...actorFields(actor),
    targetType: "account",
    targetId: acc.id,
    metadata: { receiptId: receipt.id, receiptNo: receipt.receiptNo },
  });
}

// ---------------------------------------------------------------------------
// Sponsor accounts (Step 29)
// ---------------------------------------------------------------------------

/**
 * "Post to account": the sale becomes charges on the patient's sponsor
 * account. No receipt is issued and no cash is taken, so nothing here touches
 * the shift's cash. Step 31: only where charges go on the account (Billing,
 * Corporate) or the patient is admitted (a stay is billed at discharge). A
 * Cash patient pays at the desk; an NHIS/KACHMA sale goes through a receipt,
 * which records the scheme's claim, with the patient portion on the account.
 */
export async function postSaleToAccountAs(
  actor: Actor,
  input: unknown,
  client: Db | Tx = getCashierDb(),
): Promise<ServiceResult<{ accountId: string; hospitalNo: string; totalKobo: number; stockWarnings: string[] }>> {
  if (actor.role !== "cashier") return fail(403, "Only cashier accounts post sales to accounts");
  const parsed = postToAccountSchema.safeParse(input);
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid sale");
  const v = parsed.data;
  if (!(await openShiftOf(actor.id, client))) return fail(409, "Start a shift before posting sales");

  const p = await patientBilling(client, v.patientId);
  if (!p) return fail(404, "That patient no longer exists");
  if (hasPatientPortion(p.arrangement)) {
    return fail(400, `This patient is ${ARRANGEMENT_LABELS[p.arrangement]}: issue a receipt so the scheme's cover is recorded for the claim.`);
  }
  if (!chargesGoOnAccount(p.arrangement)) {
    const [stay] = await client
      .select({ id: admissions.id })
      .from(admissions)
      .where(and(eq(admissions.patientId, v.patientId), ne(admissions.status, "discharged")));
    if (!stay) return fail(400, "This patient pays Cash at the desk. Their account must be on Billing for charges to go on it.");
  }

  const priced = await priceLines(client, v.lines, false);
  if (!priced.ok) return fail(400, priced.error);
  const charges = priced.lines.filter((l) => l.lineTotalKobo > 0);
  if (charges.length === 0) return fail(400, "Nothing on this sale has a value to post");

  const res = await client.transaction(async (tx) => {
    const posted = await postEntries(
      tx,
      actor,
      p.accountId,
      charges.map((l) => ({
        patientId: v.patientId,
        kind: "charge",
        category: l.category,
        drugId: l.drugId,
        description: l.qty > 1 ? `${l.description} ×${l.qty}` : l.description,
        amountKobo: l.lineTotalKobo,
      })),
      "desk",
    );
    if (!posted.ok) return posted;
    // No receipt, but the drugs are handed over: they leave stock against the patient.
    const stock = await dispenseStock(tx, actor, { lines: drugLines(v.lines), patientId: v.patientId });
    return { ok: true as const, stockWarnings: stock.warnings };
  });
  if (!res.ok) return fail(res.status, res.error);
  return {
    status: 200,
    body: { accountId: p.accountId, hospitalNo: p.hospitalNo, totalKobo: charges.reduce((sum, l) => sum + l.lineTotalKobo, 0), stockWarnings: res.stockWarnings },
  };
}

class AccountPaymentFailed extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A deposit or payment onto an account, taken at the desk: a real receipt
 * (the cash counts toward the shift) AND a negative ledger entry linked to it
 * (the credit counts toward the account), in one transaction. The receipt is
 * made out to the payer; it reaches the account through the entry.
 */
export async function recordAccountPaymentAs(
  actor: Actor,
  input: unknown,
  client: Db | Tx = getCashierDb(),
): Promise<ServiceResult<{ receiptId: string; receiptNo: string }>> {
  if (actor.role !== "cashier") return fail(403, "Only cashier accounts take payments");
  const parsed = accountPaymentSchema.safeParse(input);
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid payment");
  const v = parsed.data;
  const amountKobo = parseNairaToKobo(v.amount);
  if (amountKobo === null || amountKobo <= 0) return fail(400, "Enter the amount received");
  if (amountKobo < 100) return fail(400, "The smallest payment is ₦1");
  const [a] = await client
    .select({ hospitalNo: accounts.hospitalNo, displayName: accounts.displayName })
    .from(accounts)
    .where(eq(accounts.id, v.accountId));
  if (!a) return fail(404, "Account not found");
  const what = v.kind === "deposit" ? "Deposit" : "Payment";

  try {
    return await client.transaction(async (tx): Promise<ServiceResult<{ receiptId: string; receiptNo: string }>> => {
      const issued = await issueReceiptAs(
        actor,
        {
          receiptNo: v.receiptNo,
          deviceId: v.deviceId,
          patientId: null,
          payerName: v.payerName,
          paymentMode: v.paymentMode,
          tellerOrTransferRef: v.tellerOrTransferRef,
          chequeNo: v.chequeNo,
          scheme: "self_paying",
          lines: [{ serviceId: null, qty: 1, amount: v.amount, description: `${what} to account ${a.hospitalNo} (${a.displayName})` }],
        },
        tx,
      );
      if (issued.status !== 200) return issued;
      // Step 54: the same receipt number again is a retry of a payment already taken: credit it once.
      if (issued.body.replayed) return issued;
      const posted = await postEntries(
        tx,
        actor,
        v.accountId,
        [
          {
            patientId: v.patientId ?? null,
            kind: v.kind,
            category: "other",
            description: `${what}, receipt ${issued.body.receiptNo} (${v.paymentMode})`,
            amountKobo: -amountKobo,
            receiptId: issued.body.receiptId,
          },
        ],
        "deposit",
      );
      // Roll the receipt back with it: the cash and the credit go together or not at all.
      if (!posted.ok) throw new AccountPaymentFailed(posted.status, posted.error);
      return issued;
    });
  } catch (err) {
    if (err instanceof AccountPaymentFailed) return fail(err.status, err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Void
// ---------------------------------------------------------------------------

/**
 * A cashier may void only their own receipt, in their currently open shift,
 * within CASHIER_VOID_WINDOW_HOURS of issue. A Super Admin may void any
 * receipt of any age; that is logged as a privileged action. A reason is
 * always required, and the receipt keeps its number and stays on reports.
 */
export async function voidReceiptAs(
  actor: Actor,
  receiptId: string,
  reason: unknown,
  client: Db | Tx = getCashierDb(),
): Promise<ServiceResult<{ voided: true }>> {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (trimmed.length < 3) return fail(400, "A void needs a typed reason");
  if (!/^[0-9a-f-]{36}$/i.test(receiptId)) return fail(404, "Receipt not found");

  const db = client;
  const [r] = await db
    .select({
      receiptNo: receipts.receiptNo,
      status: receipts.status,
      shiftId: receipts.shiftId,
      issuedBy: receipts.issuedBy,
      issuedAt: receipts.issuedAt,
      totalKobo: receipts.totalKobo,
    })
    .from(receipts)
    .where(eq(receipts.id, receiptId));
  if (!r) return fail(404, "Receipt not found");
  if (r.status === "voided") return fail(409, "This receipt is already voided");

  if (actor.role === "cashier") {
    if (r.issuedBy !== actor.id) return fail(403, "You can only void your own receipts. Ask a super admin.");
    const shift = await openShiftOf(actor.id, db);
    if (!shift || r.shiftId !== shift.id) return fail(403, "This receipt is not in your open shift. Ask a super admin.");
    if (!isWithinCashierVoidWindow(r.issuedAt)) {
      return fail(403, `Receipts older than ${CASHIER_VOID_WINDOW_HOURS} hours can only be voided by a super admin.`);
    }
  }

  const privileged = actor.role === "super_admin";
  await db.transaction(async (tx) => {
    await tx
      .update(receipts)
      .set({ status: "voided", voidedBy: actor.id, voidedAt: new Date(), voidReason: trimmed })
      .where(and(eq(receipts.id, receiptId), eq(receipts.status, "issued")));
    await logEvent({
      tx,
      category: "billing",
      action: privileged ? "receipt.voided_privileged" : "receipt.voided",
      summary: `${actor.name}${privileged ? " (super admin, privileged)" : ""} voided receipt ${formatReceiptNo(r.receiptNo)} (${formatKobo(r.totalKobo)}): ${trimmed}`,
      ...actorFields(actor),
      targetType: "receipt",
      targetId: receiptId,
      metadata: { receiptNo: r.receiptNo, totalKobo: r.totalKobo, reason: trimmed, privileged, issuedBy: r.issuedBy, shiftId: r.shiftId },
    });
    // Step 37: voiding the folder-fee receipt puts the account back on the desk as awaiting payment.
    await tx.update(accounts).set({ registrationPaid: false, registrationReceiptId: null }).where(eq(accounts.registrationReceiptId, receiptId));
    // Step 60: a lab request it paid goes back to the cashier's queue.
    await unpayLabRequests(tx, receiptId);
    // A deposit/payment receipt takes its account credit with it.
    await voidEntriesForReceipt(tx, actor, receiptId, formatReceiptNo(r.receiptNo), trimmed);
    // Drugs sold on it go back to the batches they came from.
    await voidStockForReceipt(tx, actor, receiptId, formatReceiptNo(r.receiptNo), trimmed);
  });
  return { status: 200, body: { voided: true } };
}

// ---------------------------------------------------------------------------
// Shift report snapshot
// ---------------------------------------------------------------------------

export type ShiftReportSnapshot = {
  /**
   * 2 = Step 26: amounts are what patients paid; scheme-covered value is reported apart in `receivable`.
   * 3 = Step 29: adds `postedToAccounts`.
   */
  version: 1 | 2 | 3;
  generatedAt: string;
  shift: {
    id: string;
    cashierId: string;
    cashierName: string;
    openedAt: string;
    closedAt: string | null;
    durationMinutes: number;
  };
  totals: { issuedCount: number; issuedKobo: number; voidCount: number; voidKobo: number; coveredKobo?: number };
  voidAlert: boolean;
  /** Taken from patients. Reconciles the drawer (cash) and the bank (the rest). */
  byMode: Record<PaymentMode, { count: number; totalKobo: number }>;
  /** Owed by schemes for covered lines. Not in the drawer; never part of expected cash. Absent on version 1. */
  receivable?: { label: string; receiptCount: number; coveredKobo: number }[];
  byCategory: { category: string; totalKobo: number }[];
  /** Charges posted to sponsor accounts during the shift: owed, not taken. Never part of expected cash. Absent before version 3. */
  postedToAccounts?: { count: number; totalKobo: number };
  receipts: {
    receiptNo: string;
    issuedAt: string;
    payerName: string;
    services: string;
    paymentMode: PaymentMode;
    totalKobo: number;
    coveredKobo?: number;
    status: "issued" | "voided";
    voidReason: string | null;
    voidedByName: string | null;
  }[];
  cash: {
    openingFloatKobo: number;
    cashTakenKobo: number;
    expectedCashKobo: number;
    countedCashKobo: number | null;
    varianceKobo: number | null;
    closingNote: string | null;
  };
};

/**
 * Computes a shift's report from live data. Voided receipts stay in the
 * receipt list (struck through, with reason) and are counted separately;
 * they are subtracted from every total, never hidden.
 */
export async function buildShiftReport(
  client: Db | Tx,
  shiftId: string,
  closing?: { countedCashKobo: number; closingNote: string | null; closedAt: Date },
): Promise<ShiftReportSnapshot | null> {
  const [shift] = await client
    .select({
      id: cashierShifts.id,
      cashierId: cashierShifts.cashierId,
      cashierName: sql<string>`coalesce(${cashierShifts.cashierName}, ${user.name})`,
      openedAt: cashierShifts.openedAt,
      closedAt: cashierShifts.closedAt,
      openingFloatKobo: cashierShifts.openingFloatKobo,
      countedCashKobo: cashierShifts.countedCashKobo,
      closingNote: cashierShifts.closingNote,
    })
    .from(cashierShifts)
    .innerJoin(user, eq(cashierShifts.cashierId, user.id))
    .where(eq(cashierShifts.id, shiftId));
  if (!shift) return null;

  const voider = alias(user, "voider");
  const rows = await client
    .select({
      id: receipts.id,
      receiptNo: receipts.receiptNo,
      issuedAt: receipts.issuedAt,
      payerName: receipts.payerName,
      paymentMode: receipts.paymentMode,
      totalKobo: receipts.totalKobo,
      scheme: receipts.scheme,
      companyName: receipts.companyName,
      status: receipts.status,
      voidReason: receipts.voidReason,
      voidedByName: voider.name,
    })
    .from(receipts)
    .leftJoin(voider, eq(receipts.voidedBy, voider.id))
    .where(eq(receipts.shiftId, shiftId))
    .orderBy(asc(receipts.issuedAt));

  const lineRows = rows.length
    ? await client
        .select({
          receiptId: receiptLines.receiptId,
          description: receiptLines.description,
          qty: receiptLines.qty,
          coveredKobo: receiptLines.coveredKobo,
          paidKobo: receiptLines.paidKobo,
          category: serviceCategories.name,
        })
        .from(receiptLines)
        .leftJoin(services, eq(receiptLines.serviceId, services.id))
        .leftJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
        .where(inArray(receiptLines.receiptId, rows.map((r) => r.id)))
    : [];

  const byMode = Object.fromEntries(PAYMENT_MODES.map((m) => [m, { count: 0, totalKobo: 0 }])) as ShiftReportSnapshot["byMode"];
  const issued = rows.filter((r) => r.status === "issued");
  const voided = rows.filter((r) => r.status === "voided");
  // A receipt's total is what the patient handed over. A fully covered (₦0) receipt
  // took no money, so it isn't counted under any payment mode.
  for (const r of issued) {
    if (r.totalKobo <= 0) continue;
    byMode[r.paymentMode].count++;
    byMode[r.paymentMode].totalKobo += r.totalKobo;
  }

  // Money paid onto an account (deposits, billing payments, settled bills) is cash taken like any
  // sale, but it buys nothing today: its charges were posted earlier, outside the drawer.
  const onAccount = new Set(
    rows.length
      ? (
          await client
            .select({ receiptId: accountEntries.receiptId })
            .from(accountEntries)
            .where(and(isNotNull(accountEntries.receiptId), inArray(accountEntries.receiptId, rows.map((r) => r.id))))
        ).map((e) => e.receiptId)
      : [],
  );

  const issuedIds = new Set(issued.map((r) => r.id));
  const catTotals = new Map<string, number>();
  const coveredByReceipt = new Map<string, number>();
  for (const l of lineRows) {
    coveredByReceipt.set(l.receiptId, (coveredByReceipt.get(l.receiptId) ?? 0) + l.coveredKobo);
    if (!issuedIds.has(l.receiptId) || l.paidKobo <= 0) continue;
    const cat = onAccount.has(l.receiptId) ? "Payments on account" : l.category ?? "Free items";
    catTotals.set(cat, (catTotals.get(cat) ?? 0) + l.paidKobo);
  }

  // Receivable from schemes, by scheme (each company apart). Money owed, not taken.
  const receivableMap = new Map<string, { label: string; receiptCount: number; coveredKobo: number }>();
  for (const r of issued) {
    const covered = coveredByReceipt.get(r.id) ?? 0;
    if (covered <= 0 || !r.scheme) continue;
    const label = r.scheme === "company" && r.companyName ? `Company · ${r.companyName}` : SCHEME_LABELS[r.scheme];
    const entry = receivableMap.get(label) ?? { label, receiptCount: 0, coveredKobo: 0 };
    entry.receiptCount++;
    entry.coveredKobo += covered;
    receivableMap.set(label, entry);
  }
  const receivable = [...receivableMap.values()].sort((a, b) => b.coveredKobo - a.coveredKobo);

  const servicesByReceipt = new Map<string, string[]>();
  for (const l of lineRows) {
    const list = servicesByReceipt.get(l.receiptId) ?? [];
    list.push(l.qty > 1 ? `${l.description} ×${l.qty}` : l.description);
    servicesByReceipt.set(l.receiptId, list);
  }

  // Only cash the patients paid goes in the drawer. Covered amounts never do.
  const cashTakenKobo = byMode.cash.totalKobo;
  const expectedCashKobo = shift.openingFloatKobo + cashTakenKobo;
  const counted = closing ? closing.countedCashKobo : shift.countedCashKobo;
  const closedAt = closing ? closing.closedAt : shift.closedAt;
  const end = closedAt ?? new Date();

  // Charges this cashier posted to accounts while the shift was open. Reported
  // on their own line and never added to anything above: no money changed hands.
  const [posted] = await client
    .select({
      count: sql<number>`count(*)::int`,
      totalKobo: sql<number>`coalesce(sum(${accountEntries.amountKobo}), 0)::bigint`,
    })
    .from(accountEntries)
    .where(
      and(
        eq(accountEntries.postedBy, shift.cashierId),
        eq(accountEntries.kind, "charge"),
        isNull(accountEntries.voidedAt),
        gte(accountEntries.postedAt, shift.openedAt),
        lte(accountEntries.postedAt, end),
      ),
    );

  return {
    version: 3,
    generatedAt: new Date().toISOString(),
    shift: {
      id: shift.id,
      cashierId: shift.cashierId,
      cashierName: shift.cashierName,
      openedAt: shift.openedAt.toISOString(),
      closedAt: closedAt ? closedAt.toISOString() : null,
      durationMinutes: Math.max(0, Math.round((end.getTime() - shift.openedAt.getTime()) / 60_000)),
    },
    totals: {
      issuedCount: issued.length,
      issuedKobo: issued.reduce((s, r) => s + r.totalKobo, 0),
      voidCount: voided.length,
      voidKobo: voided.reduce((s, r) => s + r.totalKobo, 0),
      coveredKobo: receivable.reduce((s, x) => s + x.coveredKobo, 0),
    },
    voidAlert: voided.length > SHIFT_VOID_ALERT_THRESHOLD,
    byMode,
    receivable,
    byCategory: [...catTotals.entries()].map(([category, totalKobo]) => ({ category, totalKobo })).sort((a, b) => b.totalKobo - a.totalKobo),
    postedToAccounts: { count: posted?.count ?? 0, totalKobo: Number(posted?.totalKobo ?? 0) },
    receipts: rows.map((r) => ({
      receiptNo: formatReceiptNo(r.receiptNo),
      issuedAt: r.issuedAt.toISOString(),
      payerName: r.payerName,
      services: (servicesByReceipt.get(r.id) ?? []).join(", "),
      paymentMode: r.paymentMode,
      totalKobo: r.totalKobo,
      coveredKobo: coveredByReceipt.get(r.id) ?? 0,
      status: r.status,
      voidReason: r.voidReason,
      voidedByName: r.voidedByName,
    })),
    cash: {
      openingFloatKobo: shift.openingFloatKobo,
      cashTakenKobo,
      expectedCashKobo,
      countedCashKobo: counted,
      varianceKobo: counted === null ? null : counted - expectedCashKobo,
      closingNote: closing ? closing.closingNote : shift.closingNote,
    },
  };
}


// ---------------------------------------------------------------------------
// Close
// ---------------------------------------------------------------------------

/**
 * Closes the cashier's shift with the counted drawer. A non-zero variance
 * needs a note. The report snapshot is written in the same transaction and
 * never changes afterwards; the DB also refuses to reopen or edit the shift.
 * `client` defaults to the cashier connection; the shift test passes its own transaction.
 */
export async function closeShiftAs(
  actor: Actor,
  input: { counted: string; note?: string },
  client: Db | Tx = getCashierDb(),
): Promise<ServiceResult<{ shiftId: string; snapshot: ShiftReportSnapshot }>> {
  if (actor.role !== "cashier") return fail(403, "Only the cashier can close their own shift");
  const countedKobo = parseNairaToKobo(input.counted ?? "");
  if (countedKobo === null || countedKobo > MAX_PRICE_KOBO) return fail(400, "Type the amount of cash you counted in the drawer");
  const note = input.note?.trim() || null;

  const shift = await openShiftOf(actor.id, client);
  if (!shift) return fail(409, "You don't have an open shift");

  let snapshot: ShiftReportSnapshot;
  try {
    snapshot = await client.transaction(async (tx) => {
      const closedAt = new Date();
      const snap = await buildShiftReport(tx, shift.id, { countedCashKobo: countedKobo, closingNote: note, closedAt });
      if (!snap) throw new Error("SHIFT_NOT_FOUND");
      const variance = snap.cash.varianceKobo ?? 0;
      if (variance !== 0 && !note) throw new Error("NOTE_REQUIRED");

      const closed = await tx
        .update(cashierShifts)
        .set({
          status: "closed",
          closedAt,
          expectedCashKobo: snap.cash.expectedCashKobo,
          countedCashKobo: countedKobo,
          varianceKobo: variance,
          closingNote: note,
        })
        .where(and(eq(cashierShifts.id, shift.id), eq(cashierShifts.status, "open")))
        .returning({ id: cashierShifts.id });
      if (closed.length === 0) throw new Error("ALREADY_CLOSED");

      await tx.insert(shiftReports).values({ shiftId: shift.id, snapshot: snap });
      await logEvent({
        tx,
        category: "billing",
        action: "shift.closed",
        summary: `${actor.name} closed their shift: ${snap.totals.issuedCount} receipt(s), ${formatKobo(snap.totals.issuedKobo)} taken, ${snap.totals.voidCount} void(s), drawer ${describeVariance(variance, formatKobo)}`,
        ...actorFields(actor),
        targetType: "cashier_shift",
        targetId: shift.id,
        metadata: {
          receiptCount: snap.totals.issuedCount,
          totalKobo: snap.totals.issuedKobo,
          coveredKobo: snap.totals.coveredKobo ?? 0,
          voidCount: snap.totals.voidCount,
          expectedCashKobo: snap.cash.expectedCashKobo,
          countedCashKobo: countedKobo,
          varianceKobo: variance,
        },
      });
      return snap;
    });
  } catch (err) {
    if (err instanceof Error && err.message === "NOTE_REQUIRED") {
      return fail(400, "The drawer doesn't balance. Add a note explaining the difference before closing.");
    }
    if (err instanceof Error && err.message === "ALREADY_CLOSED") return fail(409, "This shift is already closed");
    throw err;
  }
  return { status: 200, body: { shiftId: shift.id, snapshot } };
}
