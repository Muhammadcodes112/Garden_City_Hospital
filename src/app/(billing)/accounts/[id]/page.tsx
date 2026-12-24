import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireCan } from "@/lib/authz";
import { getAccountPageData } from "@/lib/actions/accounts";
import { AccountView } from "@/components/accounts/account-view";
import { AccountSummaryView } from "@/components/accounts/account-summary-view";
import { SchemeSectionCard } from "@/components/accounts/scheme-section";

export const metadata: Metadata = { title: "Account | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

/** Step 37: the cashier and a super admin get the ledger; reception the balance; a doctor the cover and an overdue flag. */
export default async function AccountPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ member?: string; from?: string; to?: string }>;
}) {
  await requireCan("billing.cover");
  const { id } = await props.params;
  const { member, from, to } = await props.searchParams;
  const date = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const data = await getAccountPageData(id, { patientId: member || null, from: date(from), to: date(to) });
  if (!data) notFound();
  if (data.view === "cover") return <AccountSummaryView {...data} />;
  // Step 38: the scheme behind an NHIS, KACHMA or Corporate account, above the ledger or the balance.
  const scheme = data.scheme ? (
    <div className={`mx-auto mb-4 ${data.view === "balance" ? "max-w-3xl" : "max-w-6xl"}`}>
      <SchemeSectionCard scheme={data.scheme} showClaimsLink={data.view === "ledger" && data.viewer.role === "super_admin"} />
    </div>
  ) : null;
  if (data.view === "balance") return <>{scheme}<AccountSummaryView {...data} /></>;
  return <>{scheme}<AccountView data={data} filter={{ member: member ?? "", from: date(from) ?? "", to: date(to) ?? "" }} /></>;
}
