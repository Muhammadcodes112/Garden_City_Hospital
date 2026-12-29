/**
 * Step 54 phase 4: this PC's hospital numbers. Every new account registered
 * here, online or offline, takes its number from blocks of 50 the server
 * reserved for this person on this PC (src/lib/hospital-number-blocks.ts),
 * handed out by src/lib/offline/number-blocks.ts.
 */
import { createNumberBlocks } from "@/lib/offline/number-blocks";

const hospital = createNumberBlocks({
  storage: "gch-hospital-blocks",
  lock: "gch-hospital-no",
  api: "/api/patients/blocks",
  lowWater: 10,
  what: "hospital",
  noNumbers: "This PC has no hospital numbers left and no internet to get more. Write the patient's details on paper and register them when the connection returns.",
});

export const remainingHospitalNumbers = hospital.remaining;
export const topUpHospitalNumbers = hospital.topUp;
export const takeHospitalNumber = hospital.take;
export const returnHospitalNumber = hospital.giveBack;

/** GCSH/<year>/<count>, as the server writes it (src/lib/hospital-number-blocks.ts). */
export function hospitalNoText(n: number, at: Date = new Date()): string {
  const year = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", year: "numeric" }).format(at);
  return `GCSH/${year}/${n}`;
}
