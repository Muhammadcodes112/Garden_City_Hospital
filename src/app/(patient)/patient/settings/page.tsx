import type { Metadata } from "next";
import { requireRole } from "@/lib/authz";
import { getMyAccount } from "@/lib/my-account";
import { MyAccountSections } from "@/components/settings/my-account-sections";

export const metadata: Metadata = { title: "Settings | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

/** Step 57: a patient's own Settings: the same sections as staff, with only what applies to a patient. */
export default async function PatientSettingsPage() {
  const session = await requireRole("patient");
  const account = await getMyAccount(session.user.id, "patient", session.session.id);
  return (
    <div className="space-y-4">
      <h1 className="text-[20px] font-semibold text-[#141917] dark:text-foreground">Settings</h1>
      <MyAccountSections account={account} />
    </div>
  );
}
