import type { Metadata } from "next";
import { requireCan } from "@/lib/authz";
import { getPharmacyPageData } from "@/lib/actions/pharmacy";
import { PharmacyView } from "@/components/pharmacy/pharmacy-view";

export const metadata: Metadata = { title: "Pharmacy | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

export default async function PharmacyPage() {
  await requireCan("pharmacy.dispense");
  return <PharmacyView data={await getPharmacyPageData()} />;
}
