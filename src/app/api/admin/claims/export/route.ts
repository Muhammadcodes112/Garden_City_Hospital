import { requireSuperAdmin } from "@/lib/authz";
import { listClaimLines, parseClaimFilter } from "@/lib/claims";
import { formatReceiptNo } from "@/lib/validators/cashier";

export const dynamic = "force-dynamic";

function escapeCsv(val: string | number | null): string {
  if (val === null) return "";
  const str = String(val);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** Plain naira with kobo, no symbol, so spreadsheets read it as a number. */
function naira(kobo: number): string {
  return (kobo / 100).toFixed(2);
}

/** CSV of the Claims view for the same filter, for invoicing a scheme. */
export async function GET(request: Request) {
  await requireSuperAdmin();
  const { searchParams } = new URL(request.url);
  const filter = parseClaimFilter({ scheme: searchParams.get("scheme"), from: searchParams.get("from"), to: searchParams.get("to") });
  const lines = await listClaimLines(filter);

  const header = ["Date", "Receipt No", "Patient", "Hospital No", "Scheme", "Enrollee/HMO No", "Item", "Qty", "Value (NGN)", "Covered (NGN)"];
  const rows = lines.map((l) => [
    new Date(l.issuedAt).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" }),
    formatReceiptNo(l.receiptNo),
    l.patientName,
    l.hospitalNumber,
    l.schemeLabel,
    l.schemeNumber,
    l.item,
    l.qty,
    naira(l.valueKobo),
    naira(l.coveredKobo),
  ]);
  const total = lines.reduce((s, l) => s + l.coveredKobo, 0);
  rows.push(["", "", "", "", "", "", "TOTAL COVERED", "", "", naira(total)]);

  const csv = [header, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\r\n") + "\r\n";
  const filename = `Claims_${filter.scheme}_${filter.from}_to_${filter.to}.csv`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
