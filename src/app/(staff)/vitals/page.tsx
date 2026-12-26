import { requireCan } from "@/lib/authz";
import { OBSERVATIONS_DUE_HOURS, wardList } from "@/lib/ward";
import { VitalsBoard } from "@/components/ward/vitals-board";

export const dynamic = "force-dynamic";

/** Step 41: the nurse's Vitals tab: everyone on the ward, their last observations, and Record. */
export default async function VitalsPage() {
  await requireCan("ward.rounds");
  return <VitalsBoard ward={await wardList()} dueHours={OBSERVATIONS_DUE_HOURS} />;
}
