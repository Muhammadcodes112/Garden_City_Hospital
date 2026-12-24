import { requireCan } from "@/lib/authz";

export default async function SuperAdminLayout({ children }: { children: React.ReactNode }) {
  await requireCan("management");
  return <>{children}</>;
}
