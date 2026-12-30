import { z } from "zod";
import { PATIENT_SCHEMES } from "@/lib/patient-scheme";

export const PAYMENT_MODES = ["cash", "transfer", "pos", "cheque"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  cash: "Cash",
  transfer: "Transfer",
  pos: "POS",
  cheque: "Cheque",
};

/** Receipt numbers print zero-padded to 7 digits, like the paper book (0037441). */
export function formatReceiptNo(n: number): string {
  return n.toString().padStart(7, "0");
}

export const receiptLineInputSchema = z.object({
  // null = a free-typed item with no catalogue entry.
  serviceId: z.string().uuid().nullable(),
  qty: z.number().int().min(1, "Quantity must be at least 1").max(999),
  // Only used for free items and services that allow a typed amount ("Others"); naira text, e.g. "2,500".
  amount: z.string().trim().max(20).optional(),
  // Only used for free items and "Others": what the payment is for.
  description: z.string().trim().max(200).optional(),
  // Scheme sales only: what the patient pays for the whole line (naira text). Blank = ₦0, fully covered.
  paid: z.string().trim().max(20).optional(),
  // Pharmacy drug lines (free items to the receipt): files the line under "drugs" when posted to an account.
  drugId: z.string().uuid().nullish(),
});

/** Step 54: a receipt number handed out by a PC from its block. */
export const receiptNumberSchema = z.number().int().positive().max(9_999_999);

/** Step 54: what a PC printed with no internet: the server records these figures, whatever has changed. */
export const offlineReceiptSchema = z.object({
  issuedAt: z.string().datetime(),
  shiftId: z.string().uuid(),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(200),
        qty: z.number().int().min(1).max(999),
        unitPriceKobo: z.number().int().min(0),
        lineTotalKobo: z.number().int().min(0),
        coveredKobo: z.number().int().min(0),
        paidKobo: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(50),
  printCount: z.number().int().min(0).max(20),
});

export const issueReceiptSchema = z
  .object({
    patientId: z.string().uuid().nullable(),
    payerName: z.string().trim().min(1, "Enter who the money was received from").max(120),
    paymentMode: z.enum(PAYMENT_MODES),
    tellerOrTransferRef: z.string().trim().max(80).optional(),
    chequeNo: z.string().trim().max(40).optional(),
    lines: z.array(receiptLineInputSchema).min(1, "Add at least one item").max(50),
    // The scheme this sale is under. It must match the patient's record (a walk-in is
    // self-paying) unless the cashier overrode it for this sale, which needs a reason.
    scheme: z.enum(PATIENT_SCHEMES).default("self_paying"),
    schemeOverrideReason: z.string().trim().max(200).optional(),
    // Override to Company only: the company paying for this sale.
    schemeCompanyName: z.string().trim().max(120).optional(),
    // Step 31, NHIS/KACHMA: what the patient owes goes on their account instead of being paid now.
    patientPortionToAccount: z.boolean().optional(),
    // Step 54: the number, from this PC's block (src/lib/offline/receipt-numbers.ts), and the PC.
    receiptNo: receiptNumberSchema.optional(),
    deviceId: z.string().uuid().optional(),
    // Step 54: issued with no internet. Accepted exactly as printed when it arrives.
    offline: offlineReceiptSchema.optional(),
    // Step 60: taken from the lab's payment queue: the receipt pays that lab request.
    labRequestId: z.string().uuid().optional(),
  })
  .refine((v) => v.paymentMode !== "cheque" || Boolean(v.chequeNo), {
    message: "Enter the cheque number",
    path: ["chequeNo"],
  });

export type IssueReceiptInput = z.infer<typeof issueReceiptSchema>;
export type ReceiptLineInput = z.infer<typeof receiptLineInputSchema>;

/** Step 29: a sale posted to the patient's sponsor account instead of paid. No receipt, no cash. */
export const postToAccountSchema = z.object({
  patientId: z.string().uuid({ message: "Pick the patient whose account it goes on" }),
  lines: z.array(receiptLineInputSchema).min(1, "Add at least one item").max(50),
});

/** Step 29: money taken at the desk onto an account: a real receipt AND a credit on the account. */
export const accountPaymentSchema = z
  .object({
    // Step 54: from this PC's block, as for a sale.
    receiptNo: receiptNumberSchema.optional(),
    deviceId: z.string().uuid().optional(),
    accountId: z.string().uuid(),
    patientId: z.string().uuid().nullish(),
    kind: z.enum(["deposit", "payment"]),
    amount: z.string().trim().min(1, "Enter the amount").max(20),
    payerName: z.string().trim().min(1, "Enter who the money was received from").max(120),
    paymentMode: z.enum(PAYMENT_MODES),
    tellerOrTransferRef: z.string().trim().max(80).optional(),
    chequeNo: z.string().trim().max(40).optional(),
  })
  .refine((v) => v.paymentMode !== "cheque" || Boolean(v.chequeNo), {
    message: "Enter the cheque number",
    path: ["chequeNo"],
  });
