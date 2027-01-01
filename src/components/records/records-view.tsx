"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  Filter,
  Trash2,
  Eye,
  Share2,
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  Pill,
  FileText,
  RotateCcw,
  Loader2,
  Calendar,
  UserCheck,
  AlertTriangle,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FORM_ROUTES, FORM_TYPE_LABELS } from "@/lib/routes";
import { formatDate } from "@/lib/date";
import type { SearchResultRecord } from "@/lib/search";
import { softDeleteRecord, bulkSoftDeleteRecords } from "@/lib/actions/records-actions";
import { PdfPreviewDialog } from "@/components/forms/pdf-preview-dialog";
import { ShareDialog } from "@/components/forms/share-dialog";
import { BulkSendToColleaguePanel } from "@/components/records/bulk-send-panel";
import { PageHeader } from "@/components/layout/page-header";
import { toast } from "sonner";

type Props = {
  isSuperAdmin: boolean;
  currentUserId: string;
  adminUsers: { id: string; name: string; email: string }[];
};

export function RecordsView({ isSuperAdmin, currentUserId, adminUsers }: Props) {
  const router = useRouter();

  // Search & Filter State
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [formType, setFormType] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [createdBy, setCreatedBy] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(20);

  // Data state
  const [records, setRecords] = useState<SearchResultRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [showBulkSendModal, setShowBulkSendModal] = useState(false);

  // Single Delete State
  const [deleteTarget, setDeleteTarget] = useState<SearchResultRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Preview & Share Modals
  const [previewTarget, setPreviewTarget] = useState<SearchResultRecord | null>(null);
  const [shareTarget, setShareTarget] = useState<SearchResultRecord | null>(null);

  // ~300ms Search Debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  // Fetch records
  const fetchRecords = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (debouncedQuery) params.set("q", debouncedQuery);
      if (formType !== "all") params.set("type", formType);
      if (status !== "all") params.set("status", status);
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);
      if (createdBy) params.set("createdBy", createdBy);
      params.set("page", page.toString());
      params.set("limit", limit.toString());

      const res = await fetch(`/api/records/search?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setRecords(data.items || []);
        setTotal(data.total || 0);
        setTotalPages(data.totalPages || 1);
      }
    } catch (err) {
      console.error("Failed to fetch records:", err);
      toast.error("Failed to load records");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, [debouncedQuery, formType, status, startDate, endDate, createdBy, page, limit]);

  // Select all handler
  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(records.map((r) => r.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  // Soft delete single
  const handleConfirmSingleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await softDeleteRecord(deleteTarget.id);
      toast.success("Record moved to Trash");
      setDeleteTarget(null);
      fetchRecords();
    } catch (err) {
      console.error("Delete failed:", err);
      toast.error("Failed to delete record");
    } finally {
      setDeleting(false);
    }
  };

  // Bulk soft delete
  const handleConfirmBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    setBulkDeleting(true);
    try {
      const res = await bulkSoftDeleteRecords(selectedIds);
      toast.success(`${res.count} record(s) moved to Trash`);
      setSelectedIds([]);
      setShowBulkDeleteModal(false);
      fetchRecords();
    } catch (err) {
      console.error("Bulk delete failed:", err);
      toast.error("Failed to delete selected records");
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleResetFilters = () => {
    setQuery("");
    setDebouncedQuery("");
    setFormType("all");
    setStatus("all");
    setStartDate("");
    setEndDate("");
    setCreatedBy("");
    setPage(1);
  };

  const getFormIcon = (type: string) => {
    switch (type) {
      case "lab":
        return <FlaskConical className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
      case "prescription":
        return <Pill className="h-4 w-4 text-blue-600 dark:text-blue-400" />;
      case "medical_report":
        return <FileText className="h-4 w-4 text-amber-600 dark:text-amber-400" />;
      default:
        return null;
    }
  };

  const isFiltered =
    query || formType !== "all" || status !== "all" || startDate || endDate || createdBy;

  const FIELD = "h-9 shrink-0 rounded-md border border-[#E3E6E4] bg-white px-2.5 text-[13px] text-[#141917] focus:outline-none focus:ring-2 focus:ring-[#086639]/15 dark:border-border dark:bg-background dark:text-foreground";
  const ICON_BTN = "inline-flex h-8 w-8 items-center justify-center rounded-md text-[#767E7A] hover:bg-[#F7F8F7] hover:text-[#141917] dark:hover:bg-muted dark:hover:text-foreground";
  const allSelected = selectedIds.length === records.length && records.length > 0;

  // Step 45 (docs/UI.md rules 1, 2, 4): header on one row, no description line, filters on one row
  // without labels above them, and records as ~50px table rows at every width.
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader
        title="Medical records"
        count={total}
        search={
          <label className="relative block">
            <span className="sr-only">Search records</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#767E7A]" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Patient, hospital no., prescriber, drug"
              className="h-9 pl-8 text-[13px]"
            />
          </label>
        }
        actions={
          isSuperAdmin ? (
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href="/records/trash">
                <Trash2 className="h-4 w-4" /> Trash bin
              </Link>
            </Button>
          ) : null
        }
      />

      <section className="@container overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card">
        <div className="flex items-center gap-2 border-b border-[#EEF0EF] p-3 dark:border-border">
          <select aria-label="Form type" value={formType} onChange={(e) => { setFormType(e.target.value); setPage(1); }} className={FIELD}>
            <option value="all">All form types</option>
            <option value="lab">Lab requests</option>
            <option value="prescription">Prescriptions</option>
            <option value="medical_report">Medical reports</option>
          </select>
          <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className={FIELD}>
            <option value="all">All statuses</option>
            <option value="draft">Drafts</option>
            <option value="completed">Completed</option>
          </select>
          <input type="date" aria-label="From date" title="From" value={startDate} onChange={(e) => { setStartDate(e.target.value); setPage(1); }} className={`${FIELD} w-[132px]`} />
          <span className="text-[#767E7A]" aria-hidden>–</span>
          <input type="date" aria-label="To date" title="To" value={endDate} onChange={(e) => { setEndDate(e.target.value); setPage(1); }} className={`${FIELD} w-[132px]`} />
          <select aria-label="Created by" value={createdBy} onChange={(e) => { setCreatedBy(e.target.value); setPage(1); }} className={`${FIELD} max-w-[160px]`}>
            <option value="">Created by anyone</option>
            {adminUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name || u.email}
              </option>
            ))}
          </select>
          {isFiltered ? (
            <button type="button" onClick={handleResetFilters} className={ICON_BTN} title="Clear filters" aria-label="Clear filters">
              <RotateCcw className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-b border-[#EEF0EF] bg-[#F7F8F7] px-3 py-2 text-[13px] dark:border-border dark:bg-muted/40">
            <span className="font-semibold text-[#141917] dark:text-foreground">
              {selectedIds.length} record{selectedIds.length === 1 ? "" : "s"} selected
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setShowBulkSendModal(true)} className="h-8 gap-1.5">
                <Send className="h-3.5 w-3.5" /> Send to colleagues
              </Button>
              {isSuperAdmin && (
                <Button size="sm" variant="outline" onClick={() => setShowBulkDeleteModal(true)} className="h-8 gap-1.5 text-[#B12121]">
                  <Trash2 className="h-3.5 w-3.5" /> Move to trash
                </Button>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <p className="flex items-center gap-2 px-[14px] py-3 text-[13px] text-[#767E7A]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading records…
          </p>
        ) : records.length === 0 ? (
          <p className="px-[14px] py-3 text-[13px] text-[#767E7A]">{isFiltered ? "No record matches these filters." : "No medical records yet."}</p>
        ) : (
          <>
            {/* docs/UI.md rule 19: only Patient shrinks; every other column fits its content (statuses are two short words). */}
            <table className="w-full text-left text-[13px]">
              <thead className="whitespace-nowrap bg-[#F7F8F7] text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/60 dark:text-muted-foreground">
                <tr>
                  <th className="col-fit h-8 pl-[14px] pr-1">
                    <Checkbox checked={allSelected} onCheckedChange={(checked) => handleSelectAll(Boolean(checked))} aria-label="Select all" />
                  </th>
                  <th className="col-name px-[9px]">Patient</th>
                  <th className="col-fit px-[9px]">Form</th>
                  <th className="col-fit px-[9px] @max-[1000px]:hidden">Detail</th>
                  <th className="col-fit px-[9px]">Prescriber</th>
                  <th className="col-fit px-[9px]">Date</th>
                  <th className="col-fit px-[9px]">Status</th>
                  <th className="col-fit pr-[14px]"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {records.map((record) => {
                  const isSelected = selectedIds.includes(record.id);
                  const typeLabel = FORM_TYPE_LABELS[record.type] || record.type;
                  const name = [record.patient.surname, record.patient.firstNames].filter(Boolean).join(", ");
                  return (
                    <tr key={record.id} className={isSelected ? "bg-[#E6F1EA]/60 dark:bg-emerald-500/10" : "hover:bg-[#F7F8F7] dark:hover:bg-muted/30"}>
                      <td className="col-fit py-[7px] pl-[14px] pr-1">
                        <Checkbox checked={isSelected} onCheckedChange={() => handleToggleSelect(record.id)} aria-label={`Select record for ${name}`} />
                      </td>
                      <td className="col-name px-[9px] py-[7px]">
                        <div className="truncate font-semibold text-[#141917] dark:text-foreground" title={name}>{name || <span className="font-normal text-[#A7AFAB]">No name yet</span>}</div>
                        <div className="truncate font-mono text-[12px] text-[#767E7A]">{record.patient.hospitalNumber}</div>
                      </td>
                      <td className="col-fit px-[9px] py-[7px]">
                        <span className="flex items-center gap-1.5 text-[#141917] dark:text-foreground">
                          {getFormIcon(record.type)}
                          <span>{typeLabel}</span>
                        </span>
                      </td>
                      <td className="col-fit px-[9px] py-[7px] text-[#4A524E] @max-[1000px]:hidden dark:text-muted-foreground" title={record.summarySnippet}>
                        <span className="block max-w-[220px] truncate">{record.summarySnippet}</span>
                      </td>
                      <td className="col-fit px-[9px] py-[7px] text-[#4A524E] dark:text-muted-foreground" title={record.prescriber || undefined}>
                        {record.prescriber ? <span className="block max-w-[160px] truncate">{record.prescriber}</span> : <span className="text-[#A7AFAB]">—</span>}
                      </td>
                      <td className="col-fit px-[9px] py-[7px] tabular-nums text-[#4A524E] dark:text-muted-foreground">{formatDate(record.updatedAt)}</td>
                      <td className="col-fit px-[9px] py-[7px]">
                        {record.status === "completed" ? (
                          <span className="rounded-full border border-[#086639]/25 bg-[#E6F1EA] px-2 py-0.5 text-[11px] font-semibold text-[#086639] dark:bg-emerald-500/10 dark:text-emerald-300">Completed</span>
                        ) : (
                          <span className="rounded-full border border-[#E3E6E4] bg-[#F7F8F7] px-2 py-0.5 text-[11px] font-semibold text-[#4A524E] dark:border-border dark:bg-muted dark:text-muted-foreground">Draft</span>
                        )}
                      </td>
                      <td className="col-fit py-[7px] pr-[14px]">
                        <div className="flex items-center justify-end gap-0.5">
                          <Button asChild size="sm" variant="outline" className="mr-1 h-8 px-3 text-[13px]">
                            <Link href={`${FORM_ROUTES[record.type]}?recordId=${record.id}`}>Open</Link>
                          </Button>
                          <button type="button" className={ICON_BTN} title="Preview" aria-label={`Preview ${typeLabel} for ${name}`} onClick={() => setPreviewTarget(record)}>
                            <Eye className="h-4 w-4" />
                          </button>
                          <button type="button" className={ICON_BTN} title="Share" aria-label={`Share ${typeLabel} for ${name}`} onClick={() => setShareTarget(record)}>
                            <Share2 className="h-4 w-4" />
                          </button>
                          {isSuperAdmin ? (
                            <button type="button" className={`${ICON_BTN} hover:text-[#B12121]`} title="Move to trash" aria-label={`Move ${typeLabel} for ${name} to trash`} onClick={() => setDeleteTarget(record)}>
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="flex items-center justify-between gap-3 border-t border-[#EEF0EF] px-[14px] py-2 text-[12px] text-[#767E7A] dark:border-border">
              <span className="tabular-nums">
                Showing {(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total}
              </span>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5">
                  Per page
                  <select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }} className="h-7 rounded border border-[#E3E6E4] bg-white px-1.5 text-[12px] text-[#141917] dark:border-border dark:bg-background dark:text-foreground">
                    <option value={10}>10</option>
                    <option value={20}>20</option>
                    <option value={50}>50</option>
                  </select>
                </label>
                <div className="flex items-center gap-1">
                  <Button size="icon" variant="outline" className="h-7 w-7" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <span className="px-1.5 font-semibold tabular-nums text-[#141917] dark:text-foreground">
                    {page} / {totalPages}
                  </span>
                  <Button size="icon" variant="outline" className="h-7 w-7" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Single Soft-Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open: boolean) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <AlertTriangle className="h-5 w-5" /> Move Record to Trash?
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              This record for{" "}
              <strong>
                {deleteTarget?.patient.surname}, {deleteTarget?.patient.firstNames}
              </strong>{" "}
              ({deleteTarget?.patient.hospitalNumber}) will be moved to the Trash bin. All associated public share links will be immediately revoked.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 gap-2">
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={handleConfirmSingleDelete}
              className="gap-1.5"
            >
              {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Move to Trash
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Soft-Delete Confirmation Dialog */}
      <Dialog open={showBulkDeleteModal} onOpenChange={setShowBulkDeleteModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <AlertTriangle className="h-5 w-5" /> Move {selectedIds.length} Records to Trash?
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              Are you sure you want to move <strong>{selectedIds.length} selected records</strong> to the Trash bin? All active share links associated with these records will be revoked immediately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowBulkDeleteModal(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={bulkDeleting}
              onClick={handleConfirmBulkDelete}
              className="gap-1.5"
            >
              {bulkDeleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Move Selected to Trash
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Send to Colleague(s) Dialog */}
      <Dialog open={showBulkSendModal} onOpenChange={setShowBulkSendModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-5 w-5 text-primary" /> Send Records to Colleague(s)
            </DialogTitle>
            <DialogDescription className="text-xs pt-1">
              Send the selected records to one or more colleagues via internal messages.
            </DialogDescription>
          </DialogHeader>
          <BulkSendToColleaguePanel
            formRecordIds={selectedIds}
            onSent={() => {
              setShowBulkSendModal(false);
              setSelectedIds([]);
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Document Preview Modal */}
      {previewTarget && (
        <PdfPreviewDialog
          open={Boolean(previewTarget)}
          onOpenChange={(o) => !o && setPreviewTarget(null)}
          recordId={previewTarget.id}
          filename={`${FORM_TYPE_LABELS[previewTarget.type] || previewTarget.type}_${previewTarget.patient.surname}_${previewTarget.patient.hospitalNumber.replace(/\//g, "-")}.pdf`}
          formType={previewTarget.type}
          patientName={`${previewTarget.patient.surname}, ${previewTarget.patient.firstNames}`}
          hospitalNumber={previewTarget.patient.hospitalNumber}
        />
      )}

      {/* Share Dialog Modal */}
      {shareTarget && (
        <ShareDialog
          open={Boolean(shareTarget)}
          onOpenChange={(o) => !o && setShareTarget(null)}
          recordId={shareTarget.id}
          filename={`${FORM_TYPE_LABELS[shareTarget.type] || shareTarget.type}_${shareTarget.patient.surname}_${shareTarget.patient.hospitalNumber.replace(/\//g, "-")}.pdf`}
          formType={shareTarget.type}
          patientName={`${shareTarget.patient.surname}, ${shareTarget.patient.firstNames}`}
          hospitalNumber={shareTarget.patient.hospitalNumber}
          status={shareTarget.status}
        />
      )}
    </div>
  );
}
