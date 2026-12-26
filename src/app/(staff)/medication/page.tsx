import { requireCan } from "@/lib/authz";
import { lagosToday } from "@/lib/accounts";
import { wardDoses, wardList } from "@/lib/ward";
import { MedicationRound } from "@/components/ward/medication-round";

export const dynamic = "force-dynamic";

/** Step 41: the nurse's Medication tab: today's doses for everyone on the ward. */
export default async function MedicationPage() {
  await requireCan("ward.rounds");
  const ward = await wardList();
  return <MedicationRound doses={await wardDoses(ward)} date={lagosToday()} />;
}
