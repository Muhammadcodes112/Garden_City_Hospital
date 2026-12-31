"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConnection } from "@/components/offline/connection-pill";
import { labPatientCoverAction, saveLabRequestAction } from "@/lib/actions/lab";
import { LAB_CATEGORIES, LAB_CATEGORY_LABELS, LAB_FORM_LAYOUT, type LabCatalogueTest, type LabCategory } from "@/lib/lab/catalogue";
import type { LabDraft } from "@/lib/lab/requests";
import { formatKoboFixed } from "@/lib/money";
import { cn } from "@/lib/utils";

export type Found = { id: string; surname: string; firstNames: string; hospitalNumber: string; age?: string | null; sex?: string | null };
type Cover = { route: "cashier" | "account"; label: string };

const FIELD =
  "h-8 w-full rounded-md border border-[#E3E6E4] bg-background px-2.5 text-[13px] outline-none focus:border-[#086639] disabled:bg-[#EEF0EF] disabled:text-[#4A524E] dark:border-border";
const LABEL = "mb-0.5 block text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]";
// docs/UI.md 11: a disabled button looks disabled, not a pale version of itself.
const DISABLED = "disabled:opacity-100 disabled:border-[#E3E6E4] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]";
const NEEDS_INTERNET = "Needs the internet: the request is priced and sent on the server.";

function lagosNow(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

/**
 * Step 60: the lab's own request, on one screen. Who and why at the top
 * (three compact rows), the catalogue as the paper form lays it out, and on
 * the right what is ticked, with the total added up: nobody adds a column of
 * figures by hand. Send goes to the cashier (cash) or the account (everyone
 * else); the prices are frozen on the request when it is sent.
 *
 * Step 61: the ONE lab request form. A doctor and the lab see the same grid,
 * the same prices and the same total; the only differences are who it is
 * marked as raised by, and that Walk-in is the lab's (a doctor's patient is
 * registered). Online only: it is priced and charged on the server.
 */
export function LabRequestForm({
  tests,
  draft,
  caller,
  raisedBy,
  initialPatient = null,
}: {
  tests: LabCatalogueTest[];
  draft: LabDraft | null;
  caller: "doctor" | "laboratory";
  /** The footnote's "raised by" line: the doctor's name, or the laboratory. */
  raisedBy: string;
  /** A patient already open (from their record): the form starts against them. */
  initialPatient?: Found | null;
}) {
  const router = useRouter();
  const offline = useConnection() === "offline";
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [patient, setPatient] = useState<Found | null>(
    draft ? { id: draft.patient.id, surname: "", firstNames: draft.patient.name, hospitalNumber: draft.patient.hospitalNumber, age: draft.patient.age, sex: draft.patient.sex } : initialPatient,
  );
  const [cover, setCover] = useState<Cover | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const [surname, setSurname] = useState("");
  const [firstNames, setFirstNames] = useState("");
  const [age, setAge] = useState("");
  const [sex, setSex] = useState("");
  const [indication, setIndication] = useState(draft?.indication ?? "");
  const [collectionTime, setCollectionTime] = useState(draft?.collectionTime || lagosNow());
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<LabCategory | "all">("all");
  const [picked, setPicked] = useState<string[]>(draft?.testIds.filter((id) => tests.some((t) => t.id === id)) ?? []);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (walkIn || patient || q.trim().length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/patients?q=${encodeURIComponent(q.trim())}&limit=8&status=all`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Found[] }) => setFound((d.items ?? []).filter((p) => !p.hospitalNumber.startsWith("DRAFT-"))))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, patient, walkIn]);

  // Where it goes when sent. A walk-in is a private (cash) patient.
  useEffect(() => {
    if (!patient) return;
    let live = true;
    labPatientCoverAction(patient.id)
      .then((c) => live && setCover(c))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [patient]);
  const route: Cover["route"] | null = walkIn ? "cashier" : patient ? (cover?.route ?? null) : null;

  const byId = useMemo(() => new Map(tests.map((t) => [t.id, t])), [tests]);
  const selected = picked.map((id) => byId.get(id)).filter((t): t is LabCatalogueTest => Boolean(t));
  const total = selected.reduce((s, t) => s + t.priceKobo, 0);
  const needle = search.trim().toLowerCase();
  const shown = (c: LabCategory) =>
    tests.filter((t) => t.category === c && (!needle || t.name.toLowerCase().includes(needle) || (t.subTests ?? "").toLowerCase().includes(needle)));

  function toggle(id: string) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  }

  async function save(send: boolean) {
    if (!selected.length || busy) return;
    if (!walkIn && !patient) {
      toast.error(caller === "doctor" ? "Find the patient" : "Find the patient, or tick Walk-in");
      return;
    }
    setBusy(true);
    try {
      const res = await saveLabRequestAction({
        draftId: draft?.id ?? null,
        patientId: walkIn ? null : (patient?.id ?? null),
        walkIn: walkIn ? { surname, firstNames, age, sex } : null,
        indication,
        collectionTime,
        testIds: picked,
        send,
      });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      const v = res.value;
      const what = `${v.tests} test${v.tests === 1 ? "" : "s"}, ${formatKoboFixed(v.totalKobo)}`;
      toast.success(v.route === "draft" ? "Saved as a draft." : v.route === "cashier" ? `Sent to the cashier: ${what}.` : `Ordered: ${what}, charged to the account. It is in the lab's Waiting list.`);
      // The lab goes back to its queue; a doctor to the request (sent) or their list of lab requests (draft).
      router.push(
        caller === "laboratory"
          ? `/lab-requests?tab=${v.route === "draft" ? "drafts" : v.route === "cashier" ? "awaiting_payment" : "waiting"}`
          : v.route === "draft"
            ? "/lab"
            : `/lab?recordId=${v.id}`,
      );
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const chip = (value: LabCategory | "all", label: string) => (
    <button
      key={value}
      type="button"
      onClick={() => setCategory(value)}
      aria-pressed={category === value}
      className={cn(
        "h-7 shrink-0 whitespace-nowrap rounded-full border px-3 text-[12px] font-medium",
        category === value ? "border-[#086639] bg-[#086639] text-white" : "border-[#E3E6E4] text-[#4A524E] hover:bg-[#EEF0EF] dark:border-border dark:text-muted-foreground",
      )}
    >
      {label}
    </button>
  );

  const block = (c: LabCategory) => {
    const rows = shown(c);
    if (!rows.length) return null;
    return (
      <div key={c} className="mb-2 break-inside-avoid">
        <h3 className="flex h-[29px] items-center border-b border-[#EEF0EF] text-[11px] font-black uppercase tracking-wider text-[#086639] dark:border-border">{LAB_CATEGORY_LABELS[c]}</h3>
        {rows.map((t) => {
          const on = picked.includes(t.id);
          return (
            <label
              key={t.id}
              className={cn("flex min-h-[29px] cursor-pointer items-start gap-2 rounded px-1 py-[5px] text-[13px] leading-[19px] hover:bg-[#EEF0EF] dark:hover:bg-muted", on && "bg-[#086639]/[.06]")}
            >
              <input type="checkbox" checked={on} onChange={() => toggle(t.id)} className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-[#086639]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[#141917] dark:text-foreground">{t.name}</span>
                {t.subTests ? <span className="block text-[10.5px] leading-[14px] text-[#767E7A]">{t.subTests}</span> : null}
              </span>
              <span className="shrink-0 tabular-nums text-[12px] text-[#4A524E] dark:text-muted-foreground">{formatKoboFixed(t.priceKobo)}</span>
            </label>
          );
        })}
      </div>
    );
  };

  const columns = category === "all" ? LAB_FORM_LAYOUT : [[category]];

  return (
    <div className="flex flex-col gap-3 min-[760px]:flex-row min-[760px]:items-start">
      <div className="min-w-0 flex-1 space-y-3">
        <section className="space-y-2 rounded-[10px] border border-[#E3E6E4] bg-card p-3 dark:border-border">
          {/* Row 1: who. */}
          <div className={cn("grid items-end gap-2", caller === "laboratory" ? "grid-cols-[minmax(0,1fr)_auto_72px_104px]" : "grid-cols-[minmax(0,1fr)_72px_104px]")}>
            {walkIn ? (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="lab-surname" className={LABEL}>
                    Surname
                  </label>
                  <input id="lab-surname" className={FIELD} value={surname} onChange={(e) => setSurname(e.target.value)} autoComplete="off" />
                </div>
                <div>
                  <label htmlFor="lab-first" className={LABEL}>
                    First names
                  </label>
                  <input id="lab-first" className={FIELD} value={firstNames} onChange={(e) => setFirstNames(e.target.value)} autoComplete="off" />
                </div>
              </div>
            ) : (
              <div className="relative">
                <label htmlFor="lab-patient" className={LABEL}>
                  Patient
                </label>
                {patient ? (
                  <div className="flex h-8 items-center justify-between gap-2 rounded-md border border-[#E3E6E4] px-2.5 text-[13px] dark:border-border">
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{`${patient.firstNames} ${patient.surname}`.trim()}</span>{" "}
                      <span className="font-mono text-[12px] text-[#767E7A]">{patient.hospitalNumber}</span>
                    </span>
                    {!draft ? (
                      <button
                        type="button"
                        className="shrink-0 text-[12px] font-medium text-[#086639] hover:underline"
                        onClick={() => {
                          setPatient(null);
                          setCover(null);
                          setQ("");
                          setFound([]);
                        }}
                      >
                        Change
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <input id="lab-patient" autoFocus className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or hospital number" autoComplete="off" />
                    {q.trim().length >= 2 && found.length ? (
                      <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-[10px] border border-[#E3E6E4] bg-popover shadow-md dark:border-border">
                        {found.map((p) => (
                          <li key={p.id}>
                            <button
                              type="button"
                              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-[#EEF0EF] dark:hover:bg-muted"
                              onClick={() => {
                                setPatient(p);
                                setFound([]);
                              }}
                            >
                              <span className="truncate">
                                {p.firstNames} {p.surname}
                              </span>
                              <span className="shrink-0 font-mono text-[12px] text-[#767E7A]">{p.hospitalNumber}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                )}
              </div>
            )}
            {caller === "laboratory" ? (
            <label className={cn("flex h-8 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium", draft && "opacity-60")}>
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-[#086639]"
                checked={walkIn}
                disabled={Boolean(draft)}
                onChange={(e) => {
                  setWalkIn(e.target.checked);
                  setPatient(null);
                  setCover(null);
                }}
              />
              Walk-in
            </label>
            ) : null}
            <div>
              <label htmlFor="lab-age" className={LABEL}>
                Age
              </label>
              <input id="lab-age" className={FIELD} value={walkIn ? age : (patient?.age ?? "")} onChange={(e) => setAge(e.target.value)} disabled={!walkIn} inputMode="numeric" />
            </div>
            <div>
              <label htmlFor="lab-sex" className={LABEL}>
                Sex
              </label>
              {walkIn ? (
                <select id="lab-sex" className={FIELD} value={sex} onChange={(e) => setSex(e.target.value)}>
                  <option value="">Choose</option>
                  <option value="Female">Female</option>
                  <option value="Male">Male</option>
                </select>
              ) : (
                <input id="lab-sex" className={FIELD} value={patient?.sex ?? ""} disabled readOnly />
              )}
            </div>
          </div>
          {/* Row 2: why, and when the sample was taken. */}
          <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-2">
            <div>
              <label htmlFor="lab-indication" className={LABEL}>
                Provisional diagnosis / clinical information
              </label>
              <input id="lab-indication" className={FIELD} value={indication} onChange={(e) => setIndication(e.target.value)} maxLength={500} />
            </div>
            <div>
              <label htmlFor="lab-time" className={LABEL}>
                Time of collection
              </label>
              <input id="lab-time" type="time" className={FIELD} value={collectionTime} onChange={(e) => setCollectionTime(e.target.value)} />
            </div>
          </div>
          {/* Row 3: find a test. */}
          <input aria-label="Search tests" className={FIELD} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tests" autoComplete="off" />
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
            {chip("all", "All")}
            {LAB_CATEGORIES.map((c) => chip(c, LAB_CATEGORY_LABELS[c]))}
          </div>
        </section>

        <section className="rounded-[10px] border border-[#E3E6E4] bg-card px-3 py-2 dark:border-border">
          <div className="grid grid-cols-1 gap-x-6 min-[760px]:grid-cols-2 min-[1180px]:grid-cols-3">{columns.map((col, i) => <div key={i}>{col.map(block)}</div>)}</div>
          {LAB_CATEGORIES.every((c) => shown(c).length === 0) ? <p className="py-6 text-center text-[13px] text-[#767E7A]">No test matches &ldquo;{search.trim()}&rdquo;.</p> : null}
        </section>
      </div>

      {/* Always in view: what is ticked, and the total. */}
      <aside className="w-full shrink-0 rounded-[10px] border border-[#E3E6E4] bg-card p-3 min-[760px]:sticky min-[760px]:top-3 min-[760px]:w-[288px] dark:border-border">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[13px] font-semibold">Selected tests</h2>
          <span className="text-[12px] text-[#767E7A]">{selected.length}</span>
        </div>
        {selected.length ? (
          <ul className="mt-2 max-h-[38vh] space-y-0.5 overflow-y-auto">
            {selected.map((t) => (
              <li key={t.id} className="flex h-[26px] items-center gap-2 text-[13px]">
                <button type="button" aria-label={`Remove ${t.name}`} className="shrink-0 text-[#767E7A] hover:text-[#141917]" onClick={() => toggle(t.id)}>
                  ×
                </button>
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span className="shrink-0 tabular-nums text-[12px]">{formatKoboFixed(t.priceKobo)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[13px] text-[#767E7A]">Tick the tests to run.</p>
        )}
        <div className="mt-3 border-t border-[#EEF0EF] pt-3 dark:border-border">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Total to pay</p>
          <p className="text-[24px] font-semibold leading-tight tabular-nums text-[#141917] dark:text-foreground">{formatKoboFixed(total)}</p>
          <p className="text-[12px] text-[#767E7A]">
            {selected.length} test{selected.length === 1 ? "" : "s"}
            {route === "account" && cover ? ` · ${cover.label}: charged to the account, skips the cashier` : route === "cashier" ? " · Cash: paid at the cashier" : ""}
          </p>
        </div>
        <div className="mt-3 flex flex-col gap-2">
          {/* Step 61: cash → the cashier; an account → ordered, charged, straight to the lab's Waiting list. */}
          <Button type="button" className={cn("h-9 w-full", DISABLED)} disabled={!selected.length || busy || offline} title={offline ? NEEDS_INTERNET : undefined} onClick={() => save(true)}>
            {route === "account" ? "Order tests" : "Send to cashier"}
          </Button>
          <Button type="button" variant="outline" className={cn("h-9 w-full", DISABLED)} disabled={!selected.length || busy || offline} title={offline ? NEEDS_INTERNET : undefined} onClick={() => save(false)}>
            Save as draft
          </Button>
        </div>
        <p className="mt-2 text-[11px] leading-snug text-[#767E7A]">{offline ? NEEDS_INTERNET : `${raisedBy}.`}</p>
      </aside>
    </div>
  );
}
