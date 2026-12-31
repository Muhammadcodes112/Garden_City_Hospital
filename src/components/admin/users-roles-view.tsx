"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import {
  Users,
  Shield,
  ShieldCheck,
  Search,
  Trash2,
  AlertTriangle,
  MoreVertical,
  CheckCircle,
  XCircle,
  RotateCcw,
  History,
} from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AccessCodeCard } from "@/components/admin/access-code-card";
import { formatDate } from "@/lib/date";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { ROLE_LABELS, ROLES, type Role } from "@/lib/permissions";

type AdminUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
  deletedAt: string | null;
  banned: boolean;
  status: "active" | "banned" | "deleted";
  formsCount: number;
  lastActiveAt: string | null;
  lastSignInAt: string | null;
  /** Step 37-fix: why this role looks wrong for what the account has done. Empty when it fits. */
  roleReview: string[];
};

const ROLE_LABEL = ROLE_LABELS;

const ROLE_BADGE: Record<Role, string> = {
  patient: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20",
  cashier: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  pharmacist: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20",
  doctor: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-transparent",
  nurse: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  laboratory: "bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20",
  reception: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
  super_admin: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
};

/** One line per role for the role picker (docs/UI.md rule 12). */
const ROLE_LINE: Record<Role, string> = {
  doctor: "Writes lab requests, prescriptions and reports; admits and discharges.",
  nurse: "The wards: reads the record, records vitals and medication.",
  laboratory: "Runs lab requests and enters results. Sees age, sex and lab history; no other records, no amounts.",
  reception: "Registers patients and appointments; sees balances read-only. Nothing clinical.",
  cashier: "Takes payments and folder fees, issues receipts, keeps the ledgers. Nothing clinical.",
  pharmacist: "Dispenses prescriptions and runs stock. Sees only drugs, doses and allergies.",
  super_admin: "Everything, including staff accounts, money and settings.",
  patient: "Their own portal only. No staff tools.",
};

/** Step 47: one line per role on the index; the caveats below open behind View. */
const ROLE_SUMMARY: { role: Role; line: string }[] = [
  { role: "super_admin", line: "Everything, including money, the activity log and settings." },
  { role: "doctor", line: "Writes lab requests, prescriptions and reports. Admits and discharges." },
  { role: "nurse", line: "Vitals and medication given. Reads the whole clinical record, writes no forms." },
  { role: "laboratory", line: "Works the lab queue and enters results. Sees lab requests only, and paid or not, never an amount." },
  { role: "reception", line: "Registers patients and books appointments. Sees balances, never records." },
  { role: "cashier", line: "Folder fees, payments, receipts and shifts. Nothing clinical." },
  { role: "pharmacist", line: "Receives stock, dispenses and runs stock takes. Sees prescriptions only." },
  { role: "patient", line: "Books their own appointments. Nothing else." },
];

const TIER_CARDS: { role: Role; description: string }[] = [
  { role: "patient", description: "Signs up freely, no code needed. No access to staff tools, patient records, or forms — only their own account." },
  { role: "reception", description: "Front desk. Registers patients and opens their accounts, manages appointments, sees an account's balance (read-only) and changes how it pays. Nothing clinical." },
  { role: "nurse", description: "The wards. Reads the whole clinical record, records vitals and gives medication, admits and discharges. Views prescriptions, lab requests and reports; doesn't write them." },
  { role: "laboratory", description: "The laboratory. Claims lab requests, enters results (a correction is a new entry, never an edit) and raises a request for a walk-in patient, marked as raised by the lab. Of a patient, sees identity, age, sex and their lab requests and results: no prescriptions, reports, vitals or medication. Sees whether a request is paid, never an amount." },
  { role: "doctor", description: "Clinical. Writes lab requests, prescriptions and reports, uses the workstation, admits and discharges. On an account sees only the cover type and whether it's overdue: no amounts." },
  { role: "cashier", description: "Cash desk. Takes folder fees and payments, issues and voids receipts in their own shift, keeps the account ledgers. Sees identity and money, nothing clinical. One shared account for the desk: each cashier types their name when starting a shift." },
  { role: "pharmacist", description: "Pharmacy. Receives stock, dispenses prescriptions, runs stock takes, and sees stock costs. Of the record, sees only the drugs, doses and the patient's allergies." },
  { role: "super_admin", description: "Everything, plus staff accounts, role changes, access codes, money, settings and permanent deletion." },
];

export function UsersRolesView({ nav }: { nav?: React.ReactNode }) {
  const [roleDetail, setRoleDetail] = useState<Role | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "review" | "deleted" | Role>("all");
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [confirmEmailInput, setConfirmEmailInput] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function fetchUsers() {
    try {
      const res = await fetch("/api/admin/users");
      if (res.ok) {
        const json = await res.json();
        setUsers(json.users || []);
      } else if (res.status === 403) {
        toast.error("Super Admin access required");
      }
    } catch (err) {
      console.error("Failed to fetch users:", err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchUsers();
  }, []);

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    if (confirmEmailInput.trim().toLowerCase() !== deleteTarget.email.toLowerCase()) {
      toast.error("Email confirmation does not match target email");
      return;
    }

    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/users/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmEmail: confirmEmailInput }),
      });

      if (res.ok) {
        toast.success(`Account for ${deleteTarget.email} deleted and sessions revoked.`);
        setDeleteTarget(null);
        setConfirmEmailInput("");
        fetchUsers();
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error || "Failed to delete account");
      }
    } catch {
      toast.error("Failed to delete account");
    } finally {
      setDeleting(false);
    }
  }

  const [roleTarget, setRoleTarget] = useState<AdminUser | null>(null);
  // Step 44: nothing is chosen until the admin picks; the current role can't be picked.
  const [newRole, setNewRole] = useState<Role | "">("");
  const [reason, setReason] = useState("");
  const [updatingRole, setUpdatingRole] = useState(false);

  function openRoleDialog(u: AdminUser) {
    setRoleTarget(u);
    setNewRole("");
    setReason("");
  }

  const [restoringId, setRestoringId] = useState<string | null>(null);

  async function handleRestore(u: AdminUser) {
    setRestoringId(u.id);
    try {
      const res = await fetch(`/api/admin/users/${u.id}/restore`, {
        method: "POST",
      });
      if (res.ok) {
        toast.success(`Account for ${u.email} restored and unbanned successfully.`);
        fetchUsers();
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error || "Failed to restore account");
      }
    } catch {
      toast.error("Failed to restore account");
    } finally {
      setRestoringId(null);
    }
  }

  async function handleRoleConfirm() {
    if (!roleTarget) return;
    const isRestoring = roleTarget.status === "deleted" || roleTarget.status === "banned";
    if (!newRole || (!isRestoring && newRole === roleTarget.role)) {
      toast.error("Pick a different role, or close this dialog");
      return;
    }
    if (!reason.trim()) {
      toast.error("A reason is required");
      return;
    }

    setUpdatingRole(true);
    try {
      const res = await fetch(`/api/admin/users/${roleTarget.id}/role`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: newRole, reason: reason.trim() }),
      });

      if (res.ok) {
        const json = await res.json();
        toast.success(`${json.user.email} is now ${ROLE_LABEL[newRole as Role]}${isRestoring ? " and has been restored" : ""}.`);
        setRoleTarget(null);
        fetchUsers();
      } else {
        const json = await res.json().catch(() => null);
        toast.error(json?.error || "Failed to update role");
      }
    } catch {
      toast.error("Failed to update role");
    } finally {
      setUpdatingRole(false);
    }
  }

  const counts = useMemo(() => {
    const c = Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<Role, number>;
    for (const u of users) {
      if (u.status === "deleted") continue;
      c[u.role] = (c[u.role] || 0) + 1;
    }
    return c;
  }, [users]);

  const reviewCount = users.filter((u) => u.roleReview.length > 0).length;
  const deletedCount = users.filter((u) => u.status === "deleted").length;

  const filteredUsers = users.filter((u) => {
    const q = search.toLowerCase().trim();
    const matchesSearch = u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
    const matchesRole =
      roleFilter === "all" || (roleFilter === "review" ? u.roleReview.length > 0 : roleFilter === "deleted" ? u.status === "deleted" : u.role === roleFilter && u.status !== "deleted");
    return matchesSearch && matchesRole;
  });

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Steps 46–47: Settings' title and its tabs live in the app bar. Step 61: the account
          search filters the accounts table, so it sits on that panel, not in the app bar. */}
      <PageHeader title="Settings" nav={nav} />

      {/* Step 47: what each role does, as a table (one line each; the detail is behind View). */}
      <section className="overflow-hidden rounded-[10px] border border-[#E3E6E4] bg-white dark:border-border dark:bg-card" aria-label="Roles" data-roles-table>
        <table className="w-full text-left text-[13px]">
          <thead className="whitespace-nowrap bg-[#F7F8F7] text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/60 dark:text-muted-foreground">
            <tr>
              <th className="col-fit h-8 px-[9px] pl-[14px]">Role</th>
              <th className="col-fit px-[9px] text-right">Accounts</th>
              <th className="col-name px-[9px]">What they can do</th>
              <th className="col-fit pr-[14px]"><span className="sr-only">View</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
            {ROLE_SUMMARY.map(({ role, line }) => (
              <tr key={role} className="h-[45px]">
                <td className="col-fit px-[9px] pl-[14px]">
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${ROLE_BADGE[role]}`}>
                    {role === "super_admin" && <Shield className="h-3 w-3" />}
                    {ROLE_LABEL[role].toUpperCase()}
                  </span>
                </td>
                <td className={`col-fit px-[9px] text-right tabular-nums ${!loading && counts[role] === 0 ? "font-normal text-[#767E7A]" : "font-semibold text-foreground"}`}>
                  {loading ? "…" : counts[role]}
                </td>
                <td className="col-name px-[9px] text-[#4A524E] dark:text-muted-foreground">
                  {/* Step 61: an ellipsis, never clipped mid-word; the whole line on hover. */}
                  <span className="block truncate" title={line}>{line}</span>
                </td>
                <td className="col-fit pr-[14px] text-right">
                  <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-[12px]" onClick={() => setRoleDetail(role)} aria-label={`View what ${ROLE_LABEL[role]} can do`}>
                    View
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Step 61: the access code sits beside the accounts only from 1280px; narrower, it goes below, so the accounts table keeps its room. */}
      <div className="grid grid-cols-1 items-start gap-4 min-[1280px]:grid-cols-[minmax(0,1fr)_400px]">
      <div className="min-w-0 space-y-3 rounded-[10px] border border-[#E3E6E4] bg-white p-4 dark:border-border dark:bg-card">
        {/* docs/UI.md rule 1: one row, title left, the role chips beside it (rule 13: they scroll sideways). */}
        <div className="flex items-center gap-3">
        <h3 className="shrink-0 whitespace-nowrap text-base font-bold text-foreground">
          All accounts <span className="ml-1 text-[13px] font-semibold tabular-nums text-[#767E7A]">{loading ? "" : users.length}</span>
        </h3>
        <div className="scrollbar-none flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {(["all", "review", "patient", ...ROLES.filter((r) => r !== "patient"), "deleted"] as const).map((r) => {
            if (r === "review" && reviewCount === 0) return null;
            if (r === "deleted" && deletedCount === 0) return null;
            const on = roleFilter === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => setRoleFilter(r)}
                aria-pressed={on}
                className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  on
                    ? r === "review" ? "border-[#E8D6A8] bg-[#FBF2DF] text-[#6E4700]" : "border-[#086639] bg-[#086639] text-white"
                    : r === "review"
                      ? "border-[#E8D6A8] bg-white text-[#8A5A00] hover:bg-[#FDF9EF] dark:bg-card dark:text-amber-300"
                      : "border-[#E3E6E4] bg-white text-[#4A524E] hover:bg-[#F7F8F7] dark:border-border dark:bg-card dark:text-muted-foreground"
                }`}
              >
                {r === "all" ? "All" : r === "review" ? `Review (${reviewCount})` : r === "deleted" ? `Deleted (${deletedCount})` : ROLE_LABEL[r]}
              </button>
            );
          })}
        </div>
        <label className="relative ml-auto block w-[220px] shrink-0">
          <span className="sr-only">Search accounts</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="text" placeholder="Search by name or email" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 pl-8 text-[13px]" />
        </label>
        </div>

        {reviewCount > 0 ? (
          // Step 43: the text is ink; only the icon is amber (a sentence in amber is harder to read than what it warns about).
          <p className="flex items-center gap-2 rounded-[10px] border border-[#EBDDB6] bg-[#FDF9EF] px-3 py-2 text-[13px] text-[#4A524E] dark:border-amber-500/30 dark:bg-amber-500/5 dark:text-muted-foreground">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#8A5A00] dark:text-amber-300" aria-hidden />
            <span>
              <b className="font-semibold text-[#141917] dark:text-foreground">{reviewCount} account{reviewCount === 1 ? "" : "s"}</b> may have the wrong role. Nothing has been changed: check each one and change it only if it is wrong.
            </span>
          </p>
        ) : null}

        {/* Rule 4: a table at every width, 44px rows, 13px text, 9px padding. */}
        {loading ? (
          <p className="py-2 text-[13px] text-muted-foreground">Loading accounts…</p>
        ) : filteredUsers.length === 0 ? (
          <p className="py-2 text-[13px] text-muted-foreground">No account matches.</p>
        ) : (
          // Step 43/61: the table fits its container (no min-width, no sideways scroll). The account
          // column is the only one that shrinks (name and email truncate); Role, Status, Last seen
          // and the ⋮ menu fit their content.
          // Step 47: the list scrolls inside its panel so the page fits one screen (the review banner takes ~70px).
          // A REVIEW tooltip or ⋮ menu on the last row opens inside that scroll area.
          <div
            className="@container overflow-y-auto rounded-[10px] border border-[#E3E6E4] dark:border-border"
            style={{ maxHeight: `max(150px, calc(100vh - ${reviewCount > 0 ? 645 : 575}px))` }}
          >
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 z-10 whitespace-nowrap bg-[#F7F8F7] text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/60 dark:text-muted-foreground">
                <tr>
                  <th className="col-name rounded-tl-[10px] px-[9px] py-2 pl-3">Account</th>
                  <th className="col-fit px-[9px] py-2">Role</th>
                  <th className="col-fit px-[9px] py-2">Status</th>
                  <th className="col-fit px-[9px] py-2 @max-[519px]:hidden">Last seen</th>
                  <th className="col-fit rounded-tr-[10px] px-[9px] py-2 pr-3 text-right"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {filteredUsers.map((u) => (
                  // Step 43: no tint on a flagged row; the REVIEW tag is the one signal.
                  // Step 61: a deleted account stays in place, dimmed, restorable from the ⋮ menu.
                  <tr key={u.id} className={`align-middle hover:bg-[#F7F8F7] dark:hover:bg-muted/30 ${u.status === "deleted" ? "opacity-55" : ""}`}>
                    <td className="col-name px-[9px] py-[9px] pl-3">
                      <div className="truncate font-semibold text-foreground" title={u.name}>{u.name}</div>
                      <div className="truncate font-mono text-[12px] text-muted-foreground" title={u.email}>{u.email}</div>
                    </td>
                    <td className="col-fit px-[9px] py-[9px]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${ROLE_BADGE[u.role]}`}>
                          {u.role === "super_admin" && <Shield className="h-3 w-3" />}
                          {ROLE_LABEL[u.role].toUpperCase()}
                        </span>
                        {u.roleReview.length ? <ReviewTag reasons={u.roleReview} /> : null}
                      </span>
                    </td>
                    <td className="col-fit px-[9px] py-[9px]">
                      {u.status === "deleted" ? (
                        <span className="inline-flex items-center rounded-full bg-[#B12121]/10 px-2 py-0.5 text-[11px] font-semibold text-[#B12121]">Deleted</span>
                      ) : u.status === "banned" ? (
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#B12121]">
                          <XCircle className="h-3.5 w-3.5" /> Banned
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#086639] dark:text-emerald-400">
                          <CheckCircle className="h-3.5 w-3.5" /> Active
                        </span>
                      )}
                    </td>
                    {/* Rule 20: in a narrow panel Last seen drops before the account name is squeezed out. */}
                    <td className="col-fit px-[9px] py-[9px] text-muted-foreground @max-[519px]:hidden">{u.lastSignInAt ? formatDate(u.lastSignInAt) : "Never"}</td>
                    <td className="col-fit px-[9px] py-[9px] pr-3 text-right">
                      {/* Step 61: every row action in one ⋮ menu (a table never scrolls sideways). */}
                      <RowMenu
                        label={`Actions for ${u.name}`}
                        onChangeRole={() => openRoleDialog(u)}
                        onRestore={u.status === "deleted" || u.status === "banned" ? () => handleRestore(u) : undefined}
                        restoring={restoringId === u.id}
                        onDelete={
                          u.role !== "super_admin" && u.status !== "deleted"
                            ? () => {
                                setDeleteTarget(u);
                                setConfirmEmailInput("");
                              }
                            : undefined
                        }
                        activityHref={`/settings?tab=activity&actor=${encodeURIComponent(u.id)}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <AccessCodeCard />
      </div>

      {/* Step 47: a role's full description, behind View. */}
      <Dialog open={roleDetail !== null} onOpenChange={(open: boolean) => !open && setRoleDetail(null)}>
        <DialogContent className="w-[min(480px,95vw)] max-w-none">
          <DialogHeader>
            <DialogTitle>{roleDetail ? ROLE_LABEL[roleDetail] : ""}</DialogTitle>
            <DialogDescription className="text-[13px] leading-relaxed text-[#4A524E] dark:text-muted-foreground">
              {TIER_CARDS.find((t) => t.role === roleDetail)?.description}
            </DialogDescription>
          </DialogHeader>
          <p className="text-[13px] text-[#4A524E] dark:text-muted-foreground">
            {roleDetail ? `${counts[roleDetail]} account${counts[roleDetail] === 1 ? "" : "s"} hold this role.` : null}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setRoleDetail(null)}>
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (roleDetail) setRoleFilter(roleDetail);
                setRoleDetail(null);
              }}
            >
              Show these accounts
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CHANGE ROLE DIALOG (Step 44: a select, the chosen role's line below it; on the rule-18 shell) */}
      <Dialog open={Boolean(roleTarget)} onOpenChange={(open: boolean) => !open && setRoleTarget(null)}>
        <DialogContent className="w-[min(480px,95vw)] max-w-none">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-base font-bold">
              <ShieldCheck className="h-5 w-5 text-primary" /> Change role — {roleTarget?.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              <span className="font-mono text-foreground">{roleTarget?.email}</span> is currently{" "}
              <strong className="text-foreground">{roleTarget ? ROLE_LABEL[roleTarget.role] : ""}</strong>.
            </DialogDescription>
          </DialogHeader>

          {roleTarget && (roleTarget.status === "deleted" || roleTarget.status === "banned") ? (
            <p className="rounded-[10px] border border-[#EBDDB6] bg-[#FDF9EF] p-2.5 text-[12px] leading-relaxed text-[#4A524E] dark:border-amber-500/30 dark:bg-amber-500/5 dark:text-muted-foreground">
              <strong className="text-[#141917] dark:text-foreground">This account is {roleTarget.status}.</strong> Changing its role also restores it, so the person can sign in straight away.
            </p>
          ) : null}

          {roleTarget?.roleReview.length ? (
            <div className="rounded-[10px] border border-[#EBDDB6] bg-[#FDF9EF] p-2.5 text-[12px] text-[#4A524E] dark:border-amber-500/30 dark:bg-amber-500/5 dark:text-muted-foreground">
              <p className="flex items-center gap-1.5 font-semibold text-[#141917] dark:text-foreground">
                <AlertTriangle className="h-3.5 w-3.5 text-[#8A5A00] dark:text-amber-300" aria-hidden /> Why this account is flagged
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {roleTarget.roleReview.map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="new-role" className="text-xs font-semibold">New role</Label>
            <select
              id="new-role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as Role)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-[13px] text-foreground"
            >
              <option value="" disabled>
                Choose a role
              </option>
              {(["doctor", "nurse", "laboratory", "reception", "cashier", "pharmacist", "super_admin", "patient"] as const).map((r) => (
                <option key={r} value={r} disabled={roleTarget?.role === r}>
                  {roleTarget?.role === r ? `${ROLE_LABEL[r]} — current role` : ROLE_LABEL[r]}
                </option>
              ))}
            </select>
            {newRole ? (
              <p className="rounded-[7px] bg-[#F4F7F5] px-2.5 py-2 text-[12px] text-[#4A524E] dark:bg-muted/50 dark:text-muted-foreground">{ROLE_LINE[newRole]}</p>
            ) : (
              <p className="text-[12px] text-[#767E7A] dark:text-muted-foreground">Pick a role to see what it changes</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reason" className="text-xs font-semibold">
              Reason <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why is this role changing?"
              className="text-xs"
              rows={2}
            />
            <p className="text-[12px] text-[#767E7A] dark:text-muted-foreground">This change is recorded in the activity log with your name.</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setRoleTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="bg-[#086639] text-white hover:bg-[#053B22] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] disabled:opacity-100"
              disabled={updatingRole || !newRole || !reason.trim()}
              onClick={handleRoleConfirm}
            >
              {updatingRole
                ? "Updating..."
                : roleTarget?.status === "deleted" || roleTarget?.status === "banned"
                ? "Restore & Update Role"
                : "Confirm role change"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DELETE CONFIRMATION DIALOG */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open: boolean) => !open && setDeleteTarget(null)}>
        <DialogContent className="w-[min(480px,95vw)] max-w-none">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-base font-bold">
              <AlertTriangle className="h-5 w-5 text-destructive" /> Delete Account
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground leading-relaxed">
            This action will <strong>revoke all active sessions</strong> for <strong>{deleteTarget?.name}</strong> immediately and soft-delete the account. Medical records created by them (if any) will be <strong>retained for compliance</strong>.
          </p>
          <div className="space-y-2">
            <Label htmlFor="confirmEmail" className="text-xs font-semibold text-foreground">
              Type <span className="font-mono font-bold text-destructive">{deleteTarget?.email}</span> to confirm:
            </Label>
            <Input
              id="confirmEmail"
              type="email"
              placeholder={deleteTarget?.email}
              value={confirmEmailInput}
              onChange={(e) => setConfirmEmailInput(e.target.value)}
              className="text-xs font-mono"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting || confirmEmailInput.trim().toLowerCase() !== deleteTarget?.email.toLowerCase()}
              onClick={handleDeleteConfirm}
            >
              {deleting ? "Deleting Account..." : "Confirm Account Deletion"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Step 43: the REVIEW tag beside the role chip. Hover, focus or tap shows the
 * reason in a dark tooltip; the Change role dialog shows it in full.
 */
function ReviewTag({ reasons }: { reasons: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        aria-label={`Review this role: ${reasons.join(" ")}`}
        className="cursor-help rounded-[4px] border border-[#E8D6A8] bg-[#FBF2DF] px-[7px] py-[2px] text-[10.5px] font-bold uppercase leading-[14px] tracking-wide text-[#8A5A00] outline-none focus-visible:ring-2 focus-visible:ring-[#8A5A00]/30 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
      >
        Review
      </button>
      <span
        role="tooltip"
        className={`pointer-events-none absolute left-0 top-[calc(100%+6px)] z-30 w-[230px] whitespace-normal rounded-[8px] bg-[#053B22] px-2.5 py-2 text-[11.5px] font-normal normal-case leading-snug tracking-normal text-white shadow-lg ${
          open ? "block" : "hidden group-hover:block group-focus-within:block"
        }`}
      >
        {reasons.join(" ")}
      </span>
    </span>
  );
}

/**
 * The ⋮ menu on a row (docs/UI.md rules 10 and 20): Change role, Restore,
 * Delete and View activity. Delete never sits on the row itself, and is confirmed.
 */
function RowMenu({
  label,
  onChangeRole,
  onRestore,
  restoring,
  onDelete,
  activityHref,
}: {
  label: string;
  onChangeRole: () => void;
  onRestore?: () => void;
  restoring: boolean;
  onDelete?: () => void;
  activityHref: string;
}) {
  // Step 61: placed against the window (position: fixed), so the accounts list's scroll area
  // never clips it; it opens upward when there is no room below.
  const [at, setAt] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const open = at !== null;
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  function place() {
    const r = button.current!.getBoundingClientRect();
    const right = window.innerWidth - r.right;
    return window.innerHeight - r.bottom < 190 ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 };
  }
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setAt(null);
    };
    const away = () => setAt(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-[#F7F8F7] dark:hover:bg-muted";
  const pick = (fn: () => void) => () => {
    setAt(null);
    fn();
  };
  return (
    <div ref={ref} className="relative inline-block">
      <Button ref={button} type="button" size="sm" variant="outline" className="h-8 w-8 p-0" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setAt(open ? null : place())}>
        <MoreVertical className="h-4 w-4" />
      </Button>
      {at ? (
        <div role="menu" style={at} className="fixed z-50 min-w-[180px] rounded-[10px] border border-[#E3E6E4] bg-white py-1 text-[#141917] shadow-lg dark:border-border dark:bg-card dark:text-foreground">
          <button type="button" role="menuitem" className={item} onClick={pick(onChangeRole)}>
            <ShieldCheck className="h-3.5 w-3.5" /> Change role
          </button>
          {onRestore ? (
            <button type="button" role="menuitem" className={item} disabled={restoring} onClick={pick(onRestore)}>
              <RotateCcw className="h-3.5 w-3.5" /> {restoring ? "Restoring…" : "Restore"}
            </button>
          ) : null}
          {onDelete ? (
            <button type="button" role="menuitem" className={`${item} text-[#B12121]`} onClick={pick(onDelete)}>
              <Trash2 className="h-3.5 w-3.5" /> Delete…
            </button>
          ) : null}
          <Link role="menuitem" href={activityHref} className={item} onClick={() => setAt(null)}>
            <History className="h-3.5 w-3.5" /> View activity
          </Link>
        </div>
      ) : null}
    </div>
  );
}
