import Link from "next/link";
import { Search } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { SLOT_HOURS, isFebrile } from "@/lib/ward-schedule";
import { OBSERVATIONS_DUE_HOURS } from "@/lib/ward";
import type { RoleDashboard, TodayAppointment, WardDose } from "@/lib/role-dashboards";
import { BUTTON, Cell, Chip, DashHeader, Empty, FigureBand, MUTED, Name, OVERDUE, ATTENTION, PANEL, PRIMARY, Panel, Row, Table, TwoColumns, n } from "./dash-ui";
import { cn } from "@/lib/utils";
import { DoctorQuickActions } from "./doctor-quick-actions";
import { StartConsultation } from "./start-consultation";
import { ClaimButton, PaymentChip } from "@/components/lab/lab-bits";
import { ageSex } from "@/lib/lab/labels";

/** Step 41: one dashboard per role, each opening on the question that role asks first. */
export function RoleDashboardView({ data, todayLabel }: { data: RoleDashboard; todayLabel: string }) {
  switch (data.role) {
    case "reception":
      return <Reception d={data} date={todayLabel} />;
    case "doctor":
      return <Doctor d={data} date={todayLabel} />;
    case "nurse":
      return <Nurse d={data} date={todayLabel} />;
    case "cashier":
      return <Cashier d={data} date={todayLabel} />;
    case "pharmacist":
      return <Pharmacy d={data} date={todayLabel} />;
    case "laboratory":
      return <Laboratory d={data} date={todayLabel} />;
    case "super_admin":
      return <Super d={data} date={todayLabel} />;
  }
}

type Of<R extends RoleDashboard["role"]> = Extract<RoleDashboard, { role: R }>;

const Page = ({ children }: { children: React.ReactNode }) => <div className="mx-auto max-w-[1400px] space-y-4">{children}</div>;

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });
}

/** "09:14" today, else "24/12 09:14". */
function when(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  return day === today ? time(iso) : `${day.slice(8, 10)}/${day.slice(5, 7)} ${time(iso)}`;
}

const STATUS: Record<string, string> = {
  booked: "Booked",
  arrived: "Waiting",
  in_consultation: "With doctor",
  completed: "Seen",
  no_show: "No show",
};

function StatusChip({ status }: { status: string }) {
  return <Chip tone={status === "arrived" ? "attention" : status === "completed" ? "green" : "grey"}>{STATUS[status] ?? status}</Chip>;
}

function bedOf(w: { ward: string; bed: string | null }): string {
  return w.bed ? `${w.ward} · ${w.bed}` : w.ward;
}

// ---------------------------------------------------------------------------

function Reception({ d, date }: { d: Of<"reception">; date: string }) {
  return (
    <Page>
      <DashHeader title="Reception" date={date} />
      {/* Step 42: search and figures in ONE card, under 185px, so the lists start high. */}
      <section className={`${PANEL} overflow-hidden`} data-testid="reception-header">
        <form action="/patients" method="get" className="flex items-center gap-2.5 p-3" role="search">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Find a patient</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#767E7A]" aria-hidden />
            <input
              name="q"
              type="search"
              autoFocus
              autoComplete="off"
              placeholder="Find a patient — name, hospital number or phone"
              className="w-full rounded-[8px] border border-[#E3E6E4] bg-white py-2 pl-9 pr-3 text-[14px] text-[#141917] outline-none placeholder:text-[#767E7A] focus:border-[#086639] focus:ring-2 focus:ring-[#086639]/15 dark:border-border dark:bg-card dark:text-foreground"
            />
          </label>
          <Link href="/patients?register=1" className={PRIMARY}>
            Register patient
          </Link>
        </form>
        <div className="border-t border-[#EEF0EF] dark:border-border">
          <FigureBand
            bare
            figures={[
              { label: "Registered today", value: n(d.registeredToday), n: d.registeredToday },
              { label: "Appointments today", value: n(d.appointmentsToday), n: d.appointmentsToday },
              { label: "Awaiting folder payment", value: n(d.awaitingFolders), n: d.awaitingFolders, tone: "attention", note: d.awaitingFolders ? "at the cashier" : undefined },
              { label: "Currently admitted", value: n(d.admitted), n: d.admitted },
            ]}
          />
        </div>
      </section>
      <TwoColumns>
        <Panel title="Recently registered" href="/patients" linkText="Patients">
          {d.recent.length === 0 ? (
            <Empty>No one has been registered yet.</Empty>
          ) : (
            <Table head={[{ label: "Name" }, { label: "Hospital no", width: "136px" }, { label: "Cover", width: "128px" }, { label: "When", width: "104px" }, { label: "", width: "84px" }]}>
              {d.recent.map((p) => (
                <Row key={p.id}>
                  <Cell>
                    <Name>{p.name}</Name>
                  </Cell>
                  <Cell mono>{p.hospitalNo}</Cell>
                  <Cell>
                    <SchemeChip scheme={p.scheme} arrangement={p.arrangement} companyName={p.companyName} schemeValidTo={p.schemeValidTo} />
                  </Cell>
                  <Cell mono muted>
                    {when(p.registeredAt)}
                  </Cell>
                  <Cell align="right">
                    <Link href={`/patients?open=${p.id}`} className={BUTTON}>
                      Open
                    </Link>
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
        <AppointmentsPanel rows={d.appointments} />
      </TwoColumns>
    </Page>
  );
}

function AppointmentsPanel({ rows }: { rows: TodayAppointment[] }) {
  return (
    <Panel title="Today's appointments" count={rows.length} href="/appointments" linkText="Appointments">
      {rows.length === 0 ? (
        <Empty>No appointments today.</Empty>
      ) : (
        <Table head={[{ label: "Time", width: "62px" }, { label: "Patient" }, { label: "Doctor" }, { label: "Status", width: "98px" }]}>
          {rows.map((a) => (
            <Row key={a.id}>
              <Cell mono>{a.time}</Cell>
              <Cell>
                <Name>{a.patientName}</Name>
              </Cell>
              <Cell muted title={a.doctorName}>
                {a.doctorName}
              </Cell>
              <Cell>
                <StatusChip status={a.status} />
              </Cell>
            </Row>
          ))}
        </Table>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

function Doctor({ d, date }: { d: Of<"doctor">; date: string }) {
  return (
    <Page>
      <DashHeader title="Doctor" date={date} />
      {/* Step 61: what a doctor writes, first: Prescription (R), Lab request (L), Medical report (M). */}
      <DoctorQuickActions />
      <FigureBand
        figures={[
          { label: "Appointments today", value: n(d.appointments.length), n: d.appointments.length, note: d.ownList ? undefined : "the whole clinic" },
          { label: "Admitted under you", value: n(d.admittedUnder.length), n: d.admittedUnder.length },
          // Step 61: lab results in on their requests that they haven't opened yet.
          { label: "Results to review", value: n(d.resultsToReview), n: d.resultsToReview, tone: "attention", note: d.resultsToReview ? "lab results in" : undefined },
          { label: "Forms this week", value: n(d.formsThisWeek), n: d.formsThisWeek },
        ]}
      />
      <TwoColumns>
        <Panel title="Today's clinic" count={d.appointments.length} href="/appointments" linkText="Appointments">
          {d.appointments.length === 0 ? (
            <Empty>No one is booked to see you today.</Empty>
          ) : (
            <Table head={[{ label: "Time", width: "62px" }, { label: "Patient" }, { label: "Reason" }, { label: "Status", width: "98px" }, { label: "", width: "84px" }]}>
              {d.appointments.map((a) => (
                <Row key={a.id}>
                  <Cell mono>{a.time}</Cell>
                  <Cell>
                    <Name>{a.patientName}</Name>
                  </Cell>
                  <Cell muted title={a.reason ?? undefined}>
                    {a.reason || "—"}
                  </Cell>
                  <Cell>
                    <StatusChip status={a.status} />
                  </Cell>
                  <Cell align="right">{a.status === "arrived" ? <StartConsultation appointmentId={a.id} /> : null}</Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
        <Panel title="Admitted under you" count={d.admittedUnder.length} href="/admissions" linkText="Admissions">
          {d.admittedUnder.length === 0 ? (
            <Empty>No one is admitted under you.</Empty>
          ) : (
            <Table head={[{ label: "Patient" }, { label: "Bed", width: "38%" }, { label: "Since", width: "88px" }]}>
              {d.admittedUnder.map((w) => (
                <Row key={w.admissionId}>
                  <Cell>
                    <Name>{w.patientName}</Name>
                  </Cell>
                  <Cell muted title={bedOf(w)}>
                    {bedOf(w)}
                  </Cell>
                  <Cell mono muted>
                    {formatDate(w.admittedAt)}
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
      </TwoColumns>
    </Page>
  );
}

// ---------------------------------------------------------------------------

function slotTime(d: WardDose): string {
  return `${String(SLOT_HOURS[d.slot]).padStart(2, "0")}:00`;
}

function Nurse({ d, date }: { d: Of<"nurse">; date: string }) {
  const overdueObs = d.ward.filter((w) => w.obsOverdue);
  const due = d.doses.filter((x) => x.state === "due" || x.state === "overdue").sort((a, b) => SLOT_HOURS[a.slot] - SLOT_HOURS[b.slot]);
  const lateDoses = due.filter((x) => x.state === "overdue").length;
  return (
    <Page>
      <DashHeader title="Ward" date={date} />
      <FigureBand
        figures={[
          { label: "On the ward", value: n(d.ward.length), n: d.ward.length },
          {
            label: "Observations overdue",
            value: n(overdueObs.length),
            n: overdueObs.length,
            tone: "overdue",
            note: overdueObs.length ? overdueObs.map((w) => w.bed ?? w.patientName).join(" · ") : undefined,
          },
          { label: "Medications due this hour", value: n(due.length), n: due.length, tone: "attention", note: lateDoses ? `${lateDoses} overdue` : undefined },
          { label: "Given this shift", value: n(d.givenThisShift), n: d.givenThisShift },
        ]}
      />
      {d.ward.length === 0 ? (
        <Panel title="Ward round" href="/admissions" linkText="Admissions">
          <Empty>No one is on the ward.</Empty>
        </Panel>
      ) : (
        <TwoColumns>
          <Panel title="Ward round" count={d.ward.length} href="/vitals" linkText="Vitals">
            <Table head={[{ label: "Bed", width: "22%" }, { label: "Patient" }, { label: "Last obs", width: "96px" }, { label: "Temp", align: "right", width: "64px" }, { label: "BP", align: "right", width: "76px" }]}>
              {d.ward.map((w) => (
                <Row key={w.admissionId} tint={w.obsOverdue ? "overdue" : undefined}>
                  <Cell title={bedOf(w)}>{bedOf(w)}</Cell>
                  <Cell>
                    <Name>{w.patientName}</Name>
                  </Cell>
                  <Cell mono muted={!w.obsOverdue}>
                    {w.lastObservedAt ? (
                      when(w.lastObservedAt)
                    ) : (
                      <span className="font-sans font-medium" style={{ color: OVERDUE }}>
                        None yet
                      </span>
                    )}
                  </Cell>
                  <Cell align="right" className={isFebrile(w.temperature) ? "font-semibold" : undefined}>
                    <span style={isFebrile(w.temperature) ? { color: OVERDUE } : undefined}>{w.temperature ? `${w.temperature}°` : "—"}</span>
                  </Cell>
                  <Cell align="right">{w.bloodPressure ?? "—"}</Cell>
                </Row>
              ))}
            </Table>
            <p className={`border-t border-[#EEF0EF] px-[14px] py-2 text-[12px] ${MUTED}`}>Observations are overdue after {OBSERVATIONS_DUE_HOURS} hours.</p>
          </Panel>
          <Panel title="Doses due this hour" count={due.length} href="/medication" linkText="Medication">
            {due.length === 0 ? (
              <Empty>No dose is due this hour.</Empty>
            ) : (
              <Table head={[{ label: "Time", width: "58px" }, { label: "Patient" }, { label: "Drug", width: "44%" }]}>
                {due.map((x) => (
                  <Row key={`${x.formRecordId}-${x.itemId}-${x.slot}`} tint={x.state === "overdue" ? "attention" : undefined}>
                    <Cell mono>
                      <span style={x.state === "overdue" ? { color: ATTENTION } : undefined}>{slotTime(x)}</span>
                    </Cell>
                    <Cell>
                      <Name>{x.patientName}</Name>
                    </Cell>
                    <Cell title={[x.drug, x.directions].filter(Boolean).join(" · ")}>{x.drug}</Cell>
                  </Row>
                ))}
              </Table>
            )}
          </Panel>
        </TwoColumns>
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------

const MODE_LABELS = { cash: "Cash", transfer: "Transfer", pos: "POS", cheque: "Cheque" } as const;

function Cashier({ d, date }: { d: Of<"cashier">; date: string }) {
  const s = d.shift;
  const drawer = s ? s.openingFloatKobo + (s.split.find((m) => m.mode === "cash")?.totalKobo ?? 0) : 0;
  return (
    <Page>
      <DashHeader title="Cashier" date={date} />
      <FigureBand
        figures={[
          { label: "Cash in drawer", value: s ? formatMoney(drawer) : "No shift", n: s ? drawer : 0, note: s ? `float ${formatMoney(s.openingFloatKobo)}` : undefined },
          { label: "Transactions", value: n(s?.receiptCount ?? 0), n: s?.receiptCount ?? 0, note: s ? `since ${time(s.openedAt)}` : undefined },
          { label: "Awaiting folder payment", value: n(d.awaiting.length), n: d.awaiting.length, tone: "attention" },
          {
            label: "Billed, not paid",
            value: formatMoney(d.billedNotPaid.balanceKobo),
            n: d.billedNotPaid.balanceKobo,
            tone: "attention",
            note: d.billedNotPaid.count ? `${d.billedNotPaid.count} discharge bill${d.billedNotPaid.count === 1 ? "" : "s"}` : undefined,
          },
        ]}
      />
      <TwoColumns>
        <Panel title="Folder payments from reception" count={d.awaiting.length} href="/cashier" linkText="Cashier desk">
          {d.awaiting.length === 0 ? (
            <Empty>Every registration is paid for.</Empty>
          ) : (
            <Table head={[{ label: "Patient" }, { label: "Hospital no", width: "136px" }, { label: "Folder", width: "18%" }, { label: "Fee", align: "right", width: "100px" }, { label: "Sent", width: "104px", className: "@max-[640px]:hidden" }, { label: "", width: "140px" }]}>
              {d.awaiting.map((a) => (
                <Row key={a.accountId}>
                  <Cell>
                    <Name>{a.patientName}</Name>
                  </Cell>
                  <Cell mono>{a.hospitalNo}</Cell>
                  <Cell muted title={a.folder?.name}>
                    {a.folder?.name ?? "No folder type"}
                  </Cell>
                  <Cell align="right">{a.folder ? formatMoney(a.folder.priceKobo) : "—"}</Cell>
                  <Cell mono muted className="@max-[640px]:hidden">
                    {when(a.openedAt)}
                  </Cell>
                  <Cell align="right">
                    <Link href={`/cashier?folder=${a.accountId}`} className={BUTTON}>
                      Take payment
                    </Link>
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
        <Panel title="This shift" controls={s ? <span className={`font-mono text-[12px] ${MUTED}`}>since {time(s.openedAt)}</span> : undefined}>
          {s ? (
            <>
              {s.receiptCount === 0 ? (
                <Empty>No payments taken yet this shift.</Empty>
              ) : (
                <Table head={[{ label: "Method" }, { label: "Count", align: "right", width: "64px" }, { label: "Amount", align: "right", width: "128px" }]} maxHeight="none">
                  {s.split.map((m) => (
                    <Row key={m.mode}>
                      <Cell>{MODE_LABELS[m.mode]}</Cell>
                      <Cell align="right" className={m.count === 0 ? "text-[#A7AFAB]" : undefined}>
                        {n(m.count)}
                      </Cell>
                      <Cell align="right" className={m.totalKobo === 0 ? "text-[#A7AFAB]" : "font-medium"}>
                        {formatMoney(m.totalKobo)}
                      </Cell>
                    </Row>
                  ))}
                </Table>
              )}
              <div className="border-t border-[#EEF0EF] p-[14px] dark:border-border">
                <Link href="/cashier?close=1" className={`${BUTTON} h-10 w-full`}>
                  Close shift
                </Link>
              </div>
            </>
          ) : (
            <>
              <Empty>No shift is open. Start one at the Cashier desk to take payments.</Empty>
              <div className="px-[14px] pb-[14px]">
                <Link href="/cashier" className={`${BUTTON} h-10 w-full`}>
                  Open the Cashier desk
                </Link>
              </div>
            </>
          )}
        </Panel>
      </TwoColumns>
    </Page>
  );
}

// ---------------------------------------------------------------------------

function Pharmacy({ d, date }: { d: Of<"pharmacist">; date: string }) {
  return (
    <Page>
      <DashHeader title="Pharmacy" date={date} />
      <FigureBand
        figures={[
          { label: "Prescriptions waiting", value: n(d.queue.length), n: d.queue.length, tone: "attention" },
          { label: "At or below reorder", value: n(d.low), n: d.low, tone: "attention" },
          {
            label: "Expiring within 30 days",
            value: n(d.expiring.batches),
            n: d.expiring.batches,
            tone: "overdue",
            note: d.expiring.batches ? `${formatMoney(d.expiring.valueKobo)} at risk` : undefined,
          },
          { label: "Dispensed today", value: n(d.dispensedToday), n: d.dispensedToday },
        ]}
      />
      <TwoColumns>
        <Panel title="Dispensing queue" count={d.queue.length} href="/pharmacy" linkText="Dispensary">
          {d.queue.length === 0 ? (
            <Empty>No prescription is waiting to be dispensed.</Empty>
          ) : (
            <Table head={[{ label: "Waiting since", width: "112px" }, { label: "Patient" }, { label: "Hospital no", width: "136px" }, { label: "Items", align: "right", width: "64px" }]}>
              {d.queue.map((q) => (
                <Row key={q.prescriptionId}>
                  <Cell mono muted>
                    {when(q.waitingSince)}
                  </Cell>
                  <Cell>
                    <Name>{q.patientName}</Name>
                  </Cell>
                  <Cell mono>{q.hospitalNo}</Cell>
                  <Cell align="right">{n(q.items)}</Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
        <Panel title="Drugs needing attention" count={d.attention.length} href="/pharmacy" linkText="Stock">
          {d.attention.length === 0 ? (
            <Empty>Every stocked drug is above its reorder level and in date.</Empty>
          ) : (
            <Table head={[{ label: "Drug", width: "44%" }, { label: "Why" }]}>
              {d.attention.map((a) => (
                <Row key={a.key}>
                  <Cell title={a.name} className="font-medium">
                    {a.name}
                  </Cell>
                  <Cell title={a.issue}>
                    <span style={{ color: a.tone === "overdue" ? OVERDUE : ATTENTION }}>{a.issue}</span>
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
      </TwoColumns>
    </Page>
  );
}

// ---------------------------------------------------------------------------

/** Step 59: what's waiting (amber once anything has waited over 2 hours), then the waiting queue itself. */
function Laboratory({ d, date }: { d: Of<"laboratory">; date: string }) {
  const overdue = d.waiting.filter((w) => w.late).length;
  return (
    <Page>
      <DashHeader
        title="Laboratory"
        date={date}
        action={
          // Step 60: the lab raises its own requests from here too.
          <Link href="/lab-requests/new" className={cn(PRIMARY, "h-8")}>
            New request
          </Link>
        }
      />
      <FigureBand
        figures={[
          // Step 60: the lab's own requests for cash patients, not yet paid at the cashier.
          { label: "Awaiting payment", value: n(d.awaitingPayment), n: d.awaitingPayment },
          { label: "Waiting to run", value: n(d.waiting.length), n: overdue ? d.waiting.length : 0, tone: "attention", note: overdue ? `${n(overdue)} over 2 hours` : undefined },
          { label: "In progress", value: n(d.inProgress), n: d.inProgress },
          { label: "Completed today", value: n(d.completedToday), n: d.completedToday },
        ]}
      />
      <Panel title="Waiting" count={d.waiting.length} href="/lab-requests" linkText="Lab requests">
        {d.waiting.length === 0 ? (
          <Empty>No lab request is waiting.</Empty>
        ) : (
          <Table
            head={[
              { label: "Raised", width: "120px" },
              { label: "Patient" },
              { label: "Age/sex", width: "84px" },
              { label: "Tests requested" },
              { label: "Requested by", width: "168px" },
              { label: "Payment", width: "116px" },
              { label: "", width: "96px" },
            ]}
          >
            {d.waiting.map((w) => (
              <Row key={w.id} tint={w.late ? "attention" : undefined}>
                <Cell mono muted>
                  {when(w.raisedAt)}
                </Cell>
                <Cell>
                  <Link href={`/lab?recordId=${w.id}`} className="block truncate font-medium text-[#141917] hover:underline dark:text-foreground" title={`${w.patient.name} · ${w.patient.hospitalNumber}`}>
                    {w.patient.name}
                  </Link>
                </Cell>
                <Cell>{ageSex(w.patient)}</Cell>
                <Cell title={w.tests.join(", ")}>{w.tests.join(", ")}</Cell>
                <Cell title={w.requestedBy}>{w.requestedBy}</Cell>
                <Cell>
                  <PaymentChip chip={w.payment} />
                </Cell>
                <Cell align="right">
                  <ClaimButton recordId={w.id} />
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Panel>
    </Page>
  );
}

// ---------------------------------------------------------------------------

function Super({ d, date }: { d: Of<"super_admin">; date: string }) {
  return (
    <Page>
      <DashHeader title="Hospital today" date={date} />
      {d.unpriced.length ? (
        <Link
          href="/price-list"
          className="flex items-center gap-2 truncate rounded-[10px] border border-[#C2600C]/40 bg-[#C2600C]/[.07] px-[14px] py-2 text-[13px] text-[#141917] hover:bg-[#C2600C]/[.11] dark:text-foreground"
          title={d.unpriced.join(", ")}
        >
          <span className="font-semibold" style={{ color: ATTENTION }}>
            {d.unpriced.length} service{d.unpriced.length === 1 ? " has" : "s have"} no price:
          </span>
          <span className="truncate">{d.unpriced.join(", ")}.</span>
          <span className={`shrink-0 ${MUTED}`}>The cashier can&apos;t charge these until they have one. Set prices →</span>
        </Link>
      ) : null}
      <FigureBand
        figures={[
          { label: "Cash received today", value: formatMoney(d.cashTodayKobo), n: d.cashTodayKobo },
          { label: "Patients seen", value: n(d.patientsSeen), n: d.patientsSeen, note: d.patientsSeen ? "with a form written today" : undefined },
          { label: "On the ward", value: n(d.onWard), n: d.onWard },
          { label: "Owed to the hospital", value: formatMoney(d.owedKobo), n: d.owedKobo },
        ]}
      />
      <TwoColumns>
        <Panel title="Activity across the hospital" href="/activity" linkText="Activity log">
          {d.activity.length === 0 ? (
            <Empty>Nothing has happened yet.</Empty>
          ) : (
            <Table head={[{ label: "When", width: "92px" }, { label: "Who", width: "20%" }, { label: "What" }]}>
              {d.activity.map((a) => (
                <Row key={a.id}>
                  <Cell mono muted>
                    {when(a.at)}
                  </Cell>
                  <Cell title={a.who}>{a.who}</Cell>
                  <Cell muted title={a.summary}>
                    {a.summary}
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
        <Panel title="Needs a decision" count={d.decisions.length}>
          {d.decisions.length === 0 ? (
            <Empty>Nothing is waiting on you.</Empty>
          ) : (
            <Table head={[{ label: "", width: "64px" }, { label: "What" }]}>
              {d.decisions.map((x) => (
                <Row key={x.key}>
                  <Cell>
                    <Chip tone="attention">{x.kind}</Chip>
                  </Cell>
                  <Cell title={x.text}>
                    <Link href={x.href} className="hover:underline">
                      {x.text}
                    </Link>
                  </Cell>
                </Row>
              ))}
            </Table>
          )}
        </Panel>
      </TwoColumns>
    </Page>
  );
}
