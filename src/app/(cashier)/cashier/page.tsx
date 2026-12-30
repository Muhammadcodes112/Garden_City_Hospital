import type { Metadata } from "next";
import { requireCan } from "@/lib/authz";
import { getCashierDrugs, getMyOpenShift, getSaleCatalogue, listAwaitingFolderPayment, listAwaitingLabPayment, listShiftReceipts, listShifts } from "@/lib/actions/cashier";
import { getDeskDischarges } from "@/lib/actions/admissions";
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

export default async function CashierPage(props: { searchParams: Promise<{ account?: string; settleBill?: string; folder?: string; close?: string }> }) {
  const { role } = await requireCan("cashier.desk");
  // "Take payment" on an account page links here with the account: the billing desk opens on it (Step 31).
  // "Settle at the desk" on the Admissions page links here with the bill (Step 30).
  // The cashier's dashboard (Step 41) links here with ?folder= (take that folder fee) and ?close=1 (close the shift).
  const { account, settleBill, folder, close } = await props.searchParams;
  if (!isCashierDbConfigured()) return null; // the layout shows the setup notice

  if (role === "super_admin") {
    const today = lagosToday();
    return <CashierOverview initialDate={today} initialShifts={await listShifts(today)} />;
  }

  const [shift, catalogue, drugs, awaitingFolders, awaitingLab, discharges] = await Promise.all([
    getMyOpenShift(),
    getSaleCatalogue(),
    getCashierDrugs(),
    listAwaitingFolderPayment(),
    listAwaitingLabPayment(),
    getDeskDischarges(),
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
      initialAwaitingLab={awaitingLab}
      initialDischarges={discharges}
      folderAccountId={folder && /^[0-9a-f-]{36}$/i.test(folder) ? folder : null}
      closeOnOpen={close === "1"}
    />
  );
}
