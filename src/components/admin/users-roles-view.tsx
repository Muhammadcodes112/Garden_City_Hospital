"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
  UserCog,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AccessCodeCard } from "@/components/admin/access-code-card";
import { formatDate } from "@/lib/date";
import { toast } from "sonner";
import * as DialogPrimitive from "@radix-ui/react-dialog";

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
  reception: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
  super_admin: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
};

/** One line per role for the role picker (docs/UI.md rule 12). */
const ROLE_LINE: Record<Role, string> = {
  doctor: "Writes lab requests, prescriptions and reports; admits and discharges.",
  nurse: "The wards: reads the record, records vitals and medication.",
  reception: "Registers patients and appointments; sees balances read-only. Nothing clinical.",
  cashier: "Takes payments and folder fees, issues receipts, keeps the ledgers. Nothing clinical.",
  pharmacist: "Dispenses prescriptions and runs stock. Sees only drugs, doses and allergies.",
  super_admin: "Everything, including staff accounts, money and settings.",
  patient: "Their own portal only. No staff tools.",
};

const TIER_CARDS: { role: Role; description: string }[] = [
  { role: "patient", description: "Signs up freely, no code needed. No access to staff tools, patient records, or forms — only their own account." },
  { role: "reception", description: "Front desk. Registers patients and opens their accounts, manages appointments, sees an account's balance (read-only) and changes how it pays. Nothing clinical." },
  { role: "nurse", description: "The wards. Reads the whole clinical record, records vitals and gives medication, admits and discharges. Views prescriptions, lab requests and reports; doesn't write them." },
  { role: "doctor", description: "Clinical. Writes lab requests, prescriptions and reports, uses the workstation, admits and discharges. On an account sees only the cover type and whether it's overdue: no amounts." },
  { role: "cashier", description: "Cash desk. Takes folder fees and payments, issues and voids receipts in their own shift, keeps the account ledgers. Sees identity and money, nothing clinical. One shared account for the desk: each cashier types their name when starting a shift." },
  { role: "pharmacist", description: "Pharmacy. Receives stock, dispenses prescriptions, runs stock takes, and sees stock costs. Of the record, sees only the drugs, doses and the patient's allergies." },
  { role: "super_admin", description: "Everything, plus staff accounts, role changes, access codes, money, settings and permanent deletion." },
];

export function UsersRolesView() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "review" | Role>("all");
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
  const [newRole, setNewRole] = useState<Role>("doctor");
  const [reason, setReason] = useState("");
  const [updatingRole, setUpdatingRole] = useState(false);

  function openRoleDialog(u: AdminUser) {
    setRoleTarget(u);
    setNewRole(u.role);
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
    if (!isRestoring && newRole === roleTarget.role) {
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

  const filteredUsers = users.filter((u) => {
    const q = search.toLowerCase().trim();
    const matchesSearch = u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
    const matchesRole = roleFilter === "all" || (roleFilter === "review" ? u.roleReview.length > 0 : u.role === roleFilter);
    return matchesSearch && matchesRole;
  });

  return (
    <div className="space-y-4 p-4 max-w-7xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
          <UserCog className="h-6 w-6 text-primary" /> Users &amp; Roles
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Manage every account — patients and hospital staff — and who can do what.
        </p>
      </div>

      {/* TIER CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {TIER_CARDS.map(({ role, description }) => (
          <div key={role} className="rounded-[10px] border border-[#E3E6E4] bg-white p-4 space-y-2 dark:border-border dark:bg-card">
            <div className="flex items-center justify-between">
              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${ROLE_BADGE[role]}`}>
                {role === "super_admin" && <Shield className="h-3 w-3" />}
                {ROLE_LABEL[role].toUpperCase()}
              </span>
              <span className={`text-2xl tabular-nums ${!loading && counts[role] === 0 ? "font-normal text-[#767E7A]" : "font-bold text-foreground"}`}>
                {loading ? "…" : counts[role]}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">{description}</p>
          </div>
        ))}
      </div>

      <AccessCodeCard />

      <div className="rounded-[10px] border border-[#E3E6E4] bg-white p-4 space-y-3 dark:border-border dark:bg-card">
        {/* docs/UI.md rule 1: one row, title left, control right. */}
        <div className="flex items-center justify-between gap-3">
          <h3 className="whitespace-nowrap text-base font-bold text-foreground">All accounts</h3>
          <div className="relative w-64 min-w-0">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search by name or email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-9 text-[13px]"
              aria-label="Search accounts"
            />
          </div>
        </div>

        {/* Rule 13: filter chips scroll sideways. */}
        <div className="scrollbar-none flex items-center gap-1.5 overflow-x-auto">
          {(["all", "review", "patient", ...ROLES.filter((r) => r !== "patient")] as const).map((r) => {
            if (r === "review" && reviewCount === 0) return null;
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
                {r === "all" ? "All" : r === "review" ? `Review (${reviewCount})` : ROLE_LABEL[r]}
              </button>
            );
          })}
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
          // Step 43: the table fits its container (no min-width, no sideways scroll). The account
          // column takes what is left and truncates; Forms, Joined and Last seen go below 820px
          // before the actions do. Not overflow-hidden, so the REVIEW tooltip can leave the box.
          <div className="@container rounded-[10px] border border-[#E3E6E4] dark:border-border">
            <table className="w-full text-left text-[13px]">
              <thead className="whitespace-nowrap bg-[#F7F8F7] text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/60 dark:text-muted-foreground">
                <tr>
                  <th className="rounded-tl-[10px] px-[9px] py-2 pl-3">Account</th>
                  <th className="px-[9px] py-2">Role</th>
                  <th className="px-[9px] py-2">Status</th>
                  <th className="px-[9px] py-2 @max-[819px]:hidden">Joined</th>
                  <th className="px-[9px] py-2 @max-[819px]:hidden">Last seen</th>
                  <th className="px-[9px] py-2 text-right @max-[819px]:hidden">Forms</th>
                  <th className="rounded-tr-[10px] px-[9px] py-2 pr-3 text-right"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0EF] dark:divide-border">
                {filteredUsers.map((u) => (
                  // Step 43: no tint on a flagged row; the REVIEW tag is the one signal.
                  <tr key={u.id} className="align-middle hover:bg-[#F7F8F7] dark:hover:bg-muted/30">
                    <td className="w-full max-w-0 px-[9px] py-[9px] pl-3">
                      <div className="truncate font-semibold text-foreground" title={u.name}>{u.name}</div>
                      <div className="truncate font-mono text-[12px] text-muted-foreground" title={u.email}>{u.email}</div>
                    </td>
                    <td className="whitespace-nowrap px-[9px] py-[9px]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${ROLE_BADGE[u.role]}`}>
                          {u.role === "super_admin" && <Shield className="h-3 w-3" />}
                          {ROLE_LABEL[u.role].toUpperCase()}
                        </span>
                        {u.roleReview.length ? <ReviewTag reasons={u.roleReview} /> : null}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-[9px] py-[9px]">
                      {u.status === "deleted" ? (
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#B12121]">
                          <XCircle className="h-3.5 w-3.5" /> Deleted
                        </span>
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
                    <td className="whitespace-nowrap px-[9px] py-[9px] text-muted-foreground @max-[819px]:hidden">{formatDate(u.createdAt)}</td>
                    <td className="whitespace-nowrap px-[9px] py-[9px] text-muted-foreground @max-[819px]:hidden">{u.lastSignInAt ? formatDate(u.lastSignInAt) : "Never"}</td>
                    {/* Rule 8: a zero is grey and lighter. */}
                    <td className={`px-[9px] py-[9px] text-right tabular-nums @max-[819px]:hidden ${u.formsCount === 0 ? "text-[#767E7A]" : "font-semibold text-foreground"}`}>{u.formsCount}</td>
                    <td className="whitespace-nowrap px-[9px] py-[9px] pr-3">
                      <div className="flex items-center justify-end gap-1">
                        {u.status === "deleted" || u.status === "banned" ? (
                          <Button type="button" size="sm" variant="outline" className="h-8 text-xs" disabled={restoringId === u.id} onClick={() => handleRestore(u)}>
                            <RotateCcw className="h-3.5 w-3.5 mr-1" />
                            {restoringId === u.id ? "Restoring..." : "Restore"}
                          </Button>
                        ) : null}
                        <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={() => openRoleDialog(u)}>
                          <ShieldCheck className="h-3.5 w-3.5 mr-1" /> Change role
                        </Button>
                        {/* Rule 10: delete lives behind the ⋮ menu, and is confirmed. */}
                        {u.role !== "super_admin" && u.status !== "deleted" ? (
                          <RowMenu
                            label={`More actions for ${u.name}`}
                            onDelete={() => {
                              setDeleteTarget(u);
                              setConfirmEmailInput("");
                            }}
                          />
                        ) : (
                          <span className="w-8" aria-hidden />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* CHANGE ROLE DIALOG */}
      <DialogPrimitive.Root open={Boolean(roleTarget)} onOpenChange={(open: boolean) => !open && setRoleTarget(null)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[min(480px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-card p-6 shadow-xl outline-none">
            <div className="flex items-center gap-3 text-foreground mb-3">
              <ShieldCheck className="h-6 w-6 text-primary" />
              <DialogPrimitive.Title className="text-base font-bold text-foreground">
                Change role — {roleTarget?.name}
              </DialogPrimitive.Title>
            </div>
            {roleTarget && (roleTarget.status === "deleted" || roleTarget.status === "banned") ? (
              <div className="rounded-md bg-amber-500/10 border border-amber-500/30 p-2.5 mb-4 text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                <strong>Account is currently {roleTarget.status}.</strong> Confirming this role change will also <strong>restore and unban</strong> the account so the user can immediately sign in.
              </div>
            ) : null}

            <p className="text-xs text-muted-foreground mb-4">
              <span className="font-mono text-foreground">{roleTarget?.email}</span> is currently{" "}
              <strong>{roleTarget ? ROLE_LABEL[roleTarget.role] : ""}</strong>.
            </p>

            <div className="space-y-3">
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
              {/* docs/UI.md rule 12: seven roles go in a list, each with what it can do. */}
              <fieldset className="space-y-1.5">
                <legend className="mb-1.5 text-xs font-semibold">New role</legend>
                <div className="max-h-[300px] divide-y divide-[#EEF0EF] overflow-y-auto rounded-[10px] border border-[#E3E6E4] dark:divide-border dark:border-border">
                  {(["doctor", "nurse", "reception", "cashier", "pharmacist", "super_admin", "patient"] as const).map((r) => (
                    <label key={r} className={`flex cursor-pointer items-start gap-2.5 px-3 py-2 ${newRole === r ? "bg-[#E6F1EA] dark:bg-emerald-500/10" : "hover:bg-[#F7F8F7] dark:hover:bg-muted/40"}`}>
                      <input type="radio" name="new-role" value={r} checked={newRole === r} onChange={() => setNewRole(r)} className="mt-0.5 accent-[#086639]" />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-semibold text-foreground">
                          {ROLE_LABEL[r]}
                          {roleTarget?.role === r ? <span className="font-normal text-muted-foreground"> · current</span> : null}
                        </span>
                        <span className="block text-[12px] text-muted-foreground">{ROLE_LINE[r]}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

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
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 mt-4">
              <Button type="button" variant="outline" size="sm" onClick={() => setRoleTarget(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="bg-[#086639] text-white hover:bg-[#053B22] disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB] disabled:opacity-100"
                disabled={
                  updatingRole ||
                  (!(roleTarget?.status === "deleted" || roleTarget?.status === "banned") && newRole === roleTarget?.role) ||
                  !reason.trim()
                }
                onClick={handleRoleConfirm}
              >
                {updatingRole
                  ? "Updating..."
                  : roleTarget?.status === "deleted" || roleTarget?.status === "banned"
                  ? "Restore & Update Role"
                  : "Confirm role change"}
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      {/* DELETE CONFIRMATION DIALOG */}
      <DialogPrimitive.Root open={Boolean(deleteTarget)} onOpenChange={(open: boolean) => !open && setDeleteTarget(null)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[min(480px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-card p-6 shadow-xl outline-none">
            <div className="flex items-center gap-3 text-destructive mb-3">
              <AlertTriangle className="h-6 w-6" />
              <DialogPrimitive.Title className="text-base font-bold text-foreground">
                Delete Account
              </DialogPrimitive.Title>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed mb-4">
              This action will <strong>revoke all active sessions</strong> for <strong>{deleteTarget?.name}</strong> immediately and soft-delete the account. Medical records created by them (if any) will be <strong>retained for compliance</strong>.
            </p>
            <div className="space-y-2 mb-6">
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
            <div className="flex items-center justify-end gap-2">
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
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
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

/** The ⋮ menu on a row (docs/UI.md rule 10): Delete never sits on the row itself. */
function RowMenu({ label, onDelete }: { label: string; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button type="button" size="sm" variant="outline" className="h-8 w-8 p-0" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <MoreVertical className="h-4 w-4" />
      </Button>
      {open ? (
        <div role="menu" className="absolute right-0 top-9 z-20 min-w-[160px] rounded-[10px] border border-[#E3E6E4] bg-white py-1 shadow-lg dark:border-border dark:bg-card">
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-[#B12121] hover:bg-[#F7F8F7] dark:hover:bg-muted"
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete account…
          </button>
        </div>
      ) : null}
    </div>
  );
}
