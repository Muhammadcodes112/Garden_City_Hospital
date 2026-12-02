import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/authz";
import { getPriceList } from "@/lib/actions/price-list";
import { PriceListView } from "@/components/admin/price-list-view";
import { getFormularyDrugs } from "@/lib/actions/formulary";
import { FormularyManager } from "@/components/admin/formulary-manager";

export const metadata: Metadata = {
  title: "Price List | Garden City Specialist Hospital",
  description: "Service catalogue and prices, managed by the hospital.",
};

export const dynamic = "force-dynamic";

export default async function PriceListPage() {
  await requireSuperAdmin();
  const [categories, drugs] = await Promise.all([getPriceList(), getFormularyDrugs()]);
  return (
    <div className="space-y-6">
      <PriceListView categories={categories} />
      <div className="mx-auto max-w-5xl">
        <FormularyManager drugs={drugs} />
      </div>
    </div>
  );
}
