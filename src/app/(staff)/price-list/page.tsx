import type { Metadata } from "next";
import { allows, requireCan } from "@/lib/authz";
import { getPriceList } from "@/lib/actions/price-list";
import { PriceListView } from "@/components/admin/price-list-view";
import { getFormularyDrugs } from "@/lib/actions/formulary";
import { FormularyManager } from "@/components/admin/formulary-manager";
import { getAutopostSettings } from "@/lib/actions/accounts";
import { AutopostSettingsCard } from "@/components/admin/autopost-settings";
import { getBillingDocumentSettings } from "@/lib/actions/admissions";
import { BillingDocumentsSettings } from "@/components/admin/billing-documents-settings";

export const metadata: Metadata = {
  title: "Price List | Garden City Specialist Hospital",
  description: "Service catalogue and prices, managed by the hospital.",
};

export const dynamic = "force-dynamic";

/** Step 37: everyone but a nurse reads the price list; only a super admin edits it and sees the settings below it. */
export default async function PriceListPage() {
  const session = await requireCan("priceList.view");
  const canEdit = allows(session.role, "priceList.edit");
  const categories = await getPriceList();
  if (!canEdit) return <PriceListView categories={categories} canEdit={false} />;

  const [drugs, autopost, documents] = await Promise.all([getFormularyDrugs(), getAutopostSettings(), getBillingDocumentSettings()]);
  return (
    <div className="space-y-6">
      <PriceListView categories={categories} canEdit />
      <div className="mx-auto max-w-5xl">
        <FormularyManager drugs={drugs} />
      </div>
      <div className="mx-auto max-w-5xl">
        <AutopostSettingsCard initial={autopost} />
      </div>
      <div className="mx-auto max-w-5xl">
        <BillingDocumentsSettings initial={documents} />
      </div>
    </div>
  );
}
