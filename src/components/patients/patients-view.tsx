"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search,
  Filter,
  Plus,
  Download,
  FileText,
  FlaskConical,
  Pill,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Calendar,
  ExternalLink,
  UserCheck,
  FolderOpen,
  Trash2,
  ShieldAlert,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { RegisterPatientModal } from "@/components/patients/register-patient-modal";
import { LocalRegistrations } from "@/components/offline/local-registrations";
import type { PatientOutboxRecord } from "@/lib/offline/store";
import { PatientCaseFileModal, type PatientAccess, type PatientRecord } from "@/components/patients/patient-case-file-modal";
import { AwaitingPaymentChip } from "@/components/accounts/awaiting-payment-chip";
import { AccountLink } from "@/components/accounts/account-link";
import { ExportPatientsModal } from "@/components/patients/export-patients-modal";
import { BulkSendPatientFilesPanel } from "@/components/patients/bulk-send-patient-files-panel";
import { PatientReceipts, PatientVitals, RecentRecordsList } from "@/components/patients/patient-history";
import { PatientLabHistory } from "@/components/lab/patient-lab-history";
import { SchemeChip } from "@/components/patients/scheme-chip";
import { PageHeader } from "@/components/layout/page-header";
import { bulkDeletePatients } from "@/lib/actions/patients";
import { formatDate } from "@/lib/date";
import { toast } from "sonner";
import { withDoctorTitle } from "@/lib/doctor-title";

export function PatientsView({ access }: { access: PatientAccess }) {
  const isSuperAdmin = access.delete;
  const router = useRouter();
  const searchParams = useSearchParams();

  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedPatient, setSelectedPatient] = useState<PatientRecord | null>(null);

  // Filters state
  // Step 41: the reception dashboard's search lands here with ?q=.
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [activeTab, setActiveTab] = useState<string>("all");
  // Step 45: per-tab counts from the server ("unset" is the Step 25 front-desk backlog).
  const [counts, setCounts] = useState<Partial<Record<"all" | "outpatient" | "inpatient" | "awaiting" | "unset" | "drafts", number>>>({});
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  // Modals state
  // Step 41: the reception dashboard's "Register patient" (?register=1) opens the form straight away.
  const [showRegisterModal, setShowRegisterModal] = useState(() => access.register && searchParams.get("register") === "1");
  // Step 54 phase 4: a registration made offline, being corrected before it goes online.
  const [correcting, setCorrecting] = useState<PatientOutboxRecord | null>(null);
  const [showCaseFileModal, setShowCaseFileModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  // Deletion state
  const [deletingPatient, setDeletingPatient] = useState<PatientRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkSendModal, setShowBulkSendModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Fetch patients list
  const fetchPatients = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (activeTab !== "all") params.set("status", activeTab);
      params.set("page", page.toString());
      params.set("limit", "15");

      const res = await fetch(`/api/patients?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setPatients(data.items || []);
        setTotal(data.total || 0);
        setTotalPages(data.totalPages || 1);
        setCounts(data.counts || {});

        // Auto-select first patient if none selected
        if (data.items && data.items.length > 0 && !selectedPatient) {
          setSelectedPatient(data.items[0]);
        }
      }
    } catch (err) {
      console.error("Failed to fetch patients:", err);
      // Step 54 F: finding a patient on the server needs the internet; say so plainly.
      toast.error(err instanceof TypeError ? "No internet: the patient list is on the server. Patients registered on this PC are still shown here, and new ones can be registered." : "Failed to load patients");
    } finally {
      setLoading(false);
    }
  };

  const handleDeletePatient = async () => {
    if (!deletingPatient) return;
    if (!isSuperAdmin) {
      toast.error("Only Super Admin accounts can delete patient records");
      return;
    }

    setIsDeleting(true);
    try {
      const res = await fetch(`/api/patients/${deletingPatient.id}`, {
        method: "DELETE",
      });

      if (res.ok) {
        toast.success(`Patient case file ${deletingPatient.hospitalNumber} deleted successfully`);
        if (selectedPatient?.id === deletingPatient.id) {
          setSelectedPatient(null);
        }
        setDeletingPatient(null);
        fetchPatients();
      } else {
        const data = await res.json();
        toast.error(data.error || "Failed to delete patient");
      }
    } catch (err) {
      console.error(err);
      toast.error("Error deleting patient file");
    } finally {
      setIsDeleting(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? new Set(patients.map((p) => p.id)) : new Set());
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    if (!isSuperAdmin) {
      toast.error("Only Super Admin accounts can delete patient files");
      return;
    }

    setBulkDeleting(true);
    try {
      const result = await bulkDeletePatients(Array.from(selectedIds));
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(`${result.count} patient file${result.count === 1 ? "" : "s"} deleted`);
      if (selectedPatient && selectedIds.has(selectedPatient.id)) {
        setSelectedPatient(null);
      }
      setSelectedIds(new Set());
      setShowBulkDeleteModal(false);
      fetchPatients();
    } catch (err) {
      console.error("Bulk delete failed:", err);
      toast.error(err instanceof Error ? err.message : "Failed to delete selected patient files");
    } finally {
      setBulkDeleting(false);
    }
  };

  useEffect(() => {
    fetchPatients();
  }, [query, activeTab, page]);

  useEffect(() => {
    if (searchParams.get("register") === "1") router.replace("/patients");
  }, [searchParams, router]);

  // Deep link from elsewhere (e.g. the dashboard's "Open file" action): open a
  // specific patient's case file directly, even if it isn't on the current page.
  useEffect(() => {
    const openId = searchParams.get("open");
    if (!openId) return;

    (async () => {
      try {
        const res = await fetch(`/api/patients/${openId}`);
        if (res.ok) {
          const data = await res.json();
          if (data.patient) {
            setSelectedPatient(data.patient);
            setShowCaseFileModal(true);
          }
        }
      } catch (err) {
        console.error("Failed to open patient file:", err);
      } finally {
        router.replace("/patients");
      }
    })();
  }, [searchParams, router]);

  const getInitials = (surname: string, firstNames: string) => {
    const s = surname ? surname[0] : "";
    const f = firstNames ? firstNames[0] : "";
    return `${f}${s}`.toUpperCase() || "PT";
  };

  const CHIP = "inline-flex shrink-0 items-center whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide";
  const getStatusBadge = (status?: string) => {
    const st = status || "Outpatient";
    if (st.includes("Maternity") || st.includes("Admitted") || st.includes("Inpatient") || st.includes("ICU")) {
      return <span className={`${CHIP} border-[#086639]/30 bg-[#E6F1EA] text-[#053B22] dark:bg-emerald-500/10 dark:text-emerald-300`}>{st}</span>;
    }
    if (st.includes("Discharged")) {
      return <span className={`${CHIP} border-[#E3E6E4] bg-[#F7F8F7] text-[#767E7A] dark:border-border dark:bg-muted dark:text-muted-foreground`}>Discharged</span>;
    }
    return <span className={`${CHIP} border-[#E3E6E4] bg-white text-[#4A524E] dark:border-border dark:bg-transparent dark:text-muted-foreground`}>Outpatient</span>;
  };
  const shortSex = (sex?: string) => (sex ? (sex.length === 1 ? sex : sex[0].toUpperCase()) : "—");
  // The nurse's summary carries no cover fields (Step 37); show nothing rather than a guessed "cash".
  const coverChip = (p: PatientRecord, className?: string) =>
    p.scheme === undefined && p.paymentArrangement === undefined && p.accountArrangement === undefined ? null : (
      <SchemeChip scheme={p.scheme} arrangement={p.paymentArrangement ?? p.accountArrangement} companyName={p.companyName} schemeValidTo={p.schemeValidTo} className={className} />
    );

  const TABS: { id: string; label: string; count?: number }[] = [
    { id: "all", label: "All", count: counts.all },
    { id: "outpatient", label: "Outpatient", count: counts.outpatient },
    { id: "inpatient", label: "Inpatient", count: counts.inpatient },
    { id: "awaiting", label: "Awaiting payment", count: counts.awaiting },
    { id: "unset", label: "Scheme not set", count: counts.unset },
    // Step 49: a form's nameless placeholder patients live here, never in the main list; deleted after 24 hours.
    { id: "drafts", label: "Drafts", count: counts.drafts },
  ];

  // Step 45 (docs/UI.md rules 1–4): header on one row, one tab strip with its own counts and no
  // scrollbar track, ~50px rows with chips inline, and a 308px panel that fits without scrolling.
  return (
    <div className="mx-auto max-w-7xl">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_308px]">
      <div className="min-w-0 space-y-3">
      <PageHeader
        title="Patients"
        count={counts.all ?? total}
        search={
          <label className="relative block">
            <span className="sr-only">Search patients</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#767E7A]" aria-hidden />
            <Input value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Name, hospital no., phone" className="h-9 pl-8 text-[13px]" />
          </label>
        }
        actions={
          <>
            {access.export ? (
              <Button variant="outline" size="sm" onClick={() => setShowExportModal(true)} className="gap-1.5">
                <Download className="h-4 w-4" /> Export
              </Button>
            ) : null}
            {access.register ? (
              <Button size="sm" onClick={() => setShowRegisterModal(true)} className="gap-1.5 bg-[#086639] text-white hover:bg-[#053B22]">
                <Plus className="h-4 w-4" /> Register patient
              </Button>
            ) : null}
          </>
        }
      />

        {access.register ? (
          <LocalRegistrations
            onCorrect={(r) => {
              setCorrecting(r);
              setShowRegisterModal(true);
            }}
          />
        ) : null}

        <div className="@container overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card">
          {/* Step 46: the tab strip sits on the table panel. */}
          <div role="tablist" aria-label="Filter patients" className="flex items-center gap-1 overflow-x-auto border-b border-[#EEF0EF] px-2 py-1.5 [scrollbar-width:none] dark:border-border [&::-webkit-scrollbar]:hidden">
            {TABS.map((t) => {
              const on = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => { setActiveTab(t.id); setPage(1); }}
                  className={`shrink-0 whitespace-nowrap rounded-md px-2 py-1.5 text-[13px] font-semibold transition-colors ${
                    on ? "bg-[#053B22] text-white" : "text-[#4A524E] hover:bg-[#EEF0EF] hover:text-[#141917] dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground"
                  }`}
                >
                  {t.label}
                  <span className={`ml-1 tabular-nums ${on ? "text-white/75" : t.count ? "text-[#767E7A]" : "text-[#A7AFAB]"}`}>{t.count ?? "–"}</span>
                </button>
              );
            })}
          </div>

          {selectedIds.size > 0 && (
            <div className="flex items-center justify-between gap-3 border-b border-[#EEF0EF] bg-[#F7F8F7] px-3 py-2 text-[13px] dark:border-border dark:bg-muted/40">
              <span className="font-semibold text-[#141917] dark:text-foreground">
                {selectedIds.size} patient file{selectedIds.size === 1 ? "" : "s"} selected
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setShowBulkSendModal(true)} className="h-8 gap-1.5">
                  <Send className="h-3.5 w-3.5" /> Send to colleagues
                </Button>
                {isSuperAdmin && (
                  <Button size="sm" variant="outline" onClick={() => setShowBulkDeleteModal(true)} className="h-8 gap-1.5 text-[#B12121]">
                    <Trash2 className="h-3.5 w-3.5" /> Delete selected
                  </Button>
                )}
              </div>
            </div>
          )}

          {loading ? (
            <p className="flex items-center gap-2 px-[14px] py-3 text-[13px] text-[#767E7A]">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading patients…
            </p>
          ) : patients.length === 0 ? (
            <p className="px-[14px] py-3 text-[13px] text-[#767E7A]">{query ? "No patient matches this search." : "No patients in this list."}</p>
          ) : (
            // docs/UI.md rule 19: only the patient column shrinks; status has a fixed width; the rest fit.
            <table className="w-full text-left text-[13px]">
              <thead className="whitespace-nowrap bg-[#F7F8F7] text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/60 dark:text-muted-foreground">
                <tr>
                  <th className="col-fit h-8 pl-[14px] pr-1">
                    <Checkbox
                      checked={patients.length > 0 && selectedIds.size === patients.length}
                      onCheckedChange={(checked) => toggleSelectAll(Boolean(checked))}
                      aria-label="Select all patients on this page"
                    />
                  </th>
                  <th className="col-name px-[9px]">Patient</th>
                  <th className="col-fit px-[9px] @max-[560px]:hidden">Cover</th>
                  <th className="col-fit px-[9px] @max-[720px]:hidden">Doctor</th>
                  <th className="col-fit px-[9px] @max-[640px]:hidden">Last visit</th>
                  <th className="col-status px-[9px]">Status</th>
                  <th className="col-fit pr-[14px]"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {patients.map((p) => {
                  const isSelected = selectedPatient?.id === p.id;
                  const isChecked = selectedIds.has(p.id);
                  const name = [p.firstNames, p.surname].filter(Boolean).join(" ");
                  return (
                    <tr
                      key={p.id}
                      onClick={() => setSelectedPatient(p)}
                      aria-selected={isSelected}
                      className={`cursor-pointer ${isSelected ? "bg-[#E6F1EA]/60 dark:bg-emerald-500/10" : "hover:bg-[#F7F8F7] dark:hover:bg-muted/30"}`}
                    >
                      <td className="col-fit py-[7px] pl-[14px] pr-1" onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={isChecked} onCheckedChange={() => toggleSelect(p.id)} aria-label={`Select patient file for ${name}`} />
                      </td>
                      <td className="col-name px-[9px] py-[7px]">
                        <div className="truncate font-semibold text-[#141917] dark:text-foreground" title={name}>{name || <span className="font-normal text-[#A7AFAB]">No name yet</span>}</div>
                        <div className="truncate font-mono text-[12px] text-[#767E7A]">
                          {p.hospitalNumber || "—"} · {p.age || "—"} · {shortSex(p.sex)}
                        </div>
                      </td>
                      <td className="col-fit px-[9px] py-[7px] @max-[560px]:hidden">
                        <div className="flex items-center gap-1">
                          {coverChip(p, "max-w-[180px] truncate")}
                          {p.registrationPaid === false ? <AwaitingPaymentChip className="hidden @min-[900px]:inline-flex" /> : null}
                        </div>
                      </td>
                      <td className="col-fit px-[9px] py-[7px] text-[#4A524E] @max-[720px]:hidden dark:text-muted-foreground" title={withDoctorTitle(p.doctor) || undefined}>
                        {p.doctor ? <span className="block max-w-[160px] truncate">{withDoctorTitle(p.doctor)}</span> : <span className="text-[#A7AFAB]">—</span>}
                      </td>
                      <td className="col-fit px-[9px] py-[7px] tabular-nums text-[#4A524E] @max-[640px]:hidden dark:text-muted-foreground">
                        {p.lastVisit ? formatDate(p.lastVisit) : <span className="text-[#A7AFAB]">—</span>}
                      </td>
                      <td className="col-status px-[9px] py-[7px]">{getStatusBadge(p.status)}</td>
                      <td className="col-fit py-[7px] pr-[14px] text-right" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 px-3 text-[13px]"
                          onClick={() => { setSelectedPatient(p); setShowCaseFileModal(true); }}
                          aria-label={`Open case file for ${name}`}
                        >
                          Open
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-[#EEF0EF] px-[14px] py-2 text-[12px] text-[#767E7A] dark:border-border">
            <span className="tabular-nums">
              {total === 0 ? "No patients" : `Showing ${(page - 1) * 15 + 1}–${(page - 1) * 15 + patients.length} of ${total}`}
            </span>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="outline" className="h-7 w-7" disabled={page <= 1} onClick={() => setPage((n) => n - 1)} aria-label="Previous page">
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="px-1.5 font-semibold tabular-nums text-[#141917] dark:text-foreground">{page} / {totalPages}</span>
              <Button size="icon" variant="outline" className="h-7 w-7" disabled={page >= totalPages} onClick={() => setPage((n) => n + 1)} aria-label="Next page">
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>

      </div>

        {/* Selected patient: the summary card stays under 500px; history follows in its own card. */}
        {selectedPatient ? (
          <div className="space-y-3 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
          <div className="space-y-3 rounded-[10px] border border-[#E3E6E4] bg-white p-4 dark:border-border dark:bg-card" data-patient-panel>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#086639] text-[13px] font-bold text-white">
                {getInitials(selectedPatient.surname, selectedPatient.firstNames)}
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[15px] font-bold text-[#141917] dark:text-foreground" title={`${selectedPatient.firstNames} ${selectedPatient.surname}`}>
                  {selectedPatient.firstNames} {selectedPatient.surname}
                </h2>
                <p className="truncate font-mono text-[12px] text-[#767E7A]">
                  {selectedPatient.hospitalNumber} · {selectedPatient.age ? `${selectedPatient.age} yrs` : "Age —"} · {selectedPatient.sex || "Sex —"}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {coverChip(selectedPatient)}
              {getStatusBadge(selectedPatient.status)}
              {selectedPatient.registrationPaid === false ? <AwaitingPaymentChip /> : null}
              {access.clinical ? (
                <>
                  <span className={`${CHIP} border-[#E3E6E4] bg-white text-[#4A524E] dark:border-border dark:bg-transparent dark:text-muted-foreground`}>
                    Blood {selectedPatient.bloodGroup || "—"}
                  </span>
                  <span className={`${CHIP} border-[#E3E6E4] bg-white text-[#4A524E] dark:border-border dark:bg-transparent dark:text-muted-foreground`}>
                    Genotype {selectedPatient.genotype || "—"}
                  </span>
                </>
              ) : null}
            </div>

            <AccountLink patientId={selectedPatient.id} />

            <Button onClick={() => setShowCaseFileModal(true)} className="h-9 w-full gap-1.5 bg-[#086639] text-white hover:bg-[#053B22]">
              <FolderOpen className="h-4 w-4" /> Open case file
            </Button>

            {access.clinicalWrite ? (
              <div className="flex items-center gap-1.5">
                <span className="mr-0.5 text-[12px] text-[#767E7A]">New</span>
                <Button asChild variant="outline" size="sm" className="h-8 flex-1 gap-1 px-2 text-[12px]">
                  <Link href={`/lab?patientId=${selectedPatient.id}`}><FlaskConical className="h-3.5 w-3.5" /> Lab</Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="h-8 flex-1 gap-1 px-2 text-[12px]">
                  <Link href={`/prescription?patientId=${selectedPatient.id}`}><Pill className="h-3.5 w-3.5" /> Rx</Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="h-8 flex-1 gap-1 px-2 text-[12px]">
                  <Link href={`/medical-report?patientId=${selectedPatient.id}`}><FileText className="h-3.5 w-3.5" /> Report</Link>
                </Button>
              </div>
            ) : null}

            {access.clinical ? <AllergyLine allergies={selectedPatient.allergies} /> : null}
          </div>

          {access.labHistory ? (
            <div className="rounded-[10px] border border-[#E3E6E4] bg-white p-4 dark:border-border dark:bg-card">
              <PatientLabHistory patientId={selectedPatient.id} />
            </div>
          ) : null}

          {access.ledger || access.clinical || isSuperAdmin ? (
            <div className="space-y-4 rounded-[10px] border border-[#E3E6E4] bg-white p-4 text-[13px] dark:border-border dark:bg-card">
              {access.ledger ? <PatientReceipts patientId={selectedPatient.id} /> : null}
              {access.clinical ? (
                <>
                  <PatientVitals patientId={selectedPatient.id} />
                  <div className="space-y-2 text-xs">
                    <span className="font-bold text-foreground">Recent Records</span>
                    <RecentRecordsList patientId={selectedPatient.id} />
                  </div>
                </>
              ) : null}
              {isSuperAdmin ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDeletingPatient(selectedPatient)}
                  className="h-8 w-full gap-1.5 text-[12px] text-[#B12121]"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete patient file
                </Button>
              ) : null}
            </div>
          ) : null}
          </div>
        ) : (
          <p className="rounded-[10px] border border-[#E3E6E4] bg-white p-4 text-[13px] text-[#767E7A] lg:sticky lg:top-20 dark:border-border dark:bg-card">
            Select a patient to see their summary.
          </p>
        )}
      </div>

      {/* Register New Patient Modal */}
      <RegisterPatientModal
        open={showRegisterModal}
        onOpenChange={(o) => {
          setShowRegisterModal(o);
          if (!o) setCorrecting(null);
        }}
        onRegistered={fetchPatients}
        correcting={correcting}
        clinical={access.clinicalWrite}
      />

      {/* Full Patient Case File Folder Modal */}
      {selectedPatient && (
        <PatientCaseFileModal
          key={selectedPatient.id} // Step 56: a new patient is a new case file, never the last one's state
          open={showCaseFileModal}
          onOpenChange={setShowCaseFileModal}
          patient={selectedPatient}
          onUpdated={fetchPatients}
          access={access}
        />
      )}

      {/* Export Hospital Records Modal */}
      <ExportPatientsModal
        open={showExportModal}
        onOpenChange={setShowExportModal}
      />

      {/* Bulk Send Patient Files to Colleague(s) Dialog */}
      <Dialog open={showBulkSendModal} onOpenChange={setShowBulkSendModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-5 w-5 text-primary" /> Send Patient File(s) to Colleague(s)
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              Send the selected patient files to one or more colleagues via internal messages.
            </DialogDescription>
          </DialogHeader>
          <BulkSendPatientFilesPanel
            patientIds={Array.from(selectedIds)}
            onSent={() => {
              setShowBulkSendModal(false);
              setSelectedIds(new Set());
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Confirmation Dialog (Super Admin) */}
      <Dialog open={showBulkDeleteModal} onOpenChange={setShowBulkDeleteModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-5 w-5" /> Delete {selectedIds.size} Patient File{selectedIds.size === 1 ? "" : "s"}?
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              Are you sure you want to permanently delete <strong>{selectedIds.size} selected patient file{selectedIds.size === 1 ? "" : "s"}</strong>? This will erase their case files, medical history, lab requests, prescriptions, and medical reports. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-2 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setShowBulkDeleteModal(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={bulkDeleting}
              onClick={handleConfirmBulkDelete}
              className="bg-rose-600 hover:bg-rose-700 text-white font-semibold gap-1.5"
            >
              {bulkDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Delete Selected
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Super Admin Delete Patient Confirmation Dialog */}
      <Dialog open={Boolean(deletingPatient)} onOpenChange={(open) => !open && setDeletingPatient(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-5 w-5" /> Delete Patient File
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 text-xs pt-2 text-foreground">
            <p className="leading-relaxed font-medium">
              Are you sure you want to permanently delete the patient file for{" "}
              <strong className="text-foreground font-bold">
                {deletingPatient?.firstNames} {deletingPatient?.surname}
              </strong>{" "}
              (<code className="font-mono text-xs">{deletingPatient?.hospitalNumber}</code>)?
            </p>

            <div className="rounded-md border border-rose-200 bg-rose-50 dark:bg-rose-950/40 p-3 text-rose-800 dark:text-rose-300 text-[11px] leading-relaxed">
              <strong>Warning:</strong> This will permanently erase the patient&apos;s case file, medical history, lab requests, prescriptions, and medical reports. This action cannot be undone.
            </div>

            <DialogFooter className="pt-2 gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setDeletingPatient(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isDeleting}
                onClick={handleDeletePatient}
                className="bg-rose-600 hover:bg-rose-700 text-white font-semibold gap-1.5"
              >
                {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Confirm Delete
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

    </div>
  );
}

/**
 * Step 45: "not recorded" and "none known" are different facts. Nothing written means nobody
 * asked; "None"/"NKDA" means someone asked and the answer was no. Only a real allergy is red.
 */
function AllergyLine({ allergies }: { allergies?: string }) {
  const a = (allergies ?? "").trim();
  if (!a) {
    return (
      <p className="flex items-center gap-2 rounded-md border border-[#E8D6A8] bg-[#FBF2DF] px-2.5 py-1.5 text-[12px] text-[#8A5A00]">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span><strong className="font-semibold">Allergies not recorded</strong> · ask before prescribing</span>
      </p>
    );
  }
  if (/^(none|nil|no\b|nkda|nka|n\/a\b)/i.test(a)) {
    return (
      <p className="flex items-center gap-2 rounded-md border border-[#E3E6E4] bg-[#F7F8F7] px-2.5 py-1.5 text-[12px] text-[#4A524E] dark:border-border dark:bg-muted dark:text-muted-foreground">
        <span className="font-semibold">No known allergies</span>
        <span className="truncate text-[#767E7A]" title={a}>· recorded as “{a}”</span>
      </p>
    );
  }
  return (
    <p className="flex items-start gap-2 rounded-md border border-[#B12121]/30 bg-[#FBEAEA] px-2.5 py-1.5 text-[12px] text-[#B12121] dark:bg-rose-950/40 dark:text-rose-300">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words"><strong className="font-semibold">Allergic to</strong> {a}</span>
    </p>
  );
}
