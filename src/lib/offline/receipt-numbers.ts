/**
 * Step 54 E: this PC's receipt numbers. Every receipt the desk issues, online
 * or offline, takes its number from here: blocks of 200 the server reserved
 * for this cashier on this PC (src/lib/receipt-blocks.ts), handed out by
 * src/lib/offline/number-blocks.ts.
 */
import { createNumberBlocks, NoNumbersError } from "@/lib/offline/number-blocks";

/** As src/lib/receipt-blocks.ts: below this many left, reserve the next block. */
export const LOW_WATER = 40;

const receipts = createNumberBlocks({
  storage: "gch-receipt-blocks",
  lock: "gch-receipt-no",
  api: "/api/cashier/blocks",
  lowWater: LOW_WATER,
  what: "receipt",
  noNumbers: "This PC has no receipt numbers left and no internet to get more. Take payment on paper, or wait for the connection: the sale can't be printed until then.",
});

export { NoNumbersError };
export const remainingNumbers = receipts.remaining;
export const topUpNumbers = receipts.topUp;
export const takeReceiptNumber = receipts.take;
export const returnReceiptNumber = receipts.giveBack;
