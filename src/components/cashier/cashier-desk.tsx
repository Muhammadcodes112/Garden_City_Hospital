"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Banknote, BookUser, Clock, CreditCard, History, Landmark, Loader2, Lock, Minus, Plus, Printer, Receipt, Search, Smartphone, StickyNote, Trash2, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  closeShift,
  getCloseSummary,
  getDeskAccount,
  getMyOpenShift,
  listAwaitingFolderPayment,
  listAwaitingLabPayment,
  getPatientReceiptHistory,
  listShiftReceipts,
  postSaleToAccount,
  searchPatientsForCashier,
  startShift,
  type CashierDrugItem,
  type CashierPatient,
  type DeskAwaitingFolder,
  type DeskAwaitingLab,
  type ReceiptSummary,
  type SaleCategory,
  type SaleService,
  type ShiftSummary,
} from "@/lib/actions/cashier";
import type { ShiftReportSnapshot } from "@/lib/cashier-service";
import type { AccountSummary } from "@/lib/accounts";
import { getDeskBill, getDeskDischarges, settleBill, type AdmissionBoardRow, type DeskBill } from "@/lib/actions/admissions";
import { BILL_STATUS, PrepareDialog, openBill } from "@/components/admissions/admissions-view";
import { STALE_SHIFT_HOURS, SHIFT_VOID_ALERT_THRESHOLD, describeVariance } from "@/lib/cashier-policy";
import { formatKobo, formatKoboFixed, koboToNairaInput, parseNairaToKobo } from "@/lib/money";
import { FOLDER_SWATCH } from "@/lib/folder-colours";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS, formatReceiptNo, type PaymentMode } from "@/lib/validators/cashier";
import { PATIENT_SCHEMES, SCHEME_LABELS, type PatientScheme } from "@/lib/patient-scheme";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { ReceiptList, printReceipt } from "./receipt-list";
import { BillingDesk, type PaymentIssued } from "./billing-desk";
import { chargesGoOnAccount, hasPatientPortion } from "@/lib/payment-arrangement";
import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { useOutbox } from "@/hooks/use-outbox";
import { deviceId, whenOnline } from "@/lib/offline/connectivity";
import { NoNumbersError, remainingNumbers, returnReceiptNumber, takeReceiptNumber, topUpNumbers } from "@/lib/offline/receipt-numbers";
import { queueReceipt, searchCachedPatients, touchPatient, updateRecord, type ReceiptOutboxRecord, type ReceiptPrint } from "@/lib/offline/store";
import { DocumentUnavailable } from "@/components/forms/document-unavailable";
import { describeDocumentFailure, type DocumentFailure } from "@/components/forms/document-failure";
import { offlineReceiptHtml, printHtml } from "./offline-receipt";

/** Step 54 F: what a control needs the internet for, said where it is greyed out. */
const NEEDS_INTERNET = "Needs the internet: account balances and bills live on the server.";

type DeskLine = {
  key: string;
  serviceId: string | null;
  /** Set for pharmacy drugs: the drugs KACHMA and NHIS cover. */
  drugId: string | null;
  name: string;
  /** List price; null when the amount is typed ("Others" or a custom item). */
  unitPriceKobo: number | null;
  qty: number;
  description: string;
  /**
   * Unit price, prefilled with the list price; the cashier may lower it (a doctor's
   * discount). On a scheme this is the value dispensed, which the hospital claims.
   */
  amount: string;
  /** Scheme sales: what the patient pays for the whole line. Blank = ₦0, fully covered. */
  patientPays: string;
};

/** A scheme the cashier applied to this one sale, overriding the patient's record. */
type SchemeOverride = { scheme: PatientScheme; companyName: string; reason: string };

/** One tappable catalogue entry: a priced service or a pharmacy drug. */
type Tile = {
  key: string;
  name: string;
  /** Category or pack size; the item search matches on it. */
  sub: string;
  /** Shown on the row only where it adds something: a drug's pack size. */
  detail: string | null;
  priceKobo: number;
  folderColour: string | null;
  /** Unpriced service: a super admin must set its price before it can be sold. */
  needsPrice: boolean;
  /** "Others": the cashier types the amount. */
  typed: boolean;
  service?: SaleService;
  drug?: CashierDrugItem;
};

const MODE_ICONS: Record<PaymentMode, typeof Banknote> = {
  cash: Banknote,
  transfer: Smartphone,
  pos: CreditCard,
  cheque: Landmark,
};

/** Money is set in the sans face: the system monospace (Consolas) draws ₦ as a struck-through N. */
const MONEY = "font-sans tabular-nums [font-feature-settings:'tnum']";

/** The desk's common sales, pinned at the top of "All" so each is one tap. */
const MOST_USED: RegExp[] = [/^white folder/i, /^pink folder/i, /^general doctor$/i, /^scan\s*[—-]\s*general doctor/i, /\bgyu\b/i, /^anc\b/i];

const DRUGS_TAB = "drugs";
const ALL_TAB = "all";
const ALL_DRUGS_PREVIEW = 12;

function lineTotal(l: DeskLine): number {
  return (parseNairaToKobo(l.amount) ?? 0) * l.qty;
}

/** Scheme sales: what the patient pays for the line (blank = ₦0); null if it isn't an amount. */
function patientPaysKobo(l: DeskLine): number | null {
  return l.patientPays.trim() === "" ? 0 : parseNairaToKobo(l.patientPays);
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** "Registration (folders)" → "Registration". */
function shortCategory(name: string): string {
  return name.replace(/\s*\(.*\)\s*$/, "");
}

function serviceTile(s: SaleService, category: string): Tile {
  return {
    key: `s:${s.id}`,
    name: s.name,
    sub: s.folderColour ? "Folder" : shortCategory(category),
    detail: null,
    priceKobo: s.priceKobo,
    folderColour: s.folderColour,
    needsPrice: !s.allowCustomAmount && s.priceKobo <= 0,
    typed: s.allowCustomAmount,
    service: s,
  };
}

function drugTile(d: CashierDrugItem): Tile {
  const pack = [d.strength, d.unit].filter(Boolean).join(" · ");
  return {
    key: `d:${d.id}`,
    name: d.name,
    sub: pack || "Drug",
    detail: pack || null,
    priceKobo: Math.round(d.unitPrice * 100),
    folderColour: null,
    // A drug the pharmacy hasn't priced yet (e.g. a new formulary drug) can't be sold.
    needsPrice: d.unitPrice <= 0,
    typed: false,
    drug: d,
  };
}

function isTyping(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

const noopSubscribe = () => () => {};

function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd className={cn("rounded border border-border bg-muted px-1 font-mono text-[10px] font-semibold leading-4 text-muted-foreground", className)}>
      {children}
    </kbd>
  );
}

/** Compact dismissible amber strip: the stale-shift warning and the "needs a price" message. */
function Notice({ children, onDismiss }: { children: React.ReactNode; onDismiss: () => void }) {
  return (
    <div role="status" className="flex shrink-0 items-center gap-2 rounded-lg border border-[var(--notice-line)] bg-[var(--notice-tint)] pl-3 text-sm font-medium text-[var(--notice-text)]">
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 py-1.5 leading-snug">{children}</p>
      <button
        type="button"
        onClick={onDismiss}
        className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-r-lg hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

const SECTION_HEADING = "py-1 text-[10px] font-bold uppercase tracking-[0.11em] text-muted-foreground";

function Swatch({ colour }: { colour: string }) {
  return <span className={cn("h-3 w-3 shrink-0 rounded-[3px] border", FOLDER_SWATCH[colour] ?? "bg-muted")} aria-hidden />;
}

function BarField({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col justify-center border-l border-white/15 px-3", className)}>
      <span className="text-[10px] font-semibold uppercase tracking-wider text-white/60">{label}</span>
      <span className="truncate text-sm font-bold leading-tight">{children}</span>
    </div>
  );
}

/**
 * Step 54 F: with no internet, what still works and what doesn't, in words;
 * and the receipts issued offline that are still on this PC.
 */
function OfflineStrip({ offline, onPc, left }: { offline: boolean; onPc: ReceiptOutboxRecord[]; left: number }) {
  const failed = onPc.filter((r) => r.sync_state === "failed");
  return (
    <div role="status" className="shrink-0 space-y-1 rounded-lg border border-[#E3E6E4] bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#8A5A00]">
      {offline ? (
        <p className="font-semibold">
          No internet. Sales still print, numbered from this PC&apos;s receipt block (<span className="font-mono">{left}</span> left). The billing desk, settling bills,
          posting to an account and closing the shift wait for the connection.
        </p>
      ) : null}
      {onPc.length ? (
        <p>
          {onPc.length} receipt{onPc.length === 1 ? "" : "s"} issued offline {onPc.length === 1 ? "is" : "are"} on this PC, waiting to go online:{" "}
          <span className="font-mono">{onPc.map((r) => formatReceiptNo(r.payload.body.receiptNo)).join(", ")}</span>
        </p>
      ) : null}
      {failed.map((r) => (
        <p key={r.id} className="font-semibold">
          {r.last_error}. It is listed for the super admin under Settings → Offline.
        </p>
      ))}
    </div>
  );
}

export function CashierDesk({
  initialShift,
  initialReceipts,
  catalogue,
  drugs = [],
  depositAccountId = null,
  settleBillId = null,
  initialAwaitingFolders = [],
  initialAwaitingLab = [],
  initialDischarges = [],
  folderAccountId = null,
  closeOnOpen = false,
}: {
  initialShift: ShiftSummary | null;
  initialReceipts: ReceiptSummary[];
  catalogue: SaleCategory[];
  drugs?: CashierDrugItem[];
  /** Opened from an account page's "Take payment": the billing desk, on that account. */
  depositAccountId?: string | null;
  /** Opened from the Admissions page's "Settle at the desk" (Step 30). */
  settleBillId?: string | null;
  /** Step 37: accounts reception opened that still owe the folder fee. */
  initialAwaitingFolders?: DeskAwaitingFolder[];
  /** Step 60: lab requests the lab sent for cash patients, waiting for the money. */
  initialAwaitingLab?: DeskAwaitingLab[];
  /** Step 41: stays on the ward, whose discharge bill the cashier prepares here (no longer on /admissions). */
  initialDischarges?: AdmissionBoardRow[];
  /** Step 41: the dashboard's "Take payment" on a folder row. */
  folderAccountId?: string | null;
  /** Step 41: the dashboard's "Close shift". */
  closeOnOpen?: boolean;
}) {
  const router = useRouter();
  const [shift, setShift] = useState(initialShift);
  const [receipts, setReceipts] = useState(initialReceipts);
  const [busy, setBusy] = useState(false);

  // Catalogue tabs & item search
  const [selectedCategory, setSelectedCategory] = useState<string>(ALL_TAB);
  const [itemSearch, setItemSearch] = useState<string>("");
  const [schemeOverride, setSchemeOverride] = useState<SchemeOverride | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideDraft, setOverrideDraft] = useState<SchemeOverride>({ scheme: "self_paying", companyName: "", reason: "" });
  const [receiptsDialogOpen, setReceiptsDialogOpen] = useState(false);
  const [priceNotice, setPriceNotice] = useState<string | null>(null);
  const [staleDismissed, setStaleDismissed] = useState(false);

  // Patient / payer
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CashierPatient[]>([]);
  const [searching, setSearching] = useState(false);
  const [patient, setPatient] = useState<CashierPatient | null>(null);
  const [history, setHistory] = useState<ReceiptSummary[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [notRegistered, setNotRegistered] = useState(false);
  const [payerName, setPayerName] = useState("");
  // The picked patient's sponsor account (Step 29): who the sale bills to if posted.
  const [deskAccount, setDeskAccount] = useState<AccountSummary | null>(null);
  // Step 31: the billing desk, beside the sale flow: payments against an account's balance.
  const [view, setView] = useState<"sale" | "billing">(depositAccountId ? "billing" : "sale");
  const [billingAccountId, setBillingAccountId] = useState<string | null>(depositAccountId);
  // A discharge bill being settled (Step 30): the amount is the bill's, not typed.
  const [billToSettle, setBillToSettle] = useState<DeskBill | null>(null);
  const [settleForm, setSettleForm] = useState<{ payer: string; mode: PaymentMode | null; ref: string; chequeNo: string }>({ payer: "", mode: null, ref: "", chequeNo: "" });
  const settleLinkHandled = useRef(false);

  // Sale
  const [lines, setLines] = useState<DeskLine[]>([]);
  const [noteOpen, setNoteOpen] = useState<Record<string, boolean>>({});
  const [mode, setMode] = useState<PaymentMode | null>(null);
  const [ref, setRef] = useState("");
  const [chequeNo, setChequeNo] = useState("");
  /** `local`: issued with no internet: the outbox record it waits in on this PC (Step 54). */
  const [issued, setIssued] = useState<{ id: string; receiptNo: string; payer: string; totalKobo: number; local?: string } | null>(null);
  const [issuedHtml, setIssuedHtml] = useState<string | null>(null);
  /** Step 55 B: why the receipt preview couldn't be drawn, said in its place (the receipt itself is issued). */
  const [issuedFailure, setIssuedFailure] = useState<DocumentFailure | null>(null);

  // Shift start / close
  const [cashierName, setCashierName] = useState("");
  const [openingFloat, setOpeningFloat] = useState("");
  const [closing, setClosing] = useState(false);
  const [closeSummary, setCloseSummary] = useState<ShiftReportSnapshot | null>(null);
  const [counted, setCounted] = useState("");
  const [closeNote, setCloseNote] = useState("");

  const itemSearchRef = useRef<HTMLInputElement>(null);
  const patientSearchRef = useRef<HTMLInputElement>(null);
  const patientClearRef = useRef<HTMLButtonElement>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const payerInputRef = useRef<HTMLInputElement>(null);
  const printButtonRef = useRef<HTMLButtonElement>(null);

  // The layout's top bar has a slot for the shift fields (src/app/(cashier)/layout.tsx).
  const barSlot = useSyncExternalStore(
    noopSubscribe,
    () => document.getElementById("cashier-bar"),
    () => null,
  );

  // Step 54: receipt numbers come from this PC's block; with no internet a sale is printed here and sent later.
  const staffId = useStaffId();
  const connection = useConnection();
  const offline = connection === "offline";
  const outbox = useOutbox(staffId);
  const onPc = useMemo(() => (outbox ?? []).filter((r): r is ReceiptOutboxRecord => r.type === "receipt"), [outbox]);
  const sentCount = useRef<number | null>(null);
  useEffect(() => {
    if (!staffId) return;
    void topUpNumbers(staffId);
    return whenOnline(() => void topUpNumbers(staffId));
  }, [staffId]);
  // A receipt from this PC just went online: the shift's totals now include it.
  useEffect(() => {
    if (sentCount.current !== null && onPc.length < sentCount.current) refresh().catch((err) => console.error("Refresh after sync failed:", err));
    sentCount.current = onPc.length;
  }, [onPc.length]);

  const [awaitingFolders, setAwaitingFolders] = useState(initialAwaitingFolders);
  const [awaitingLab, setAwaitingLab] = useState(initialAwaitingLab);
  // Step 60: the lab request this sale pays (taken from the lab's queue).
  const [labRequestId, setLabRequestId] = useState<string | null>(null);
  const [discharges, setDischarges] = useState(initialDischarges);
  const [prepareFor, setPrepareFor] = useState<AdmissionBoardRow | null>(null);
  const deskLinkHandled = useRef(false);

  async function refresh() {
    const s = await getMyOpenShift();
    setShift(s);
    setReceipts(s ? await listShiftReceipts(s.id) : []);
    listAwaitingFolderPayment()
      .then(setAwaitingFolders)
      .catch((err) => console.error("Awaiting folders failed:", err));
    listAwaitingLabPayment()
      .then(setAwaitingLab)
      .catch((err) => console.error("Awaiting lab payments failed:", err));
    getDeskDischarges()
      .then(setDischarges)
      .catch((err) => console.error("Discharges failed:", err));
  }

  /** Step 37: the folder fee, pre-filled. The cashier only takes the money. */
  function takeFolderFee(a: DeskAwaitingFolder) {
    if (!a.patient) return;
    pickPatient(a.patient);
    setLines([]);
    if (a.folder) addService({ id: a.folder.id, name: a.folder.name, priceKobo: a.folder.priceKobo, folderColour: null, allowCustomAmount: false });
    else setPriceNotice(`Account ${a.hospitalNo} was opened without a folder type. Add the registration folder from the catalogue.`);
  }

  /** Step 60: the lab's request, pre-filled at the prices frozen on it. The cashier only takes the money. */
  function takeLabPayment(a: DeskAwaitingLab) {
    if (!a.patient) return;
    pickPatient(a.patient);
    setLines(
      a.tests.map((t) => ({ key: crypto.randomUUID(), serviceId: null, drugId: null, name: t.name, unitPriceKobo: t.priceKobo, qty: 1, description: "", amount: koboToNairaInput(t.priceKobo), patientPays: "" })),
    );
    setLabRequestId(a.id);
  }

  // Debounced patient search (state updates happen in the timer callback, not the effect body).
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let cancelled = false;
    const t = setTimeout(() => {
      // Offline: the patients this cashier has served on this PC (Step 54).
      (offline && staffId ? searchCachedPatients(staffId, q).then((rows) => rows.flatMap((r) => (r.desk ? [r.desk] : []))) : searchPatientsForCashier(q))
        .then((rows) => !cancelled && setResults(rows))
        .catch((err) => console.error("Patient search failed:", err))
        .finally(() => !cancelled && setSearching(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, offline, staffId]);

  function pickPatient(p: CashierPatient) {
    setPatient(p);
    setPayerName(`${p.firstNames} ${p.surname}`.trim());
    setQuery("");
    setResults([]);
    setHistory(null);
    setShowHistory(false);
    setSchemeOverride(null);
    dropPaymentIfCovered(p.scheme);
    setDeskAccount(null);
    if (staffId) {
      const fields = { id: p.id, surname: p.surname, firstNames: p.firstNames, age: p.age, sex: p.sex, phone: p.phone, address: "", hospitalNumber: p.hospitalNumber };
      void touchPatient(staffId, fields, p).catch(() => {});
    }
    if (offline) {
      setHistory([]);
      return;
    }
    getDeskAccount(p.accountId)
      .then(setDeskAccount)
      .catch((err) => console.error("Account failed:", err));
    getPatientReceiptHistory(p.id)
      .then(setHistory)
      .catch((err) => {
        console.error("History failed:", err);
        setHistory([]);
      });
  }

  /** A scheme patient pays for nothing: moving onto a scheme drops any payment details. */
  function dropPaymentIfCovered(next: PatientScheme) {
    if (next !== "self_paying") {
      setMode(null);
      setRef("");
      setChequeNo("");
    }
  }

  function clearPatient() {
    setPatient(null);
    setLabRequestId(null);
    setDeskAccount(null);
    setHistory(null);
    setShowHistory(false);
    setPayerName("");
    setSchemeOverride(null);
  }

  function openOverride() {
    setOverrideDraft({ scheme: recordedScheme === "self_paying" ? "nhis" : "self_paying", companyName: "", reason: "" });
    setOverrideOpen(true);
  }

  function applyOverride() {
    if (!overrideValid) return;
    const next = { ...overrideDraft, companyName: overrideDraft.companyName.trim(), reason: overrideDraft.reason.trim() };
    setSchemeOverride(next);
    dropPaymentIfCovered(next.scheme);
    setOverrideOpen(false);
  }

  function addService(s: SaleService) {
    if (!s.allowCustomAmount && s.priceKobo <= 0) {
      setPriceNotice(`${s.name} has no price yet. A super admin must set it on the price list before it can be charged.`);
      return;
    }
    setPriceNotice(null);
    if (s.allowCustomAmount) {
      setLines((prev) => [
        ...prev,
        { key: crypto.randomUUID(), serviceId: s.id, drugId: null, name: s.name, unitPriceKobo: null, qty: 1, description: "", amount: "", patientPays: "" },
      ]);
      return;
    }
    setLines((prev) => {
      const existing = prev.find((l) => l.serviceId === s.id && l.unitPriceKobo !== null);
      if (existing) return prev.map((l) => (l.key === existing.key ? { ...l, qty: Math.min(999, l.qty + 1) } : l));
      return [...prev, { key: crypto.randomUUID(), serviceId: s.id, drugId: null, name: s.name, unitPriceKobo: s.priceKobo, qty: 1, description: "", amount: koboToNairaInput(s.priceKobo), patientPays: "" }];
    });
  }

  function addCustomItem(initialName = "Other Payment") {
    setLines((prev) => [
      ...prev,
      { key: crypto.randomUUID(), serviceId: null, drugId: null, name: initialName, unitPriceKobo: null, qty: 1, description: "", amount: "", patientPays: "" },
    ]);
  }

  function addDrug(d: CashierDrugItem) {
    if (d.unitPrice <= 0) {
      setPriceNotice(`${d.name}${d.strength ? ` ${d.strength}` : ""} has no price yet. The pharmacy must set it before it can be sold.`);
      return;
    }
    setPriceNotice(null);
    setLines((prev) => {
      const existing = prev.find((l) => l.drugId === d.id);
      if (existing) return prev.map((l) => (l.key === existing.key ? { ...l, qty: Math.min(999, l.qty + 1) } : l));
      return [
        ...prev,
        {
          key: crypto.randomUUID(),
          serviceId: null,
          drugId: d.id,
          name: d.name,
          unitPriceKobo: Math.round(d.unitPrice * 100),
          qty: 1,
          description: [d.strength, d.unit].filter(Boolean).join(" "),
          amount: koboToNairaInput(Math.round(d.unitPrice * 100)),
          patientPays: "",
        },
      ];
    });
  }

  function addTile(t: Tile) {
    if (t.service) addService(t.service);
    else if (t.drug) addDrug(t.drug);
  }

  function updateLine(key: string, patch: Partial<DeskLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  // The scheme is read from the patient's record (a walk-in is self-paying); the cashier
  // only changes it for one sale through the override dialog, which needs a reason.
  const recordedScheme: PatientScheme = patient?.scheme ?? "self_paying";
  const saleScheme: PatientScheme = schemeOverride?.scheme ?? recordedScheme;
  const saleCompany = schemeOverride ? schemeOverride.companyName : patient?.companyName ?? null;
  const saleSchemeLabel = saleScheme === "company" && saleCompany ? saleCompany : SCHEME_LABELS[saleScheme];
  const overrideValid =
    overrideDraft.scheme !== recordedScheme &&
    overrideDraft.reason.trim().length >= 3 &&
    (overrideDraft.scheme !== "company" || overrideDraft.companyName.trim().length > 0);

  /** A scheme covers every line unless the cashier types what the patient pays for it. */
  const onScheme = saleScheme !== "self_paying";

  // --- Catalogue -------------------------------------------------------------
  const normalizedSearch = itemSearch.trim().toLowerCase();

  const serviceTilesByCategory = useMemo(
    () => catalogue.map((cat) => ({ id: cat.id, name: cat.name, tiles: cat.services.map((s) => serviceTile(s, cat.name)) })),
    [catalogue],
  );
  const drugTiles = useMemo(() => drugs.map(drugTile), [drugs]);

  const mostUsed = useMemo(() => {
    const all = serviceTilesByCategory.flatMap((c) => c.tiles);
    return MOST_USED.map((re) => all.find((t) => re.test(t.name))).filter((t): t is Tile => Boolean(t));
  }, [serviceTilesByCategory]);

  // Tabs in desk order: the catalogue's categories with Drugs placed before "Other".
  const tabs = useMemo(() => {
    const cats = serviceTilesByCategory.map((c) => ({ id: c.id, label: shortCategory(c.name), count: c.tiles.length }));
    const drugTab = { id: DRUGS_TAB, label: "Drugs", count: drugTiles.length };
    const otherIdx = cats.findIndex((c) => /^other/i.test(c.label));
    if (otherIdx === -1) cats.push(drugTab);
    else cats.splice(otherIdx, 0, drugTab);
    return [{ id: ALL_TAB, label: "All", count: cats.reduce((n, c) => n + c.count, 0) }, ...cats];
  }, [serviceTilesByCategory, drugTiles]);

  const groups = useMemo((): { title: string; tiles: Tile[]; more?: number }[] => {
    if (normalizedSearch) {
      const matches = (t: Tile) => t.name.toLowerCase().includes(normalizedSearch) || t.sub.toLowerCase().includes(normalizedSearch);
      return [
        ...serviceTilesByCategory.map((c) => ({ title: shortCategory(c.name), tiles: c.tiles.filter(matches) })),
        { title: "Drugs", tiles: drugTiles.filter(matches) },
      ].filter((g) => g.tiles.length > 0);
    }
    if (selectedCategory === DRUGS_TAB) return [{ title: "Drugs", tiles: drugTiles }];
    if (selectedCategory === ALL_TAB) {
      // The most-used tiles sit above these lists, so leave them out here: nothing shows twice.
      const pinned = new Set(mostUsed.map((t) => t.key));
      return [
        ...serviceTilesByCategory.map((c) => ({ title: shortCategory(c.name), tiles: c.tiles.filter((t) => !pinned.has(t.key)) })),
        ...(drugTiles.length
          ? [{ title: "Drugs", tiles: drugTiles.slice(0, ALL_DRUGS_PREVIEW), more: Math.max(0, drugTiles.length - ALL_DRUGS_PREVIEW) }]
          : []),
      ].filter((g) => g.tiles.length > 0);
    }
    return serviceTilesByCategory.filter((c) => c.id === selectedCategory).map((c) => ({ title: shortCategory(c.name), tiles: c.tiles }));
  }, [normalizedSearch, selectedCategory, serviceTilesByCategory, drugTiles, mostUsed]);

  const showMostUsed = !normalizedSearch && selectedCategory === ALL_TAB && mostUsed.length > 0;
  const firstMatch = normalizedSearch ? groups[0]?.tiles[0] : undefined;

  /** How many of each catalogue entry are already in the sale, for the tile badges. */
  const inSale = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) {
      const key = l.drugId ? `d:${l.drugId}` : l.serviceId ? `s:${l.serviceId}` : null;
      if (key) m.set(key, (m.get(key) ?? 0) + l.qty);
    }
    return m;
  }, [lines]);

  function priceLabel(t: Tile) {
    if (t.needsPrice) return <span className="font-semibold text-[var(--scheme-kachma-text)]">Set price</span>;
    if (t.typed) return <span className="font-semibold text-muted-foreground">Type amount</span>;
    return <span className={cn(MONEY, "font-bold text-foreground")}>{formatKobo(t.priceKobo)}</span>;
  }

  function itemLabel(t: Tile, count: number | undefined) {
    const price = t.needsPrice ? "price not set" : t.typed ? "type amount" : formatKobo(t.priceKobo);
    return `${t.name}, ${price}${count ? `, ${count} in sale` : ""}`;
  }

  // --- Totals ----------------------------------------------------------------
  // Every line has a value (what was dispensed). Self-paying, the patient pays all of it.
  // On a scheme the patient pays what the cashier typed and the scheme covers the rest.
  const linePaid = (l: DeskLine) => (onScheme ? patientPaysKobo(l) ?? 0 : lineTotal(l));
  const valueTotal = lines.reduce((sum, l) => sum + lineTotal(l), 0);
  const total = lines.reduce((sum, l) => sum + linePaid(l), 0);
  const coveredKobo = onScheme ? valueTotal - total : 0;
  /** Nothing to pay now (a fully covered dispensing): no payment mode needed. */
  const noPayment = lines.length > 0 && total === 0;
  /** Why a line can't be issued, shown inline under it; null when it's fine. */
  const lineError = (l: DeskLine): string | null => {
    const amount = parseNairaToKobo(l.amount);
    if (amount === null) return l.unitPriceKobo === null ? "Type the amount." : "Enter a valid price.";
    // A typed line must carry a real amount: a ₦0 line never reaches a printed receipt.
    // A priced self-paying line may be discounted, even to ₦0.
    if (l.unitPriceKobo === null && amount <= 0) return "Type the amount.";
    if (!onScheme) return null;
    if (amount <= 0) return "Set the price dispensed: a covered line needs its value to be claimed.";
    const paid = patientPaysKobo(l);
    if (paid === null) return "Enter a valid amount the patient pays.";
    if (paid > lineTotal(l)) return `The patient can't pay more than the line's ${formatKobo(lineTotal(l))} value.`;
    return null;
  };
  const linesValid = lines.length > 0 && lines.every((l) => lineError(l) === null);
  const canIssue =
    Boolean(shift) &&
    payerName.trim().length > 0 &&
    linesValid &&
    (total === 0 || mode !== null) &&
    (mode !== "cheque" || chequeNo.trim().length > 0) &&
    (notRegistered || patient !== null);

  function resetReceipt() {
    setLines([]);
    setNoteOpen({});
    setMode(null);
    setRef("");
    setChequeNo("");
    clearPatient();
    setNotRegistered(false);
    setPriceNotice(null);
  }

  function choosePaymentMode(m: PaymentMode) {
    setMode(m);
    if (m !== "cash") requestAnimationFrame(() => refInputRef.current?.focus());
  }

  /** The sale's lines, as the server reads them. */
  function saleLines() {
    return lines.map((l) => {
      const description = l.description.trim();
      return {
        serviceId: l.serviceId || null,
        qty: l.qty,
        // The value: the server splits it into covered and paid.
        amount: l.amount,
        paid: onScheme ? l.patientPays.trim() || "0" : undefined,
        // Step 33: a drug sold leaves pharmacy stock. (A drug from the offline fallback list has no real id.)
        drugId: l.drugId && !l.drugId.startsWith("fallback-") ? l.drugId : undefined,
        description: l.serviceId === null && description ? `${l.name} (${description})` : description || (l.serviceId === null ? l.name : undefined),
      };
    });
  }

  /**
   * Step 54: no internet (or none reached the server). The sale is printed from
   * this PC with its block number, and sent when the connection returns; the
   * server takes it exactly as printed.
   */
  async function issueOnPc(body: Record<string, unknown> & { receiptNo: number }, paymentMode: PaymentMode) {
    if (!staffId || !shift) return;
    const issuedAt = new Date().toISOString();
    const printed = lines.map((l) => {
      const unit = parseNairaToKobo(l.amount) ?? 0;
      const desc = l.description.trim();
      const lineTotalKobo = unit * l.qty;
      const paidKobo = linePaid(l);
      return {
        description: l.serviceId === null ? (desc ? `${l.name} (${desc})` : l.name) : desc ? `${l.name}: ${desc}` : l.name,
        qty: l.qty,
        unitPriceKobo: unit,
        lineTotalKobo,
        coveredKobo: lineTotalKobo - paidKobo,
        paidKobo,
      };
    });
    const print: ReceiptPrint = {
      receiptNo: body.receiptNo,
      issuedAt,
      payerName: payerName.trim(),
      totalKobo: total,
      scheme:
        saleScheme !== "self_paying"
          ? {
              label: saleScheme === "company" && (schemeOverride?.companyName || patient?.companyName) ? (schemeOverride?.companyName || patient?.companyName)! : SCHEME_LABELS[saleScheme],
              schemeNumber: schemeOverride ? null : patient?.schemeNumber ?? null,
              numberLabel: saleScheme === "company" ? "HMO no." : "enrollee",
            }
          : null,
      paymentMode,
      tellerOrTransferRef: ref.trim() || null,
      chequeNo: chequeNo.trim() || null,
      issuedByName: shift.cashierName,
      lines: printed.map(({ description, qty, lineTotalKobo, coveredKobo }) => ({ description, qty, lineTotalKobo, coveredKobo })),
      copies: 0,
    };
    const record = await queueReceipt(staffId, {
      body: { ...body, offline: { issuedAt, shiftId: shift.id, lines: printed, printCount: 0 } },
      payerName: print.payerName,
      totalKobo: total,
      print,
    });
    setIssued({ id: record.id, receiptNo: formatReceiptNo(body.receiptNo), payer: print.payerName, totalKobo: total, local: record.id });
    setIssuedHtml(null);
    setIssuedFailure(null);
    resetReceipt();
    // The sale is safe on the PC from here: a preview that fails to load must not read as a failed sale.
    offlineReceiptHtml(print, 1)
      .then(setIssuedHtml)
      .catch((err) => {
        console.error("Offline receipt preview failed:", err);
        toast.error(`Receipt Nº ${formatReceiptNo(body.receiptNo)} is saved on this PC, but it can't be shown here. Write it by hand; the record goes online by itself.`, { duration: 15_000 });
      });
  }

  /** Prints a receipt still on this PC; each print is counted, so the second says DUPLICATE. */
  async function printOnPc(id: string) {
    const r = onPc.find((x) => x.id === id);
    if (!r) {
      toast.message("That receipt has gone online: re-print it from the shift's receipts.");
      return;
    }
    const copies = r.payload.print.copies + 1;
    printHtml(await offlineReceiptHtml(r.payload.print, copies));
    await updateRecord(id, (x) =>
      x.type === "receipt"
        ? {
            ...x,
            payload: {
              ...x.payload,
              print: { ...x.payload.print, copies },
              body: { ...x.payload.body, offline: { ...(x.payload.body.offline as object), printCount: copies } },
            },
          }
        : x,
    );
  }

  /** `portionToAccount`: NHIS/KACHMA, the patient's portion goes on their account and nothing is taken now. */
  async function handleIssue(portionToAccount = false) {
    if (!(portionToAccount ? canPortionToAccount : canIssue) || busy || !staffId) return;
    if (portionToAccount && offline) return;
    const finalMode = portionToAccount || total === 0 ? (mode ?? "cash") : mode;
    if (!finalMode) return;
    setBusy(true);
    let receiptNo: number;
    try {
      receiptNo = await takeReceiptNumber(staffId);
    } catch (err) {
      setBusy(false);
      if (err instanceof NoNumbersError) toast.error(err.message, { duration: 15_000 });
      else toast.error("Could not get a receipt number. Nothing was charged; try again.");
      return;
    }
    const body = {
      receiptNo,
      deviceId: deviceId(),
      patientId: notRegistered ? null : patient?.id ?? null,
      payerName: payerName.trim(),
      paymentMode: finalMode,
      tellerOrTransferRef: ref.trim() || undefined,
      chequeNo: chequeNo.trim() || undefined,
      scheme: saleScheme,
      schemeOverrideReason: schemeOverride?.reason,
      schemeCompanyName: schemeOverride?.scheme === "company" ? schemeOverride.companyName : undefined,
      patientPortionToAccount: portionToAccount || undefined,
      lines: saleLines(),
      labRequestId: labRequestId ?? undefined,
    };
    try {
      if (offline) {
        await issueOnPc(body, finalMode);
        return;
      }
      let response: Response;
      try {
        response = await fetch("/api/cashier/receipts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      } catch {
        // No answer: the same number goes in the PC's queue. If the server did record it, sending it again returns that receipt.
        if (portionToAccount) {
          toast.error("No answer from the server. Try again: the receipt number is kept for this sale.");
          return;
        }
        await issueOnPc(body, finalMode);
        return;
      }
      const res = (await response.json().catch(() => ({}))) as {
        receiptId?: string;
        receiptNo?: string;
        onAccountKobo?: number;
        stockWarnings?: string[];
        labRequestPaid?: boolean;
        labRequestNote?: string;
        error?: string;
      };
      if (!response.ok || !res.receiptId || !res.receiptNo) {
        toast.error(res.error ?? "Could not issue the receipt");
        void returnReceiptNumber(staffId, receiptNo, `Sale refused: ${res.error ?? `HTTP ${response.status}`}`);
        return;
      }
      const receiptId = res.receiptId;
      // Negative stock never blocks a sale (the drug was handed over), but it is said loudly.
      for (const w of res.stockWarnings ?? []) toast.warning(w, { duration: 12_000 });
      if (res.labRequestPaid === false) toast.warning(`The lab request is still waiting for payment: ${res.labRequestNote ?? "the receipt doesn't match it"}.`, { duration: 12_000 });
      if (res.onAccountKobo) toast.success(`${formatKobo(res.onAccountKobo)} put on account ${deskAccount?.hospitalNo ?? ""}. No cash taken.`);
      setIssued({ id: receiptId, receiptNo: res.receiptNo, payer: payerName.trim(), totalKobo: portionToAccount ? 0 : total });
      setIssuedHtml(null);
      setIssuedFailure(null);
      resetReceipt();
      // The receipt exactly as it prints (side-effect free: no print is recorded).
      fetch(`/api/cashier/receipts/${receiptId}/pdf?html=1`)
        .then(
          async (r) => (r.ok ? setIssuedHtml(await r.text()) : setIssuedFailure(await describeDocumentFailure(r))),
          async () => setIssuedFailure(await describeDocumentFailure(null)),
        )
        .catch((err) => console.error("Receipt preview failed:", err));
      // The receipt is already issued: a failed refresh must not read as a failed sale.
      refresh().catch((err) => console.error("Refresh after issue failed:", err));
    } catch (err) {
      console.error("Issue failed:", err);
      toast.error("Could not issue the receipt. Nothing was charged; try again.");
    } finally {
      setBusy(false);
    }
  }

  // --- Sponsor accounts (Step 29) ----------------------------------------------
  // A posted sale is owed, not paid: no receipt, no cash, no payment mode.
  // Step 31: only where charges go on the account (Billing, Corporate), or for an admitted patient.
  const postsToAccount = Boolean(patient) && (chargesGoOnAccount(patient!.arrangement) || patient!.admitted);
  const canPostToAccount = !offline && Boolean(shift) && postsToAccount && !notRegistered && !schemeOverride && linesValid && valueTotal > 0;
  // NHIS/KACHMA with a billing balance allowed: what the patient owes may stay on the account.
  const canPortionToAccount =
    !offline &&
    Boolean(shift) &&
    Boolean(patient) &&
    hasPatientPortion(patient!.arrangement) &&
    !schemeOverride &&
    deskAccount?.allowBillingBalance === true &&
    linesValid &&
    total > 0 &&
    payerName.trim().length > 0;

  async function handlePostToAccount() {
    if (!canPostToAccount || busy || !patient) return;
    setBusy(true);
    try {
      const res = await postSaleToAccount({
        patientId: patient.id,
        lines: lines.map((l) => {
          const description = l.description.trim();
          return {
            serviceId: l.serviceId || null,
            qty: l.qty,
            amount: l.amount,
            drugId: l.drugId,
            description: l.serviceId === null && description ? `${l.name} (${description})` : description || (l.serviceId === null ? l.name : undefined),
          };
        }),
      });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`${formatKobo(res.totalKobo)} posted to account ${res.hospitalNo}. No cash taken.`);
      for (const w of res.stockWarnings) toast.warning(w, { duration: 12_000 });
      resetReceipt();
    } catch (err) {
      console.error("Post to account failed:", err);
      toast.error("Could not post to the account. Nothing was posted; try again.");
    } finally {
      setBusy(false);
    }
  }

  function openBilling(accountId: string | null) {
    setBillingAccountId(accountId);
    setView("billing");
  }

  /** A payment taken at the billing desk: the receipt is shown exactly as for a sale. */
  function showPayment(r: PaymentIssued) {
    setIssued(r);
    setIssuedHtml(null);
    fetch(`/api/cashier/receipts/${r.id}/pdf?html=1`)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(setIssuedHtml)
      .catch((err) => console.error("Receipt preview failed:", err));
    refresh().catch((err) => console.error("Refresh after payment failed:", err));
  }

  function openSettle(billId: string) {
    getDeskBill(billId)
      .then((b) => {
        if (!b) return toast.error("That bill no longer exists");
        setSettleForm({ payer: "", mode: null, ref: "", chequeNo: "" });
        setBillToSettle(b);
      })
      .catch((err) => console.error("Bill failed:", err));
  }

  useEffect(() => {
    if (!shift || !settleBillId || settleLinkHandled.current) return;
    settleLinkHandled.current = true;
    openSettle(settleBillId);
  }, [shift, settleBillId]);

  // Step 41: arriving from the dashboard with a folder to take, or to close the shift.
  useEffect(() => {
    if (!shift || deskLinkHandled.current) return;
    if (closeOnOpen) {
      deskLinkHandled.current = true;
      void Promise.resolve().then(openCloseDialog);
      return;
    }
    if (!folderAccountId) return;
    deskLinkHandled.current = true;
    const a = awaitingFolders.find((f) => f.accountId === folderAccountId);
    void Promise.resolve().then(() => (a ? takeFolderFee(a) : toast.error("That folder fee has already been taken")));
  }, [shift, closeOnOpen, folderAccountId, awaitingFolders]);

  const canSettle =
    Boolean(billToSettle) &&
    !billToSettle?.blocker &&
    settleForm.payer.trim().length > 0 &&
    (billToSettle!.dueKobo === 0 || settleForm.mode !== null) &&
    (settleForm.mode !== "cheque" || settleForm.chequeNo.trim().length > 0);

  async function handleSettle() {
    if (!billToSettle || !canSettle || busy || !staffId) return;
    setBusy(true);
    let receiptNo: number;
    try {
      receiptNo = await takeReceiptNumber(staffId);
    } catch (err) {
      setBusy(false);
      toast.error(err instanceof NoNumbersError ? err.message : "Could not get a receipt number. Nothing was taken; try again.");
      return;
    }
    try {
      const res = await settleBill({
        receiptNo,
        deviceId: deviceId(),
        billId: billToSettle.billId,
        payerName: settleForm.payer.trim(),
        paymentMode: settleForm.mode ?? "cash",
        tellerOrTransferRef: settleForm.ref.trim() || undefined,
        chequeNo: settleForm.chequeNo.trim() || undefined,
      });
      if (!res.success) {
        toast.error(res.error);
        void returnReceiptNumber(staffId, receiptNo, `Bill settlement refused: ${res.error}`);
        return;
      }
      setBillToSettle(null);
      if (!res.receiptId || !res.receiptNo) {
        void returnReceiptNumber(staffId, receiptNo, `Bill ${billToSettle.billNo} settled with nothing left to pay`);
        toast.success(`Bill ${billToSettle.billNo} settled: nothing left to pay. ${billToSettle.patientName} is discharged.`);
        return;
      }
      toast.success(`Bill ${billToSettle.billNo} settled. ${billToSettle.patientName} is discharged.`);
      setIssued({ id: res.receiptId, receiptNo: res.receiptNo, payer: settleForm.payer.trim(), totalKobo: res.paidKobo });
      setIssuedHtml(null);
      fetch(`/api/cashier/receipts/${res.receiptId}/pdf?html=1`)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then(setIssuedHtml)
        .catch((err) => console.error("Receipt preview failed:", err));
      refresh().catch((err) => console.error("Refresh after settlement failed:", err));
    } catch (err) {
      console.error("Settle failed:", err);
      toast.error("Could not settle the bill. Nothing was taken; try again.");
      // If it did reach the server, the number is a receipt now and the server keeps it.
      void returnReceiptNumber(staffId, receiptNo, "No answer while settling a bill");
    } finally {
      setBusy(false);
    }
  }

  function closeIssued() {
    setIssued(null);
    setIssuedHtml(null);
    resetReceipt();
  }

  // --- Keyboard --------------------------------------------------------------
  // Re-bound every render so the handler always sees the current sale.
  useEffect(() => {
    if (!shift) return;
    function onKey(e: KeyboardEvent) {
      // Open dialogs (receipt, close shift, shift receipts) own their keys; Radix closes them on Esc.
      if (issued || closing || receiptsDialogOpen || overrideOpen || billToSettle || view === "billing") return;
      const el = document.activeElement;
      const typing = isTyping(el);
      if (e.key === "F9") {
        e.preventDefault();
        void handleIssue();
        return;
      }
      if (e.key === "Escape") {
        if (typing) el.blur();
        else resetReceipt();
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        itemSearchRef.current?.focus();
      } else if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        (patientSearchRef.current ?? patientClearRef.current)?.focus();
      } else if (e.key >= "1" && e.key <= "4" && !noPayment) {
        e.preventDefault();
        choosePaymentMode(PAYMENT_MODES[Number(e.key) - 1]);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function handleStart() {
    setBusy(true);
    try {
      const res = await startShift(cashierName, openingFloat.trim() || "0");
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      setShift(res.shift);
      setReceipts(await listShiftReceipts(res.shift.id));
      setCashierName("");
      setOpeningFloat("");
    } finally {
      setBusy(false);
    }
  }

  async function openCloseDialog() {
    // Step 54: the shift report must include every receipt; the ones on this PC haven't arrived yet.
    if (onPc.length) {
      toast.error(`${onPc.length} receipt${onPc.length === 1 ? " is" : "s are"} still on this PC. Close the shift once ${onPc.length === 1 ? "it has" : "they have"} gone online.`);
      return;
    }
    setClosing(true);
    setCloseSummary(null);
    setCounted("");
    setCloseNote("");
    try {
      setCloseSummary(await getCloseSummary());
    } catch (err) {
      console.error("Close summary failed:", err);
      toast.error("Could not load the shift totals");
      setClosing(false);
    }
  }

  const countedKobo = counted.trim() ? parseNairaToKobo(counted) : null;
  const variance = closeSummary && countedKobo !== null ? countedKobo - closeSummary.cash.expectedCashKobo : null;
  const canClose = countedKobo !== null && (variance === 0 || closeNote.trim().length > 0);

  async function handleClose() {
    if (!canClose) return;
    setBusy(true);
    try {
      const res = await closeShift({ counted, note: closeNote });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success("Shift closed");
      router.push(`/cashier/reports/${res.shiftId}`);
    } catch (err) {
      console.error("Close failed:", err);
      toast.error("Could not close the shift");
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------
  // No open shift: only Start shift (plus the report of the shift just closed).
  // ---------------------------------------------------------------------------
  if (!shift) {
    return (
      <div className="mx-auto flex max-w-sm flex-col items-center gap-5 py-10 text-center">
        <div>
          <p className="text-lg font-bold text-foreground">Who&apos;s on shift?</p>
          <p className="mt-1 text-sm text-muted-foreground">Type your name and start a shift to begin issuing receipts. The time is recorded automatically.</p>
        </div>
        <div className="w-full space-y-1 text-left">
          <Label htmlFor="cashier-name">Your name</Label>
          <Input id="cashier-name" className="h-14 text-lg" autoComplete="off" placeholder="e.g. Amaka Obi" value={cashierName} onChange={(e) => setCashierName(e.target.value)} />
        </div>
        <div className="w-full space-y-1 text-left">
          <Label htmlFor="float">Opening float: cash already in the drawer</Label>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">₦</span>
            <Input id="float" className="h-14 pl-7 text-lg" inputMode="decimal" placeholder="0" value={openingFloat} onChange={(e) => setOpeningFloat(e.target.value)} />
          </div>
        </div>
        <Button type="button" onClick={handleStart} disabled={busy || offline || cashierName.trim().length < 2 || (openingFloat.trim() !== "" && parseNairaToKobo(openingFloat) === null)} className="h-16 w-full gap-2 bg-brand-green text-lg font-bold text-white hover:bg-emerald-700">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Clock className="h-5 w-5" />} Start shift
        </Button>
        {offline ? <p className="text-sm text-[#8A5A00]">No internet: a shift starts on the server. Start it when the connection returns.</p> : null}
        <Link href="/cashier/reports" className="flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground">
          <History className="h-4 w-4" /> Past shift reports
        </Link>
      </div>
    );
  }

  const barButton =
    "flex h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-md border border-white/20 px-3 text-xs font-semibold text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:text-white/40 disabled:hover:bg-transparent";

  const topBar = (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="flex min-w-0 items-center">
        <BarField label="On shift" className="hidden min-[1080px]:flex">
          <span className="flex items-center gap-1.5 capitalize" title={shift.cashierName}>
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            {shift.cashierName}
          </span>
        </BarField>
        <BarField label="Open since" className="hidden lg:flex">
          {time(shift.openedAt)}
        </BarField>
        <button
          type="button"
          onClick={() => setReceiptsDialogOpen(true)}
          className="flex h-[44px] min-w-0 flex-col justify-center border-l border-white/15 px-3 text-left hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          title="View, re-print or void this shift's receipts"
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-white/60">Receipts</span>
          <span className="text-sm font-bold leading-tight underline decoration-white/30 underline-offset-2">
            {shift.receiptCount}
            {shift.voidedCount ? <span className="ml-1 text-[11px] font-semibold text-white/70">· {shift.voidedCount} void</span> : null}
          </span>
        </button>
        <BarField label="Taken">
          <span className={cn(MONEY, "text-base")}>{formatKobo(shift.totalKobo)}</span>
        </BarField>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <button
          type="button"
          className={cn(barButton, view === "billing" && "bg-white/15")}
          onClick={() => (view === "billing" ? setView("sale") : openBilling(billingAccountId))}
          aria-pressed={view === "billing"}
          disabled={offline && view !== "billing"}
          title={view === "billing" ? "Back to the sale" : offline ? NEEDS_INTERNET : "Take payments against accounts"}
        >
          {view === "billing" ? <Receipt className="h-4 w-4" /> : <Wallet className="h-4 w-4" />}
          <span className="hidden sm:inline">{view === "billing" ? "Sale" : "Billing desk"}</span>
        </button>
        <Link href="/cashier/reports" className={barButton} aria-label="Past shifts">
          <History className="h-4 w-4" /> <span className="hidden lg:inline">Past shifts</span>
        </Link>
        <button
          type="button"
          className={barButton}
          onClick={openCloseDialog}
          aria-label="Close shift"
          disabled={offline}
          title={offline ? "Needs the internet: the shift's report is made on the server." : undefined}
        >
          <Lock className="h-4 w-4" /> <span className="hidden sm:inline">Close shift</span>
        </button>
      </div>
    </div>
  );

  const payerLabel = payerName.trim() || (notRegistered ? "Walk-in" : "No patient yet");
  const refLabel = mode === "cheque" ? "Cheque number" : mode === "pos" ? "POS reference" : "Teller / transfer ref";

  const issueBlocker = !notRegistered && !patient
    ? "Pick a patient (P), or tick Walk-in."
    : !payerName.trim()
      ? "Enter who the money was received from."
      : !linesValid
        ? "Fix the item marked in red."
        : total > 0 && !mode
          ? "Choose a payment mode (1–4)."
          : "Enter the cheque number.";

  return (
    <>
      {barSlot ? createPortal(topBar, barSlot) : null}

      {view === "billing" ? (
        <BillingDesk key={billingAccountId ?? "none"} initialAccountId={billingAccountId} onPaid={showPayment} />
      ) : (
      <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-2 sm:gap-3 min-[1080px]:grid-cols-[minmax(0,1fr)_400px] min-[1080px]:grid-rows-[minmax(0,1fr)]">
        {/* CATALOGUE */}
        <section aria-label="Services and drugs" className="flex min-h-0 flex-col gap-1.5 rounded-xl border border-border bg-card p-2 shadow-2xs">
          {shift.stale && !staleDismissed ? (
            <Notice onDismiss={() => setStaleDismissed(true)}>
              This shift has been open over {STALE_SHIFT_HOURS} hours and has been flagged to management. Close it if your shift has ended.
            </Notice>
          ) : null}
          {priceNotice ? <Notice onDismiss={() => setPriceNotice(null)}>{priceNotice}</Notice> : null}
          {offline || onPc.length ? <OfflineStrip offline={offline} onPc={onPc} left={staffId ? remainingNumbers(staffId) : 0} /> : null}

          {/* Step 37: registrations from reception waiting for their folder fee. */}
          {!patient && awaitingFolders.length > 0 ? (
            <div className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2" aria-label="Awaiting folder payment">
              <p className="px-1 pb-1 text-[11px] font-black uppercase tracking-wide text-amber-800 dark:text-amber-300">
                Awaiting folder payment ({awaitingFolders.length})
              </p>
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto">
                {awaitingFolders.map((a) => (
                  <li key={a.accountId} className="flex items-center gap-2 rounded-md bg-background/70 px-2 py-1 text-xs">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold text-foreground">{a.patientName}</span>{" "}
                      <span className="font-mono text-muted-foreground">{a.hospitalNo}</span>
                    </span>
                    <span className="shrink-0 text-muted-foreground">{a.folder ? `${a.folder.name} · ${formatKobo(a.folder.priceKobo)}` : "No folder type"}</span>
                    <Button type="button" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={!a.patient} onClick={() => takeFolderFee(a)}>
                      Take fee
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Step 60: the lab's requests for cash patients, at the prices frozen when the lab sent them. */}
          {!patient && awaitingLab.length > 0 ? (
            <div className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2" aria-label="Laboratory: awaiting payment">
              <p className="px-1 pb-1 text-[11px] font-black uppercase tracking-wide text-amber-800 dark:text-amber-300">Laboratory: awaiting payment ({awaitingLab.length})</p>
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto">
                {awaitingLab.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 rounded-md bg-background/70 px-2 py-1 text-xs">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold text-foreground">{a.patientName}</span> <span className="font-mono text-muted-foreground">{a.hospitalNo}</span>
                    </span>
                    <span className="shrink-0 text-muted-foreground" title={a.tests.map((t) => t.name).join(", ")}>
                      Laboratory — {a.tests.length} test{a.tests.length === 1 ? "" : "s"}, {formatKoboFixed(a.totalKobo)}
                    </span>
                    <Button type="button" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={!a.patient} onClick={() => takeLabPayment(a)}>
                      Take payment
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Step 41: stays the cashier bills. Prepared, printed and settled here; the cashier no longer opens /admissions. */}
          {!patient && discharges.length > 0 ? (
            <div className="shrink-0 rounded-lg border border-border bg-muted/30 p-2" aria-label="Discharge bills">
              <p className="px-1 pb-1 text-[11px] font-black uppercase tracking-wide text-muted-foreground">On the ward: discharge bills ({discharges.length})</p>
              <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto">
                {discharges.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 rounded-md bg-background/70 px-2 py-1 text-xs">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold text-foreground">{a.patientName}</span>{" "}
                      <span className="text-muted-foreground">
                        {a.ward}
                        {a.bed ? ` · ${a.bed}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {a.bill ? `Bill Nº ${a.bill.billNo} · ${a.bill.stale ? "charges changed" : BILL_STATUS[a.bill.status].toLowerCase()}` : "No bill yet"}
                    </span>
                    {a.bill ? (
                      <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => openBill(a.bill!.id)}>
                        Print
                      </Button>
                    ) : null}
                    {!a.bill || a.bill.stale || a.bill.status !== "settled" ? (
                      <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => setPrepareFor(a)} disabled={offline} title={offline ? NEEDS_INTERNET : undefined}>
                        {a.bill ? "Revise" : "Prepare bill"}
                      </Button>
                    ) : null}
                    {a.bill?.status === "approved" && !a.bill.stale ? (
                      <Button type="button" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => openSettle(a.bill!.id)} disabled={offline} title={offline ? NEEDS_INTERNET : undefined}>
                        Settle
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <PrepareDialog
                admission={prepareFor}
                onClose={() => setPrepareFor(null)}
                onPrepared={(billId) => {
                  setPrepareFor(null);
                  openBill(billId);
                  getDeskDischarges().then(setDischarges).catch((err) => console.error("Discharges failed:", err));
                }}
              />
            </div>
          ) : null}

          {/* Context row: patient + scheme */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              {patient ? (
                <div className="flex h-[44px] items-center gap-2 rounded-lg border border-[var(--patient-line)] bg-[var(--patient-tint)] pl-3 text-[var(--patient-text)]">
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="flex min-w-0 items-center gap-1.5 text-sm font-bold">
                      <span className="truncate">{patient.firstNames} {patient.surname}</span>
                      <SchemeChip scheme={patient.scheme} arrangement={patient.arrangement} companyName={patient.companyName} schemeValidTo={patient.schemeValidTo} className="shrink-0" />
                    </p>
                    <p className="truncate text-[11px] font-medium">
                      <span className="font-mono">{patient.hospitalNumber}</span>
                      {patient.dob ? ` · DOB ${patient.dob}` : ""}
                      {patient.sex ? ` · ${patient.sex}` : ""}
                      {deskAccount ? (
                        <>
                          {" · "}
                          <Link href={`/accounts/${deskAccount.id}`} className="underline underline-offset-2 hover:no-underline">
                            {deskAccount.holderPatientId === patient.id ? "own account" : `billed to ${deskAccount.holderName}`}
                          </Link>
                          {deskAccount.balanceKobo !== 0 ? (
                            <span className={cn(MONEY, "font-bold")}>
                              {" "}({formatKobo(Math.abs(deskAccount.balanceKobo))} {deskAccount.balanceKobo > 0 ? "owing" : "in credit"})
                            </span>
                          ) : null}
                        </>
                      ) : null}
                    </p>
                  </div>
                  {deskAccount ? (
                    <button
                      type="button"
                      onClick={() => openBilling(deskAccount.id)}
                      disabled={offline}
                      className="flex h-[44px] shrink-0 items-center gap-1 px-2 text-xs font-semibold underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-[#A7AFAB] disabled:no-underline"
                      title={offline ? NEEDS_INTERNET : "Take a payment against this patient's account (billing desk)"}
                    >
                      <Wallet className="h-3.5 w-3.5" aria-hidden /> Pay in
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    aria-expanded={showHistory}
                    className="h-[44px] shrink-0 px-2 text-xs font-semibold underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    History{history ? ` (${history.length})` : ""}
                  </button>
                  <button
                    ref={patientClearRef}
                    type="button"
                    onClick={() => {
                      clearPatient();
                      requestAnimationFrame(() => patientSearchRef.current?.focus());
                    }}
                    className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-r-lg hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Clear patient"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : notRegistered ? (
                <div className="flex h-[44px] items-center gap-2 rounded-lg border border-border bg-muted pl-3 text-sm font-semibold text-foreground">
                  <span className="truncate">Walk-in (not registered)</span>
                  <SchemeChip scheme="self_paying" className="shrink-0" />
                  <span className="flex-1" />
                  <button
                    ref={patientClearRef}
                    type="button"
                    onClick={() => {
                      setNotRegistered(false);
                      clearPatient();
                      requestAnimationFrame(() => patientSearchRef.current?.focus());
                    }}
                    className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-r-lg hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Cancel walk-in"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <>
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={patientSearchRef}
                    className="h-[44px] bg-background pl-9 pr-10 text-sm"
                    placeholder="Patient name or hospital number"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      if (e.target.value.trim().length >= 2) setSearching(true);
                      else setResults([]);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && results[0]) {
                        e.preventDefault();
                        pickPatient(results[0]);
                        itemSearchRef.current?.focus();
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        document.querySelector<HTMLButtonElement>("[data-patient-result]")?.focus();
                      } else if (e.key === "Escape") {
                        setQuery("");
                        setResults([]);
                      }
                    }}
                    aria-label="Search patients"
                    autoComplete="off"
                  />
                  <Kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 max-[759px]:hidden">P</Kbd>
                  {query.trim().length >= 2 ? (
                    <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
                      {searching && results.length === 0 ? (
                        <li className="px-3 py-3 text-xs text-muted-foreground">Searching…</li>
                      ) : results.length === 0 ? (
                        <li className="px-3 py-3 text-xs text-muted-foreground">No patient found. Tick &quot;Walk-in&quot; for an unregistered patient.</li>
                      ) : (
                        results.map((p) => (
                          <li key={p.id}>
                            <button
                              type="button"
                              data-patient-result
                              className="flex min-h-[48px] w-full flex-col justify-center px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              onClick={() => {
                                pickPatient(p);
                                itemSearchRef.current?.focus();
                              }}
                              onKeyDown={(e) => {
                                const li = e.currentTarget.parentElement;
                                const sib = e.key === "ArrowDown" ? li?.nextElementSibling : e.key === "ArrowUp" ? li?.previousElementSibling : null;
                                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                                  e.preventDefault();
                                  (sib?.querySelector("button") ?? (e.key === "ArrowUp" ? patientSearchRef.current : null))?.focus();
                                }
                              }}
                            >
                              <span className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-foreground">
                                  {p.firstNames} {p.surname}
                                </span>
                                <SchemeChip scheme={p.scheme} companyName={p.companyName} schemeValidTo={p.schemeValidTo} />
                              </span>
                              <span className="text-xs text-muted-foreground">
                                <span className="font-mono">{p.hospitalNumber}</span> · DOB: {p.dob || "—"} · {p.sex || "—"}
                              </span>
                            </button>
                          </li>
                        ))
                      )}
                    </ul>
                  ) : null}
                </>
              )}
              {patient && showHistory ? (
                <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-popover p-2 text-xs shadow-lg">
                  {history === null ? (
                    <p className="py-1 text-muted-foreground">Loading…</p>
                  ) : history.length === 0 ? (
                    <p className="py-1 text-muted-foreground">No earlier receipts.</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {history.map((h) => (
                        <li key={h.id} className="flex justify-between gap-2 px-1 py-1.5">
                          <span className="font-mono">Nº {h.receiptNo}</span>
                          <span>{new Date(h.issuedAt).toLocaleDateString("en-GB")}</span>
                          <span className={h.status === "voided" ? "line-through text-muted-foreground" : "font-bold"}>{formatKobo(h.totalKobo)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>

            {!patient && !notRegistered ? (
              <label className="flex h-[44px] cursor-pointer items-center gap-2 rounded-lg px-2 text-sm font-medium text-foreground hover:bg-muted">
                <Checkbox
                  checked={notRegistered}
                  onCheckedChange={(c) => {
                    setNotRegistered(c === true);
                    clearPatient();
                    // The checkbox unmounts once ticked; carry focus on to the payer's name.
                    if (c === true) requestAnimationFrame(() => payerInputRef.current?.focus());
                  }}
                />
                Walk-in
              </label>
            ) : null}

            {patient || notRegistered ? (
              <div className="flex min-h-[44px] items-center gap-2 text-sm">
                {schemeOverride ? (
                  <>
                    <span className="font-semibold text-foreground">This sale:</span>
                    <SchemeChip scheme={schemeOverride.scheme} companyName={schemeOverride.companyName} />
                    <span className="text-xs text-muted-foreground">(record: {SCHEME_LABELS[recordedScheme]})</span>
                    <button
                      type="button"
                      onClick={() => setSchemeOverride(null)}
                      className="h-[44px] px-1 text-xs font-semibold underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Undo
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={openOverride}
                    className="h-[44px] px-1 text-xs font-semibold text-muted-foreground underline underline-offset-2 hover:text-foreground hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Change for this sale
                  </button>
                )}
              </div>
            ) : null}
          </div>

          {/* Item search + category chips + Custom, on one row */}
          <div className="flex shrink-0 items-center gap-2 max-[759px]:flex-wrap">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={itemSearchRef}
                className="h-[38px] bg-background pl-9 pr-10 text-sm"
                placeholder="Search services and drugs"
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && firstMatch) {
                    e.preventDefault();
                    addTile(firstMatch);
                    setItemSearch("");
                  }
                }}
                aria-label="Search services and drugs"
                autoComplete="off"
              />
              {itemSearch ? (
                <button
                  type="button"
                  onClick={() => {
                    setItemSearch("");
                    itemSearchRef.current?.focus();
                  }}
                  className="absolute right-0 top-1/2 flex h-[38px] w-[38px] -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Clear search"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : (
                <Kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 max-[759px]:hidden">/</Kbd>
              )}
            </div>
            <div className="-my-1 flex min-w-0 gap-1 overflow-x-auto py-1 scrollbar-none max-[759px]:order-last max-[759px]:w-full">
              {tabs.map((t) => {
                const active = !normalizedSearch && selectedCategory === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedCategory(t.id);
                      setItemSearch("");
                    }}
                    className={cn(
                      "flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active ? "border-brand-green bg-brand-green text-white" : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    {t.label}
                    <span className={cn("text-[11px] font-medium tabular-nums", active ? "text-white/75" : "text-muted-foreground")}>{t.count}</span>
                  </button>
                );
              })}
            </div>
            <Button type="button" variant="outline" className="h-[38px] shrink-0 gap-1 px-3 text-sm font-semibold" onClick={() => addCustomItem("Custom Payment")}>
              <Plus className="h-4 w-4" /> Custom
            </Button>
          </div>

          {/* The catalogue: the only thing on the page that scrolls */}
          <div className="-mr-1 min-h-0 flex-1 overflow-y-auto pr-1">
            {showMostUsed ? (
              <div className="pb-2">
                <h3 className={SECTION_HEADING}>Most used</h3>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2">
                  {mostUsed.map((t) => {
                    const count = inSale.get(t.key);
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => addTile(t)}
                        disabled={t.needsPrice && Boolean(t.service)}
                        title={t.needsPrice && t.service ? "No price yet. A super admin sets it on the price list." : undefined}
                        aria-label={itemLabel(t, count)}
                        className={cn(
                          "relative flex min-h-[66px] flex-col justify-center gap-1 rounded-lg border bg-background px-2.5 py-2 text-left transition-colors hover:bg-brand-green/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-brand-green/15",
                          count ? "border-brand-green/60" : "border-border hover:border-brand-green/60",
                          t.needsPrice && "bg-muted/60",
                            "disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:hover:bg-[#E3E6E4] disabled:**:text-[#A7AFAB]!",
                        )}
                      >
                        <span className={cn("flex min-w-0 items-center gap-1.5", count ? "pr-6" : "")}>
                          {t.folderColour ? <Swatch colour={t.folderColour} /> : null}
                          <span className="truncate text-[13px] font-semibold leading-tight text-foreground">{t.name}</span>
                        </span>
                        <span className="text-xs">{priceLabel(t)}</span>
                        {count ? (
                          <span className="absolute right-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-green px-1 font-mono text-[11px] font-bold text-white" aria-hidden>
                            {count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {groups.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <p>Nothing matches &quot;{itemSearch}&quot;.</p>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-2 h-[44px]"
                  onClick={() => {
                    addCustomItem(itemSearch.trim());
                    setItemSearch("");
                  }}
                >
                  <Plus className="mr-1 h-4 w-4" /> Charge &quot;{itemSearch.trim()}&quot; as a custom item
                </Button>
              </div>
            ) : (
              groups.map((g) => (
                <div key={g.title} className="pb-2">
                  <h3 className={cn(SECTION_HEADING, "sticky top-0 z-10 flex items-center justify-between bg-card")}>
                    {g.title}
                    {g.more ? (
                      <button
                        type="button"
                        onClick={() => setSelectedCategory(DRUGS_TAB)}
                        className="-my-3 flex h-[44px] items-center rounded px-2 normal-case tracking-normal text-brand-green hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-emerald-400"
                      >
                        All {drugTiles.length} drugs &rarr;
                      </button>
                    ) : null}
                  </h3>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-x-[18px]">
                    {g.tiles.map((t) => {
                      const count = inSale.get(t.key);
                      return (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => addTile(t)}
                          disabled={t.needsPrice && Boolean(t.service)}
                          title={t.needsPrice && t.service ? "No price yet. A super admin sets it on the price list." : undefined}
                          aria-label={itemLabel(t, count)}
                          className={cn(
                            "relative flex min-h-[44px] min-w-0 items-center gap-2 border-b border-border px-2 py-1.5 text-left text-sm transition-colors hover:bg-brand-green/10 focus-visible:z-[5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-brand-green/15",
                            t.needsPrice && "bg-muted/60",
                            "disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:hover:bg-[#E3E6E4] disabled:**:text-[#A7AFAB]!",
                          )}
                        >
                          {count ? <span className="absolute inset-y-0 left-0 w-[3px] bg-brand-green" aria-hidden /> : null}
                          {t.folderColour ? <Swatch colour={t.folderColour} /> : null}
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{t.name}</span>
                          {t.detail ? <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground">{t.detail}</span> : null}
                          {count ? <span className="shrink-0 font-mono text-xs font-bold text-brand-green dark:text-emerald-400">×{count}</span> : null}
                          <span className="min-w-[62px] shrink-0 text-right text-[13px]">{priceLabel(t)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* SALE */}
        <aside
          aria-label="This sale"
          className="flex min-h-0 flex-col rounded-xl border border-border bg-card shadow-2xs max-[1079px]:max-h-[46vh] max-[1079px]:overflow-y-auto"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border py-1 pl-3 pr-1 min-[760px]:pl-4">
            <h2 className="text-sm font-bold text-foreground">This sale</h2>
            <span className="ml-auto truncate text-sm font-semibold text-muted-foreground" title={payerLabel}>
              {payerLabel}
            </span>
            {lines.length > 0 ? (
              <button
                type="button"
                onClick={resetReceipt}
                className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Clear sale (Esc)"
                title="Clear sale (Esc)"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ) : (
              <span className="h-[44px]" aria-hidden />
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-3 min-[760px]:px-4 max-[1079px]:min-h-24">
            {lines.length === 0 ? (
              <p className="py-4 text-sm text-muted-foreground">Tap a service, or press / to search.</p>
            ) : (
              <ul className="divide-y divide-border">
                {lines.map((l) => {
                  const typed = l.unitPriceKobo === null;
                  const err = lineError(l);
                  const value = lineTotal(l);
                  const paid = linePaid(l);
                  const freeItem = l.serviceId === null && l.drugId === null;
                  const showNote = typed || noteOpen[l.key];
                  return (
                    <li key={l.key} className="py-2">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 text-sm font-semibold leading-tight text-foreground">
                          {l.name}
                          {l.drugId && l.description ? <span className="ml-1 text-xs font-normal text-muted-foreground">{l.description}</span> : null}
                        </p>
                        <span className={cn(MONEY, "shrink-0 pt-0.5 text-sm font-bold text-foreground")}>
                          {onScheme ? (
                            <>
                              <span className="mr-1.5 text-xs font-semibold text-muted-foreground">value {formatKobo(value)}</span>
                              {formatKobo(paid)}
                            </>
                          ) : (
                            formatKobo(value)
                          )}
                        </span>
                      </div>

                      {showNote ? (
                        <div className={cn("mt-1.5 gap-2", typed ? "grid grid-cols-[1fr_104px]" : "flex")}>
                          <Input
                            className="h-[44px] min-w-0 flex-1 text-sm"
                            placeholder={typed ? "What is this payment for?" : "Note on the receipt (optional)"}
                            value={l.description}
                            onChange={(e) => updateLine(l.key, { description: e.target.value })}
                            aria-label={`Note for ${l.name}`}
                          />
                          {typed ? (
                            <div className="relative">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-semibold text-muted-foreground">₦</span>
                              <Input
                                className={cn(MONEY, "h-[44px] pl-6 text-sm font-semibold")}
                                inputMode="decimal"
                                placeholder={onScheme ? "Value" : "Amount"}
                                value={l.amount}
                                onChange={(e) => updateLine(l.key, { amount: e.target.value })}
                                aria-label={onScheme ? `Value of ${l.name}` : `Amount for ${l.name}`}
                              />
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="mt-1 flex items-center gap-1">
                        {/* A custom amount is typed, not multiplied: no quantity. */}
                        {!freeItem ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-[44px] w-[44px]"
                              disabled={l.qty <= 1}
                              onClick={() => updateLine(l.key, { qty: l.qty - 1 })}
                              aria-label={`Decrease quantity of ${l.name}`}
                            >
                              <Minus className="h-4 w-4" />
                            </Button>
                            <span className="w-8 text-center font-mono text-sm font-bold" aria-label="Quantity">
                              {l.qty}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-[44px] w-[44px]"
                              disabled={l.qty >= 999}
                              onClick={() => updateLine(l.key, { qty: l.qty + 1 })}
                              aria-label={`Increase quantity of ${l.name}`}
                            >
                              <Plus className="h-4 w-4" />
                            </Button>
                          </>
                        ) : null}
                        {!typed ? (
                          <>
                            <span className="ml-1 font-mono text-xs text-muted-foreground">@</span>
                            <div className="relative w-24 shrink-0">
                              <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted-foreground">₦</span>
                              <Input
                                className={cn(MONEY, "h-[44px] pl-5 pr-1 text-sm font-semibold")}
                                inputMode="decimal"
                                placeholder="Price"
                                value={l.amount}
                                onChange={(e) => updateLine(l.key, { amount: e.target.value })}
                                aria-label={`Price for each ${l.name}`}
                              />
                            </div>
                            {parseNairaToKobo(l.amount) !== l.unitPriceKobo ? (
                              <span className={cn(MONEY, "truncate text-xs text-muted-foreground line-through")} title="List price">
                                {formatKobo(l.unitPriceKobo ?? 0)}
                              </span>
                            ) : null}
                          </>
                        ) : null}
                        <span className="flex-1" />
                        {!typed ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-[44px] w-[44px] text-muted-foreground"
                            aria-pressed={Boolean(noteOpen[l.key])}
                            onClick={() => setNoteOpen((prev) => ({ ...prev, [l.key]: !prev[l.key] }))}
                            aria-label={`Note for ${l.name}`}
                            title="Add a note"
                          >
                            <StickyNote className="h-4 w-4" />
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-[44px] px-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 hover:text-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/30"
                          onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                          aria-label={`Remove ${l.name}`}
                        >
                          Remove
                        </Button>
                      </div>

                      {onScheme ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <label className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-foreground">Patient pays</span>
                            <span className="relative w-28 shrink-0">
                              <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted-foreground">₦</span>
                              <Input
                                className={cn(MONEY, "h-[44px] pl-5 pr-1 text-sm font-semibold", err ? "border-rose-500 focus-visible:ring-rose-500" : "")}
                                inputMode="decimal"
                                placeholder="0"
                                value={l.patientPays}
                                onChange={(e) => updateLine(l.key, { patientPays: e.target.value })}
                                aria-label={`Amount the patient pays for ${l.name}`}
                                aria-invalid={Boolean(err)}
                              />
                            </span>
                          </label>
                          <span className={cn(MONEY, "text-xs text-muted-foreground")}>
                            value {formatKobo(value)} · scheme {formatKobo(Math.max(0, value - paid))} · patient {formatKobo(paid)}
                          </span>
                        </div>
                      ) : null}
                      {err ? (
                        <p role="alert" className="mt-1 text-xs font-semibold text-rose-700 dark:text-rose-400">
                          {err}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="shrink-0 space-y-2 border-t border-border p-3 min-[760px]:px-4">
            {patient || notRegistered ? (
              <label className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-xs font-semibold text-muted-foreground">Received from</span>
                <Input
                  ref={payerInputRef}
                  className="h-[44px] text-sm"
                  value={payerName}
                  onChange={(e) => setPayerName(e.target.value)}
                  placeholder={notRegistered ? "Full name of the person paying" : undefined}
                />
              </label>
            ) : null}

            <div className="space-y-0.5">
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>Value of items</span>
                <span className={MONEY}>{formatKobo(valueTotal)}</span>
              </div>
              {onScheme ? (
                <div className="flex justify-between text-sm text-[var(--covered-text)]">
                  <span className="font-semibold">Covered by {saleSchemeLabel}</span>
                  <span className={cn(MONEY, "font-semibold")}>{formatKobo(coveredKobo)}</span>
                </div>
              ) : null}
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-bold uppercase text-foreground">To pay now</span>
                <span className={cn(MONEY, "text-[32px] font-black leading-none text-foreground")} aria-live="polite">
                  {formatKobo(total)}
                </span>
              </div>
            </div>

            {noPayment ? (
              <p className="flex min-h-[48px] items-center rounded-lg border border-[var(--patient-line)] bg-[var(--patient-tint)] px-3 text-sm font-semibold text-[var(--patient-text)]">
                {onScheme
                  ? `Fully covered by ${saleSchemeLabel}: nothing to pay. Type what the patient pays on a line if they pay part.`
                  : "Nothing to pay on this sale."}
              </p>
            ) : (
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Payment mode">
              {PAYMENT_MODES.map((m, i) => {
                const Icon = MODE_ICONS[m];
                return (
                  <Button
                    key={m}
                    type="button"
                    variant={mode === m ? "default" : "outline"}
                    className="relative h-[48px] flex-col gap-0 px-1 text-sm font-bold"
                    onClick={() => choosePaymentMode(m)}
                    aria-pressed={mode === m}
                    aria-keyshortcuts={String(i + 1)}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                    {PAYMENT_MODE_LABELS[m]}
                    <span className={cn("absolute right-1 top-0.5 font-mono text-[10px] font-semibold", mode === m ? "text-white/80" : "text-muted-foreground")} aria-hidden>
                      {i + 1}
                    </span>
                  </Button>
                );
              })}
            </div>
            )}

            {!noPayment && mode && mode !== "cash" ? (
              <label className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-xs font-semibold text-muted-foreground">{refLabel}</span>
                <Input
                  ref={refInputRef}
                  className="h-[44px] text-sm"
                  value={mode === "cheque" ? chequeNo : ref}
                  onChange={(e) => (mode === "cheque" ? setChequeNo(e.target.value) : setRef(e.target.value))}
                  placeholder={mode === "cheque" ? "Required" : "Optional"}
                />
              </label>
            ) : null}

            <Button
              type="button"
              disabled={!canIssue || busy}
              onClick={() => handleIssue()}
              aria-keyshortcuts="F9"
              className="relative h-[54px] w-full gap-2 bg-brand-green text-lg font-bold text-white hover:bg-emerald-700"
            >
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />}{" "}
              {noPayment ? "Issue ₦0 receipt" : "Issue receipt"}
              <span className="absolute right-3 font-mono text-[11px] font-semibold text-white/80 max-[759px]:hidden" aria-hidden>
                F9
              </span>
            </Button>
            {lines.length > 0 && !canIssue && !busy ? <p className="text-center text-xs text-muted-foreground">{issueBlocker}</p> : null}
            {patient && !notRegistered && postsToAccount ? (
              <Button
                type="button"
                variant="outline"
                disabled={!canPostToAccount || busy}
                onClick={handlePostToAccount}
                className="h-[44px] w-full gap-2 text-sm font-bold"
                title={offline ? NEEDS_INTERNET : "Put this sale on the patient's account, to be settled later. No cash."}
              >
                <BookUser className="h-4 w-4" aria-hidden /> Post to account{deskAccount ? ` ${deskAccount.hospitalNo}` : ""} (no cash)
              </Button>
            ) : null}
            {patient && !notRegistered && hasPatientPortion(patient.arrangement) && deskAccount?.allowBillingBalance ? (
              <Button
                type="button"
                variant="outline"
                disabled={!canPortionToAccount || busy}
                onClick={() => handleIssue(true)}
                className="h-[44px] w-full gap-2 text-sm font-bold"
                title={offline ? NEEDS_INTERNET : "Issue the scheme's receipt for the claim, and put what the patient owes on their account instead of taking it now"}
              >
                <BookUser className="h-4 w-4" aria-hidden /> Patient&apos;s {formatKobo(total)} to account (no cash)
              </Button>
            ) : null}
            <p className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground max-[759px]:hidden">
              <span><Kbd>/</Kbd> search</span>
              <span><Kbd>P</Kbd> patient</span>
              {!noPayment ? <span><Kbd>1–4</Kbd> payment</span> : null}
              <span><Kbd>F9</Kbd> issue</span>
              <span><Kbd>Esc</Kbd> clear</span>
            </p>
          </div>
        </aside>
      </div>
      )}

      {/* Receipt confirmation: the receipt exactly as it will print */}
      <Dialog open={Boolean(issued)} onOpenChange={(open) => !open && closeIssued()}>
        <DialogContent
          className="max-h-[96dvh] max-w-[880px] gap-3 overflow-y-auto p-4"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            printButtonRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            itemSearchRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Receipt Nº {issued?.receiptNo} issued</DialogTitle>
            <DialogDescription>
              {issued ? `${issued.payer} · ${formatKobo(issued.totalKobo)}. ` : ""}
              {issued?.local ? "Saved on this PC: it goes online by itself when the connection returns. " : ""}Print it if a copy is wanted. Closing starts the next sale.
            </DialogDescription>
          </DialogHeader>
          {issuedHtml ? (
            <iframe title={`Receipt Nº ${issued?.receiptNo}`} srcDoc={issuedHtml} sandbox="" className="aspect-[210/148] w-full rounded-md border border-border bg-white" />
          ) : issuedFailure ? (
            <div className="flex aspect-[210/148] w-full items-center justify-center rounded-md border border-border px-4">
              <DocumentUnavailable kind={issuedFailure.kind} message={`${issuedFailure.message} The receipt is issued; Print still prints it.`} />
            </div>
          ) : (
            <div className="flex aspect-[210/148] w-full items-center justify-center gap-2 rounded-md border border-border text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading the receipt…
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-[44px]" onClick={closeIssued}>
              Close <Kbd className="ml-1.5">Esc</Kbd>
            </Button>
            <Button
              ref={printButtonRef}
              type="button"
              className="h-[44px] gap-1.5"
              onClick={() => issued && (issued.local ? void printOnPc(issued.local) : printReceipt(issued.id).then(refresh))}
            >
              <Printer className="h-4 w-4" /> Print
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(billToSettle)} onOpenChange={(open) => !open && setBillToSettle(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Settle bill Nº {billToSettle?.billNo}</DialogTitle>
            <DialogDescription>
              {billToSettle ? `${billToSettle.patientName} · file ${billToSettle.fileNo}. ` : ""}A receipt is issued for the balance, the account is credited, and the patient is discharged.
            </DialogDescription>
          </DialogHeader>
          {billToSettle ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSettle();
              }}
            >
              {billToSettle.blocker ? (
                <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200">
                  {billToSettle.blocker}
                </p>
              ) : null}
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-bold uppercase">To pay now</span>
                <span className={cn(MONEY, "text-[28px] font-black")}>{formatKobo(billToSettle.dueKobo)}</span>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted-foreground">Received from</span>
                <Input className="h-[44px]" value={settleForm.payer} onChange={(e) => setSettleForm({ ...settleForm, payer: e.target.value })} autoFocus />
              </label>
              {billToSettle.dueKobo > 0 ? (
                <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Payment mode">
                  {PAYMENT_MODES.map((m) => {
                    const Icon = MODE_ICONS[m];
                    return (
                      <Button
                        key={m}
                        type="button"
                        variant={settleForm.mode === m ? "default" : "outline"}
                        className="h-[48px] flex-col gap-0 px-1 text-sm font-bold"
                        onClick={() => setSettleForm({ ...settleForm, mode: m })}
                        aria-pressed={settleForm.mode === m}
                      >
                        <Icon className="h-4 w-4" aria-hidden />
                        {PAYMENT_MODE_LABELS[m]}
                      </Button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Deposits already cover this bill: nothing to take.</p>
              )}
              {settleForm.mode && settleForm.mode !== "cash" ? (
                <Input
                  className="h-[44px]"
                  placeholder={settleForm.mode === "cheque" ? "Cheque number (required)" : "Reference (optional)"}
                  value={settleForm.mode === "cheque" ? settleForm.chequeNo : settleForm.ref}
                  onChange={(e) => setSettleForm(settleForm.mode === "cheque" ? { ...settleForm, chequeNo: e.target.value } : { ...settleForm, ref: e.target.value })}
                />
              ) : null}
              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" className="h-[44px]" onClick={() => setBillToSettle(null)}>
                  Cancel
                </Button>
                <Button type="submit" className="h-[44px] gap-1.5" disabled={!canSettle || busy}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} {billToSettle.dueKobo > 0 ? "Take payment and settle" : "Settle"}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Change the scheme for this sale</DialogTitle>
            <DialogDescription className="pt-1 text-sm">
              {patient ? `${patient.firstNames} ${patient.surname}` : "This walk-in"} is {SCHEME_LABELS[recordedScheme]} on record. The change
              applies to this receipt only, never to the patient&apos;s record, and is logged with your reason.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              applyOverride();
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="override-scheme">Scheme for this sale</Label>
              <select
                id="override-scheme"
                value={overrideDraft.scheme}
                onChange={(e) => setOverrideDraft({ ...overrideDraft, scheme: e.target.value as PatientScheme })}
                className="h-[44px] w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {PATIENT_SCHEMES.filter((sc) => sc !== recordedScheme).map((sc) => (
                  <option key={sc} value={sc}>{SCHEME_LABELS[sc]}</option>
                ))}
              </select>
            </div>
            {overrideDraft.scheme === "company" ? (
              <div className="space-y-1">
                <Label htmlFor="override-company">Company name</Label>
                <Input
                  id="override-company"
                  className="h-[44px] text-sm"
                  value={overrideDraft.companyName}
                  onChange={(e) => setOverrideDraft({ ...overrideDraft, companyName: e.target.value })}
                />
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="override-reason">Reason (required)</Label>
              <Textarea
                id="override-reason"
                rows={2}
                maxLength={200}
                value={overrideDraft.reason}
                onChange={(e) => setOverrideDraft({ ...overrideDraft, reason: e.target.value })}
                placeholder="e.g. NHIS card left at home; enrollment expired"
              />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="h-[44px]" onClick={() => setOverrideOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="h-[44px]" disabled={!overrideValid}>
                Apply to this sale
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Shift Receipts Dialog */}
      <Dialog open={receiptsDialogOpen} onOpenChange={setReceiptsDialogOpen}>
        <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>This shift&apos;s receipts</DialogTitle>
            <DialogDescription>
              Receipts issued during this active shift ({receipts.length} total)
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2">
            <ReceiptList receipts={receipts} onChanged={refresh} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={closing} onOpenChange={(open) => !busy && setClosing(open)}>
        <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Close your shift</DialogTitle>
            <DialogDescription className="text-sm pt-1">Count the cash in the drawer and type the figure. A closed shift can&apos;t be reopened.</DialogDescription>
          </DialogHeader>
          {!closeSummary ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Working out the totals…
            </div>
          ) : (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-muted/50 p-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Receipts issued</p>
                  <p className="font-mono text-lg font-black">{closeSummary.totals.issuedCount}</p>
                </div>
                <div className="rounded-lg bg-muted/50 p-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Total taken</p>
                  <p className={cn(MONEY, "text-lg font-black")}>{formatKobo(closeSummary.totals.issuedKobo)}</p>
                </div>
              </div>
              <table className="w-full">
                <tbody className="divide-y divide-border">
                  {PAYMENT_MODES.map((m) => (
                    <tr key={m}>
                      <td className="py-1 text-muted-foreground">{PAYMENT_MODE_LABELS[m]}</td>
                      <td className="py-1 text-right text-muted-foreground">{closeSummary.byMode[m].count}</td>
                      <td className={cn(MONEY, "py-1 text-right font-semibold")}>{formatKobo(closeSummary.byMode[m].totalKobo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {closeSummary.totals.voidCount > 0 ? (
                <div className={`rounded-lg border p-2.5 ${closeSummary.voidAlert ? "border-rose-400 bg-rose-500/10" : "border-border"}`}>
                  <p className="font-semibold">
                    {closeSummary.totals.voidCount} void{closeSummary.totals.voidCount === 1 ? "" : "s"} ({formatKobo(closeSummary.totals.voidKobo)}), not counted in the totals
                    {closeSummary.voidAlert ? ` · more than ${SHIFT_VOID_ALERT_THRESHOLD}, flagged for management` : ""}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {closeSummary.receipts
                      .filter((x) => x.status === "voided")
                      .map((x) => (
                        <li key={x.receiptNo}>
                          Nº {x.receiptNo} · {formatKobo(x.totalKobo)} · {x.voidReason}
                        </li>
                      ))}
                  </ul>
                </div>
              ) : null}
              <div className="rounded-lg border border-border p-2.5">
                <div className="flex justify-between"><span className="text-muted-foreground">Opening float</span><span className={MONEY}>{formatKobo(closeSummary.cash.openingFloatKobo)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">+ Cash receipts (voids excluded)</span><span className={MONEY}>{formatKobo(closeSummary.cash.cashTakenKobo)}</span></div>
                <div className="mt-1 flex justify-between border-t border-border pt-1 font-bold"><span>Expected cash in drawer</span><span className={MONEY}>{formatKobo(closeSummary.cash.expectedCashKobo)}</span></div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="counted">Cash you counted in the drawer</Label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">₦</span>
                  <Input id="counted" className="h-14 pl-7 text-lg" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="Count, then type the total" />
                </div>
              </div>
              {variance !== null ? (
                <p className={`rounded-lg px-3 py-2 text-center text-lg font-black ${variance === 0 ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-rose-500/10 text-rose-700 dark:text-rose-400"}`}>
                  {describeVariance(variance, formatKobo)}
                </p>
              ) : null}
              {variance !== null && variance !== 0 ? (
                <div className="space-y-1">
                  <Label htmlFor="close-note">Explain the difference (required)</Label>
                  <Textarea id="close-note" rows={3} value={closeNote} onChange={(e) => setCloseNote(e.target.value)} placeholder="e.g. Gave ₦500 change from my own purse; customer short-paid by ₦1,000" />
                </div>
              ) : null}
            </div>
          )}
          <DialogFooter className="gap-2 pt-2">
            <Button type="button" variant="outline" className="h-[44px]" disabled={busy} onClick={() => setClosing(false)}>
              Keep working
            </Button>
            <Button type="button" className="h-[44px] gap-1.5" disabled={busy || !closeSummary || !canClose} onClick={handleClose}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Close shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
