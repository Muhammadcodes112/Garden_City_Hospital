/** Step 33 stock vocabulary. Client-safe: screens and server alike. */

export const DISPENSE_UNITS = ["tablet", "capsule", "bottle", "vial", "ampoule", "sachet", "tube", "bag", "suppository"] as const;
export type DispenseUnit = (typeof DISPENSE_UNITS)[number];

/** "tablet" -> "tablets" for any count other than 1. */
export function unitLabel(unit: DispenseUnit | null, n: number): string {
  if (!unit) return "units";
  return Math.abs(n) === 1 ? unit : `${unit}s`;
}

export const MOVEMENT_KINDS = ["receipt", "dispense", "return", "adjustment", "expiry_writeoff", "damage"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export const MOVEMENT_LABELS: Record<MovementKind, string> = {
  receipt: "Received",
  dispense: "Dispensed",
  return: "Returned",
  adjustment: "Adjustment",
  expiry_writeoff: "Expired, written off",
  damage: "Damaged",
};
