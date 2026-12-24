import Link from "next/link";
import type { ReactNode } from "react";
import { formatKobo } from "@/lib/money";
import { formatDate } from "@/lib/date";
import type { RoleDashboard, TodayAppointment, WardPatient } from "@/lib/role-dashboards";
import type { AwaitingFolder } from "@/lib/registration";
import { OBSERVATIONS_DUE_HOURS } from "@/lib/role-dashboards";

/** Step 37: the dashboard for every role but super admin. A few lists, each linking to where the work is done. */
export function RoleDashboardView({ data, userName, todayLabel }: { data: RoleDashboard; userName: string; todayLabel: string }) {
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{todayLabel}</p>
        <h1 className="text-2xl font-black tracking-tight text-foreground">Welcome, {userName}</h1>
      </div>
      <div className="grid gap-4 md:grid-cols-2">{panels(data)}</div>
    </div>
  );
}

function panels(d: RoleDashboard): ReactNode {
  switch (d.role) {
    case "doctor":
      return (
        <>
          <Appointments rows={d.appointments} />
          <Ward title="Admitted patients" rows={d.admitted} href="/admissions" empty="No one is admitted." />
        </>
      );
    case "nurse":
      return (
        <>
          <Ward title="Ward list" rows={d.ward} href="/admissions" empty="No one is admitted." />
          <Ward
            title={`Observations overdue (over ${OBSERVATIONS_DUE_HOURS}h)`}
            rows={d.overdue}
            href="/admissions"
            empty="Everyone's observations are up to date."
            tone="warn"
          />
        </>
      );
    case "reception":
      return (
        <>
          <Appointments rows={d.appointments} manage />
          <Awaiting rows={d.awaiting} />
        </>
      );
    case "cashier":
      return (
        <>
          <Panel title="My shift" href="/cashier" action="Cashier desk">
            {d.shift ? (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <Stat label="Open since" value={new Date(d.shift.openedAt).toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" })} />
                <Stat label="Receipts this shift" value={String(d.shift.receiptCount)} />
                <Stat label="Taken this shift" value={formatKobo(d.shift.totalKobo)} />
                <Stat label={`Today (${d.todayReceipts} receipts)`} value={formatKobo(d.todayKobo)} />
              </dl>
            ) : (
              <div className="space-y-2 text-sm">
                <p className="text-muted-foreground">No shift open. Start one at the desk to take payments.</p>
                <Stat label={`Taken today (${d.todayReceipts} receipts)`} value={formatKobo(d.todayKobo)} />
              </div>
            )}
          </Panel>
          <Awaiting rows={d.awaiting} />
        </>
      );
    case "pharmacist":
      return (
        <>
          <Panel title={`Prescriptions to dispense (${d.queue.length})`} href="/pharmacy" action="Pharmacy">
            <List empty="Nothing waiting.">
              {d.queue.slice(0, 10).map((q) => (
                <Row key={q.prescriptionId} main={q.patientName} sub={`${q.hospitalNo} · ${q.items.length} item(s)`} right={formatDate(q.completedAt)} />
              ))}
            </List>
          </Panel>
          <Panel title={`Low stock (${d.low.length})`} href="/pharmacy" action="Stock">
            <List empty="Nothing below its reorder level.">
              {d.low.slice(0, 10).map((l) => (
                <Row key={l.id} main={l.name} right={`${l.onHand} on hand · reorder at ${l.reorderLevel}`} tone="warn" />
              ))}
            </List>
          </Panel>
          <Panel title={`Expiring in 30 days (${d.expiring.length})`} href="/pharmacy" action="Stock">
            <List empty="No batch expires in the next 30 days.">
              {d.expiring.slice(0, 10).map((e) => (
                <Row key={`${e.drugId}-${e.batchNo}`} main={e.name} sub={`Batch ${e.batchNo} · ${e.remaining} left`} right={formatDate(e.expiryDate)} tone="warn" />
              ))}
            </List>
          </Panel>
        </>
      );
  }
}

function Appointments({ rows, manage = false }: { rows: TodayAppointment[]; manage?: boolean }) {
  return (
    <Panel title={`Today's appointments (${rows.length})`} href="/appointments" action={manage ? "Manage" : "Appointments"}>
      <List empty="No appointments today.">
        {rows.map((a) => (
          <Row key={a.id} main={`${a.time} · ${a.patientName}`} sub={[a.doctorName, a.reason].filter(Boolean).join(" · ")} right={a.status.replace(/_/g, " ")} />
        ))}
      </List>
    </Panel>
  );
}

function Ward({ title, rows, href, empty, tone }: { title: string; rows: WardPatient[]; href: string; empty: string; tone?: "warn" }) {
  return (
    <Panel title={`${title} (${rows.length})`} href={href} action="Admissions">
      <List empty={empty}>
        {rows.map((w) => (
          <Row
            key={w.admissionId}
            main={w.patientName}
            sub={`${w.hospitalNo} · ${w.ward}${w.bed ? `, bed ${w.bed}` : ""}`}
            right={w.lastObservedAt ? `obs ${new Date(w.lastObservedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "short", timeStyle: "short" })}` : "no obs yet"}
            tone={tone}
          />
        ))}
      </List>
    </Panel>
  );
}

function Awaiting({ rows }: { rows: AwaitingFolder[] }) {
  return (
    <Panel title={`Awaiting folder payment (${rows.length})`}>
      <List empty="Every registration is paid.">
        {rows.map((a) => (
          <Row
            key={a.accountId}
            main={a.patientName}
            sub={`${a.hospitalNo} · registered ${formatDate(a.openedAt)}`}
            right={a.folder ? `${a.folder.name} · ${formatKobo(a.folder.priceKobo)}` : "No folder type"}
            tone="warn"
          />
        ))}
      </List>
    </Panel>
  );
}

function Panel({ title, href, action, children }: { title: string; href?: string; action?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-2xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-foreground">{title}</h2>
        {href && action ? (
          <Link href={href} className="text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            {action} →
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function List({ empty, children }: { empty: string; children: ReactNode[] }) {
  if (!children.length) return <p className="py-4 text-center text-xs text-muted-foreground">{empty}</p>;
  return <ul className="max-h-80 divide-y divide-border overflow-y-auto text-sm">{children}</ul>;
}

function Row({ main, sub, right, tone }: { main: string; sub?: string; right?: string; tone?: "warn" }) {
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <span className="min-w-0">
        <span className="block truncate font-semibold text-foreground">{main}</span>
        {sub ? <span className="block truncate text-xs text-muted-foreground">{sub}</span> : null}
      </span>
      {right ? (
        <span className={`shrink-0 text-right text-xs font-semibold ${tone === "warn" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{right}</span>
      ) : null}
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="font-mono text-base font-black text-foreground">{value}</dd>
    </div>
  );
}
