import { requireCan } from "@/lib/authz";
import { loadRoleDashboard } from "@/lib/role-dashboards";
import { RoleDashboardView } from "@/components/dashboard/role-dashboard";

export const dynamic = "force-dynamic";

/** Step 41: one dashboard per staff role, each built for that role's first question. */
export default async function DashboardPage() {
  const session = await requireCan("dashboard");
  const data = await loadRoleDashboard(session.role, session.user.id);
  const todayLabel = new Date().toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return <RoleDashboardView data={data} todayLabel={todayLabel} />;
}
