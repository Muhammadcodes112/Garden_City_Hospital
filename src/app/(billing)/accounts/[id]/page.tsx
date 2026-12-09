import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getAccountPageData } from "@/lib/actions/accounts";
import { AccountView } from "@/components/accounts/account-view";

export const metadata: Metadata = { title: "Account | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

export default async function AccountPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ member?: string; from?: string; to?: string }>;
}) {
  const { id } = await props.params;
  const { member, from, to } = await props.searchParams;
  const date = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const data = await getAccountPageData(id, { patientId: member || null, from: date(from), to: date(to) });
  if (!data) notFound();
  return <AccountView data={data} filter={{ member: member ?? "", from: date(from) ?? "", to: date(to) ?? "" }} />;
}
