import type { Metadata } from "next";
import { Download } from "lucide-react";
import { requireSuperAdmin } from "@/lib/authz";
import { CLAIM_SCHEMES, listClaimLines, parseClaimFilter } from "@/lib/claims";
import { SCHEME_LABELS } from "@/lib/patient-scheme";
import { formatKobo } from "@/lib/money";
import { formatReceiptNo } from "@/lib/validators/cashier";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const metadata: Metadata = {
  title: "Billing | Garden City Specialist Hospital",
  description: "Amounts NHIS, KACHMA and companies owe for covered items.",
};

export const dynamic = "force-dynamic";

function lagosDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" });
}

export default async function ClaimsPage(props: { searchParams: Promise<{ scheme?: string; from?: string; to?: string }> }) {
  await requireSuperAdmin();
  const filter = parseClaimFilter(await props.searchParams);
  const lines = await listClaimLines(filter);
  const totalCovered = lines.reduce((s, l) => s + l.coveredKobo, 0);
  const query = new URLSearchParams(filter).toString();

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Billing</span>
        <h1 className="text-2xl font-black tracking-tight text-foreground">Billing</h1>
        <p className="text-sm text-muted-foreground">
          Every covered line from issued receipts: what each scheme owes the hospital. Voided receipts are left out.
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
        <div className="space-y-1">
          <Label htmlFor="scheme" className="text-xs font-semibold">Scheme</Label>
          <select id="scheme" name="scheme" defaultValue={filter.scheme} className="h-9 rounded-md border border-input bg-background px-3 text-sm">
            <option value="all">All schemes</option>
            {CLAIM_SCHEMES.map((s) => (
              <option key={s} value={s}>{SCHEME_LABELS[s]}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="from" className="text-xs font-semibold">From</Label>
          <Input id="from" name="from" type="date" defaultValue={filter.from} className="h-9 text-sm" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="to" className="text-xs font-semibold">To</Label>
          <Input id="to" name="to" type="date" defaultValue={filter.to} className="h-9 text-sm" />
        </div>
        <Button type="submit" size="sm" className="h-9">Show</Button>
        <span className="flex-1" />
        <Button asChild variant="outline" size="sm" className="h-9 gap-1.5">
          <a href={`/api/admin/claims/export?${query}`}>
            <Download className="h-4 w-4" /> Export CSV
          </a>
        </Button>
      </form>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {lines.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No covered items in this range.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-border bg-muted/50 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Receipt</th>
                  <th className="px-3 py-2">Patient</th>
                  <th className="px-3 py-2">Scheme</th>
                  <th className="px-3 py-2">Enrollee / HMO no.</th>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2 text-right">Value</th>
                  <th className="px-3 py-2 text-right">Covered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {lines.map((l, i) => (
                  <tr key={`${l.receiptNo}-${i}`}>
                    <td className="whitespace-nowrap px-3 py-2">{lagosDate(l.issuedAt)}</td>
                    <td className="px-3 py-2 font-mono text-xs">{formatReceiptNo(l.receiptNo)}</td>
                    <td className="px-3 py-2">
                      {l.patientName}
                      {l.hospitalNumber ? <span className="block font-mono text-[11px] text-muted-foreground">{l.hospitalNumber}</span> : null}
                    </td>
                    <td className="px-3 py-2">{l.schemeLabel}</td>
                    <td className="px-3 py-2 font-mono text-xs">{l.schemeNumber ?? <span className="font-sans text-muted-foreground">Not on file</span>}</td>
                    <td className="px-3 py-2">{l.qty > 1 ? `${l.item} ×${l.qty}` : l.item}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{formatKobo(l.valueKobo)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatKobo(l.coveredKobo)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-border">
                <tr>
                  <td colSpan={7} className="px-3 py-2 text-right font-bold">
                    Total covered ({lines.length} line{lines.length === 1 ? "" : "s"})
                  </td>
                  <td className="px-3 py-2 text-right font-black tabular-nums">{formatKobo(totalCovered)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
