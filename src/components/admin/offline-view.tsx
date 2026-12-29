import { PageHeader } from "@/components/layout/page-header";
import { blockRows, flaggedOfflineReceipts, flaggedOfflineRegistrations, offlineDispensesToReconcile, outageMonths, stuckSyncs, type BlockKind, type BlockRow } from "@/lib/outages";
import { formatKobo } from "@/lib/money";
import { formatReceiptNo } from "@/lib/validators/cashier";
import { CloseBlockButton, ReconciledButton, ReviewedButton } from "./offline-actions";

/**
 * Step 54: Settings → Offline. How often the internet went, per month, from
 * every PC's own record. After a month this says whether a server at the
 * hospital is justified. Above it, work a PC couldn't send, with the reason;
 * receipts issued offline that arrived with differences; and the receipt
 * number blocks each cashier PC holds (phase 3).
 */

const KIND: Record<string, string> = { "form.lab": "Lab request", "form.prescription": "Prescription", "form.medical_report": "Medical report", receipt: "Receipt", patient: "Registration", dispense: "Dispense" };

const HEAD = "border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border";
const ROW = "h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border";
const MUTED = "text-[#4A524E] dark:text-muted-foreground";

const monthName = (m: string) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function minutes(n: number) {
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  return `${h} h ${n % 60} min`;
}

/** Step 54 E: the number blocks of one kind, newest first, with Close block. */
function BlocksPanel({ kind, rows, title, note }: { kind: BlockKind; rows: BlockRow[]; title: string; note: string }) {
  return (
    <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
      <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
        <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">{title}</h2>
        <p className={`truncate text-[13px] ${MUTED}`}>{note}</p>
      </div>
      <table className="w-full text-left text-[13px]">
        <thead className={HEAD}>
          <tr>
            <th className="col-fit px-4 py-2.5">Numbers</th>
            <th className="col-name px-3 py-2.5">Held by</th>
            <th className="col-fit px-3 py-2.5">PC</th>
            <th className="col-fit px-3 py-2.5 text-right">Used</th>
            <th className="col-fit px-3 py-2.5 text-right">Returned</th>
            <th className="col-fit px-3 py-2.5 text-right">Left</th>
            <th className="col-status px-3 py-2.5">Status</th>
            <th className="col-fit px-4 py-2.5" />
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => {
            const label = kind === "receipt" ? `${formatReceiptNo(b.first)}–${formatReceiptNo(b.last)}` : `${b.first}–${b.last}`;
            return (
              <tr key={b.id} className={ROW}>
                <td className="col-fit px-4 font-mono text-[12px] text-[#141917] dark:text-foreground">{label}</td>
                <td className="col-name truncate px-3">{b.who}</td>
                <td className={`col-fit px-3 font-mono text-[12px] ${MUTED}`} title={b.deviceId}>
                  {b.deviceId.slice(0, 8)}
                </td>
                <td className="col-fit px-3 text-right tabular-nums">{b.used}</td>
                <td className="col-fit px-3 text-right tabular-nums">{b.returned}</td>
                <td className="col-fit px-3 text-right tabular-nums">{b.left}</td>
                <td className="col-status px-3">
                  {b.closedAt ? (
                    <span className="inline-flex h-6 items-center rounded-full bg-[#EEF0EF] px-2 text-[12px] font-semibold text-[#4A524E]" title={b.closeReason ?? undefined}>
                      Closed {when.format(b.closedAt)}
                    </span>
                  ) : b.left === 0 ? (
                    <span className="inline-flex h-6 items-center rounded-full bg-[#EEF0EF] px-2 text-[12px] font-semibold text-[#4A524E]">Used up</span>
                  ) : (
                    <span className="inline-flex h-6 items-center rounded-full bg-[#E6F1EA] px-2 text-[12px] font-semibold text-[#053B22]">In use</span>
                  )}
                </td>
                <td className="col-fit px-4 text-right">{!b.closedAt && b.left > 0 ? <CloseBlockButton blockId={b.id} label={label} left={b.left} kind={kind} /> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export async function OfflineView({ nav }: { nav: React.ReactNode }) {
  const [months, stuck, blocks, flagged, hospitalBlocks, registrations, dispenses] = await Promise.all([
    outageMonths(),
    stuckSyncs(),
    blockRows("receipt"),
    flaggedOfflineReceipts(),
    blockRows("hospital"),
    flaggedOfflineRegistrations(),
    offlineDispensesToReconcile(),
  ]);

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" nav={nav} />
      {stuck && stuck.length > 0 ? (
        <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
          <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
            <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Stuck on a PC ({stuck.length})</h2>
            <p className="truncate text-[13px] text-[#4A524E] dark:text-muted-foreground">Saved on that PC, not online. It leaves this list once it goes through.</p>
          </div>
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
              <tr>
                <th className="col-fit px-4 py-2.5">Who</th>
                <th className="col-fit px-3 py-2.5">What</th>
                <th className="col-name px-3 py-2.5">Why</th>
                <th className="col-fit px-3 py-2.5 text-right">Tries</th>
                <th className="col-fit px-3 py-2.5">PC</th>
                <th className="col-fit px-4 py-2.5">Reported</th>
              </tr>
            </thead>
            <tbody>
              {stuck.map((f) => (
                <tr key={f.key} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-fit px-4 font-medium text-[#141917] dark:text-foreground">{f.who}</td>
                  <td className="col-fit px-3">{KIND[f.kind] ?? f.kind}</td>
                  <td className="col-name truncate px-3 text-[#4A524E] dark:text-muted-foreground" title={f.reason}>
                    {f.reason}
                  </td>
                  <td className="col-fit px-3 text-right tabular-nums">{f.attempts}</td>
                  <td className="col-fit px-3 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground" title={f.deviceId}>
                    {f.deviceId.slice(0, 8)}
                  </td>
                  <td className="col-fit px-4 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{when.format(f.reportedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {flagged && flagged.length > 0 ? (
        <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
          <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
            <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Issued offline with differences ({flagged.length})</h2>
            <p className={`truncate text-[13px] ${MUTED}`}>Recorded exactly as printed. Check each, then mark it reviewed.</p>
          </div>
          <table className="w-full text-left text-[13px]">
            <thead className={HEAD}>
              <tr>
                <th className="col-fit px-4 py-2.5">Receipt</th>
                <th className="col-fit px-3 py-2.5">Cashier</th>
                <th className="col-fit px-3 py-2.5">Payer</th>
                <th className="col-fit px-3 py-2.5 text-right">Total</th>
                <th className="col-name px-3 py-2.5">Differences</th>
                <th className="col-fit px-3 py-2.5">Issued</th>
                <th className="col-fit px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {flagged.map((r) => (
                <tr key={r.id} className={ROW}>
                  <td className="col-fit px-4 font-mono text-[12px] text-[#141917] dark:text-foreground">{formatReceiptNo(r.receiptNo)}</td>
                  <td className="col-fit px-3">{r.who}</td>
                  <td className="col-fit px-3">{r.payer}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{formatKobo(r.totalKobo)}</td>
                  <td className={`col-name px-3 py-2 ${MUTED}`}>
                    {r.flags.map((f) => (
                      <p key={f}>{f}</p>
                    ))}
                  </td>
                  <td className={`col-fit px-3 font-mono text-[12px] ${MUTED}`}>{when.format(r.issuedAt)}</td>
                  <td className="col-fit px-4 text-right">
                    <ReviewedButton receiptId={r.id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {registrations && registrations.length > 0 ? (
        <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
          <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
            <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Registered offline with differences ({registrations.length})</h2>
            <p className={`truncate text-[13px] ${MUTED}`}>Kept under the number written on the folder. Check each, then mark it reviewed.</p>
          </div>
          <table className="w-full text-left text-[13px]">
            <thead className={HEAD}>
              <tr>
                <th className="col-fit px-4 py-2.5">Hospital no.</th>
                <th className="col-fit px-3 py-2.5">Account</th>
                <th className="col-fit px-3 py-2.5">Registered by</th>
                <th className="col-name px-3 py-2.5">Differences</th>
                <th className="col-fit px-3 py-2.5">Registered</th>
                <th className="col-fit px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {registrations.map((r) => (
                <tr key={r.accountId} className={ROW}>
                  <td className="col-fit px-4 font-mono text-[12px] text-[#141917] dark:text-foreground">{r.hospitalNo}</td>
                  <td className="col-fit px-3">{r.name}</td>
                  <td className="col-fit px-3">{r.who ?? "—"}</td>
                  <td className={`col-name px-3 py-2 ${MUTED}`}>
                    {r.flags.map((f) => (
                      <p key={f}>{f}</p>
                    ))}
                  </td>
                  <td className={`col-fit px-3 font-mono text-[12px] ${MUTED}`}>{when.format(r.registeredAt)}</td>
                  <td className="col-fit px-4 text-right">
                    <ReviewedButton accountId={r.accountId} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {dispenses && dispenses.length > 0 ? (
        <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
          <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
            <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Dispensed offline: stock to reconcile ({dispenses.length})</h2>
            <p className={`truncate text-[13px] ${MUTED}`}>Recorded as handed over. Count these drugs, then mark each reconciled.</p>
          </div>
          <table className="w-full text-left text-[13px]">
            <thead className={HEAD}>
              <tr>
                <th className="col-fit px-4 py-2.5">Patient</th>
                <th className="col-fit px-3 py-2.5">Dispensed by</th>
                <th className="col-name px-3 py-2.5">Drugs · differences</th>
                <th className="col-fit px-3 py-2.5">Dispensed</th>
                <th className="col-fit px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {dispenses.map((d) => (
                <tr key={d.id} className={ROW}>
                  <td className="col-fit px-4 text-[#141917] dark:text-foreground">{d.patientName}</td>
                  <td className="col-fit px-3">{d.who}</td>
                  <td className="col-name px-3 py-2">
                    <p>{d.lines.map((l) => `${l.quantity} × ${l.name}`).join(", ")}</p>
                    {d.flags.map((f) => (
                      <p key={f} className={MUTED}>
                        {f}
                      </p>
                    ))}
                  </td>
                  <td className={`col-fit px-3 font-mono text-[12px] ${MUTED}`}>{when.format(d.dispensedAt)}</td>
                  <td className="col-fit px-4 text-right">
                    <ReconciledButton dispenseId={d.id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {blocks && blocks.length > 0 ? (
        <BlocksPanel kind="receipt" rows={blocks} title="Receipt number blocks" note="200 per cashier PC. “Used” counts receipts that have arrived; a PC offline may have printed more." />
      ) : null}
      {hospitalBlocks && hospitalBlocks.length > 0 ? (
        <BlocksPanel kind="hospital" rows={hospitalBlocks} title="Hospital number blocks" note="50 per registering PC. “Used” counts patients that have arrived; a PC offline may have registered more." />
      ) : null}
      <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
        <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
          <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Internet outages</h2>
          <p className="truncate text-[13px] text-[#4A524E] dark:text-muted-foreground">As each PC saw it. A PC that was switched off saw nothing.</p>
        </div>
        {months === null ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">The outage log isn&apos;t set up on this database yet (scripts/migrate-step54.ts).</p>
        ) : months.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">No outages recorded.</p>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
              <tr>
                <th className="col-name px-4 py-2.5">Month</th>
                <th className="col-fit px-3 py-2.5 text-right">Outages</th>
                <th className="col-fit px-3 py-2.5 text-right">PCs</th>
                <th className="col-fit px-3 py-2.5 text-right">Total</th>
                <th className="col-fit px-3 py-2.5 text-right">Longest</th>
                <th className="col-fit px-4 py-2.5">Longest began</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-name px-4 font-medium text-[#141917] dark:text-foreground">{monthName(m.month)}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{m.outages}</td>
                  <td className="col-fit px-3 text-right tabular-nums text-[#4A524E] dark:text-muted-foreground">{m.devices}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{minutes(m.totalMinutes)}</td>
                  <td className="col-fit px-3 text-right tabular-nums">{minutes(m.longestMinutes)}</td>
                  <td className="col-fit px-4 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{when.format(m.longestAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
