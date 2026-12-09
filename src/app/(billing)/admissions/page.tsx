import type { Metadata } from "next";
import { getAdmissionsPageData } from "@/lib/actions/admissions";
import { AdmissionsView } from "@/components/admissions/admissions-view";

export const metadata: Metadata = { title: "Admissions | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

export default async function AdmissionsPage() {
  return <AdmissionsView data={await getAdmissionsPageData()} />;
}
