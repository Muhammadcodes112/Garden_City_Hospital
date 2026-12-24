import { allows, requireCan } from "@/lib/authz";
import { InventoryView } from "@/components/inventory/inventory-view";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const session = await requireCan("stock.view");

  return <InventoryView canManage={allows(session.role, "stock.manage")} />;
}
