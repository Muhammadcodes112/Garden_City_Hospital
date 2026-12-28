/**
 * Step 49: no service is charged without a price. One rule for the cashier
 * desk, the receipt server, registration, the price list and the dashboard.
 *
 * A typed-amount service ("Others") has no catalogue price by design. A
 * registration folder never takes a typed amount: it costs what the price list
 * says, so a folder at ₦0 is unpriced even when it is marked typed-amount.
 * Client-safe.
 */

type PricedService = { priceKobo: number; allowCustomAmount: boolean };

export function isFolderCategory(category: string | null | undefined): boolean {
  return /^registration/i.test(category ?? "");
}

/** The cashier types the amount at the desk. Never for a folder. */
export function takesTypedAmount(s: PricedService, category: string | null | undefined): boolean {
  return s.allowCustomAmount && !isFolderCategory(category);
}

/** Can't be selected at the desk or at registration until a super admin sets a price. */
export function needsPrice(s: PricedService, category: string | null | undefined): boolean {
  return s.priceKobo <= 0 && !takesTypedAmount(s, category);
}
