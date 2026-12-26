import { redirect } from "next/navigation";
import { requireRole } from "@/lib/authz";

export const dynamic = "force-dynamic";

/** Step 41: "My appointments" is the patient's home page now; old links land there. */
export default async function PatientAppointmentsPage() {
  await requireRole("patient");
  redirect("/patient");
}
