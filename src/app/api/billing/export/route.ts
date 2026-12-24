import { NextResponse } from "next/server";
import { db } from "@/db";
import { requireCan } from "@/lib/authz";
import { lagosToday } from "@/lib/accounts";
import { listBillingAccounts, parseBillingFilter } from "@/lib/billing-list";
import { ARRANGEMENT_LABELS } from "@/lib/payment-arrangement";
import { HOSPITAL_NAME } from "@/lib/brand";
import { buildXlsx, type Cell } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * The Billing page as it stands under its filters (Step 38): the same query,
 * the same rows in the same order, plus each account's ageing split.
 */
export async function GET(req: Request) {
  await requireCan("billing.accounts");
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const filter = parseBillingFilter(params);
  const today = lagosToday();
  const list = await listBillingAccounts(db, filter, today);

  const bold = (text: string): Cell => ({ text, bold: true });
  const shown = [
    filter.q && `search "${filter.q}"`,
    filter.cover !== "all" && `cover ${ARRANGEMENT_LABELS[filter.cover]}`,
    filter.status !== "all" && `status ${filter.status}`,
    filter.age !== "any" && `oldest debt ${filter.age}+ days`,
    filter.activity !== "any" && `activity ${filter.activity}`,
  ].filter(Boolean);
  const rows: Cell[][] = [
    [bold(HOSPITAL_NAME)],
    [bold(`Billing accounts as at ${today}`)],
    [`Filters: ${shown.length ? shown.join(", ") : "none"}`],
    [`${list.count} accounts`, null, null, null, null, null, { kobo: list.owedKobo, bold: true }, "owed"],
    [],
    [
      bold("Hospital no"),
      bold("Account name"),
      bold("Holder"),
      bold("Cover"),
      bold("Members"),
      bold("Last activity"),
      bold("Balance (NGN)"),
      bold("Under 30 days"),
      bold("30-59 days"),
      bold("60-89 days"),
      bold("90+ days"),
      bold("Oldest unpaid charge"),
    ],
    ...list.rows.map((r): Cell[] => [
      r.hospitalNo,
      r.displayName,
      r.holderName ?? "",
      ARRANGEMENT_LABELS[r.cover],
      r.members,
      r.lastActivity.slice(0, 10),
      { kobo: r.balanceKobo },
      { kobo: r.aging.currentKobo },
      { kobo: r.aging.d30Kobo },
      { kobo: r.aging.d60Kobo },
      { kobo: r.aging.d90Kobo },
      r.oldestUnpaid ?? "",
    ]),
  ];

  return new NextResponse(new Uint8Array(buildXlsx([{ name: "Billing", widths: [16, 32, 24, 12, 9, 13, 16, 15, 15, 15, 15, 18], rows }])), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="Billing_${today}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
