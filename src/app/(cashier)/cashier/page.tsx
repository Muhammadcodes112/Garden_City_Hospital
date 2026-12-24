import type { Metadata } from "next";
import { requireCan } from "@/lib/authz";
import { getCashierDrugs, getMyOpenShift, getSaleCatalogue, listAwaitingFolderPayment, listShiftReceipts, listShifts } from "@/lib/actions/cashier";
import { CashierDesk } from "@/components/cashier/cashier-desk";
import { CashierOverview } from "@/components/cashier/cashier-overview";
import { isCashierDbConfigured } from "@/db/cashier";

export const metadata: Metadata = {
  title: "Cashier Desk | Garden City Specialist Hospital",
};

export const dynamic = "force-dynamic";

function lagosToday(): string {
  // en-CA formats as YYYY-MM-DD.
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
}

export default async function CashierPage(props: { searchParams: Promise<{ account?: string; settleBill?: string }> }) {
  const { role } = await requireCan("cashier.desk");
  // "Take payment" on an account page links here with the account: the billing desk opens on it (Step 31).
  // "Settle at the desk" on the Admissions page links here with the bill (Step 30).
  const { account, settleBill } = await props.searchParams;
  if (!isCashierDbConfigured()) return null; // the layout shows the setup notice

  if (role === "super_admin") {
    const today = lagosToday();
    return <CashierOverview initialDate={today} initialShifts={await listShifts(today)} />;
  }

  const [shift, catalogue, drugs, awaitingFolders] = await Promise.all([
    getMyOpenShift(),
    getSaleCatalogue(),
    getCashierDrugs(),
    listAwaitingFolderPayment(),
  ]);
  const receipts = shift ? await listShiftReceipts(shift.id) : [];
  return (
    <CashierDesk
      initialShift={shift}
      initialReceipts={receipts}
      catalogue={catalogue}
      drugs={drugs}
      depositAccountId={account && /^[0-9a-f-]{36}$/i.test(account) ? account : null}
      settleBillId={settleBill && /^[0-9a-f-]{36}$/i.test(settleBill) ? settleBill : null}
      initialAwaitingFolders={awaitingFolders}
    />
  );
}
