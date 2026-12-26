import { requireRole } from "@/lib/authz";
import { PatientAppointmentsView } from "@/components/patient/patient-appointments-view";

export const metadata = {
  title: "My appointments | Garden City Specialist Hospital",
};

export const dynamic = "force-dynamic";

/** Step 41: a patient's account does one thing, appointments, and this page is all of it. */
export default async function PatientHomePage() {
  await requireRole("patient");
  return <PatientAppointmentsView />;
}
