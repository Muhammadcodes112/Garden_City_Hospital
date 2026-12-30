"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { authClient } from "@/lib/auth-client";
import { saveMyPreferences, updateMyProfile } from "@/lib/actions/my-settings";
import { TEXT_SIZES, type TextSize } from "@/lib/notification-kinds";
import { LAST_SYNC_KEY } from "@/lib/offline/last-sync";
import type { MyAccount } from "@/lib/my-account";

const PANEL = "rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border";
const HEAD = "flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border";
const TITLE = "text-[14px] font-semibold text-[#141917] dark:text-foreground";
const MUTED = "text-[13px] text-[#4A524E] dark:text-muted-foreground";
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const TEXT_SIZE_NOTES: Record<TextSize, string> = {
  normal: "As the app is designed.",
  large: "A tenth bigger: easier on a small or distant screen.",
  larger: "A fifth bigger. Tables show fewer rows at once.",
};

/**
 * Step 57: the Settings every account has: profile, password, devices,
 * notifications, text size. Only what applies to the person's role is shown
 * (their notification kinds; wards for a nurse; "last sync" for staff, who
 * work offline). A super admin sees this as one tab beside the others.
 */
export function MyAccountSections({ account }: { account: MyAccount }) {
  const staff = account.role !== "patient";
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <ProfileSection account={account} />
      <PasswordSection />
      <NotificationsSection account={account} />
      <AppearanceSection account={account} />
      <div className="xl:col-span-2">
        <DevicesSection account={account} staff={staff} />
      </div>
    </div>
  );
}

function ProfileSection({ account }: { account: MyAccount }) {
  const router = useRouter();
  const [name, setName] = useState(account.profile.name);
  const [phone, setPhone] = useState(account.profile.phone);
  const [busy, setBusy] = useState(false);
  const changed = name !== account.profile.name || phone !== account.profile.phone;
  return (
    <section className={PANEL}>
      <div className={HEAD}>
        <h2 className={TITLE}>Profile</h2>
      </div>
      <form
        className="space-y-3 px-4 py-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const res = await updateMyProfile({ name, phone });
            if (!res.success) toast.error(res.error);
            else {
              toast.success("Profile saved");
              router.refresh();
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div>
          <Label htmlFor="my-name">Name</Label>
          <Input id="my-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </div>
        <div>
          <Label>Email</Label>
          <p className="mt-1 font-mono text-[13px] text-[#141917] dark:text-foreground">{account.profile.email}</p>
          <p className={MUTED}>Your sign-in name. It can&apos;t be changed here.</p>
        </div>
        <div>
          <Label htmlFor="my-phone">Phone</Label>
          <Input id="my-phone" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))} placeholder="08012345678" autoComplete="tel" />
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="outline" size="sm" disabled={busy || !changed}>
            Save profile
          </Button>
        </div>
      </form>
    </section>
  );
}

function PasswordSection() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = next && next.length < 8 ? "At least 8 characters" : again && next !== again ? "The two new passwords differ" : null;
  return (
    <section className={PANEL}>
      <div className={HEAD}>
        <h2 className={TITLE}>Change password</h2>
      </div>
      <form
        className="space-y-3 px-4 py-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (problem || !current || !next) return;
          setBusy(true);
          try {
            const { error } = await authClient.changePassword({ currentPassword: current, newPassword: next });
            if (error) toast.error(error.status === 400 || error.status === 401 ? "Your current password isn't right" : error.message ?? "The password wasn't changed");
            else {
              toast.success("Password changed");
              setCurrent("");
              setNext("");
              setAgain("");
            }
          } catch {
            toast.error("No answer from the server: the password wasn't changed");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div>
          <Label htmlFor="pw-current">Current password</Label>
          <PasswordInput id="pw-current" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </div>
        <div>
          <Label htmlFor="pw-new">New password</Label>
          <PasswordInput id="pw-new" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </div>
        <div>
          <Label htmlFor="pw-again">New password again</Label>
          <PasswordInput id="pw-again" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-[13px] text-[#8A5A00]">{problem ?? ""}</p>
          <Button type="submit" variant="outline" size="sm" disabled={busy || Boolean(problem) || !current || !next || next !== again}>
            Change password
          </Button>
        </div>
      </form>
    </section>
  );
}

function NotificationsSection({ account }: { account: MyAccount }) {
  const router = useRouter();
  const [muted, setMuted] = useState<string[]>(account.prefs.mutedKinds);
  const [sound, setSound] = useState(account.prefs.sound);
  const [wards, setWards] = useState<string[]>(account.prefs.wards);
  const [busy, setBusy] = useState(false);
  const toggle = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  return (
    <section className={PANEL}>
      <div className={HEAD}>
        <h2 className={TITLE}>Notifications</h2>
        <p className={`truncate ${MUTED}`}>Ticked: you&apos;re told, in the bell and as a pop-up.</p>
      </div>
      <div className="space-y-3 px-4 py-3.5">
        <ul className="space-y-1.5">
          {account.kinds.map((k) => (
            <li key={k.kind}>
              <label className="flex items-center gap-2.5 text-[13px] text-[#141917] dark:text-foreground">
                <input type="checkbox" className="h-4 w-4 accent-[#086639]" checked={!muted.includes(k.kind)} onChange={() => setMuted(toggle(muted, k.kind))} />
                {k.label}
              </label>
            </li>
          ))}
        </ul>
        {account.role === "doctor" || account.role === "super_admin" ? (
          <p className={MUTED}>&ldquo;A lab result is ready&rdquo; comes once lab results are entered in the app: today the lab form is the request only.</p>
        ) : null}
        {account.wards.length ? (
          <div>
            <p className="text-[13px] font-semibold text-[#141917] dark:text-foreground">My wards</p>
            <p className={MUTED}>New admissions, medication and observations for these wards only. None ticked: every ward.</p>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
              {account.wards.map((w) => (
                <label key={w} className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" className="h-4 w-4 accent-[#086639]" checked={wards.includes(w)} onChange={() => setWards(toggle(wards, w))} />
                  {w}
                </label>
              ))}
            </div>
          </div>
        ) : null}
        <label className="flex items-center gap-2.5 border-t border-[#EEF0EF] pt-3 text-[13px] text-[#141917] dark:border-border dark:text-foreground">
          <input type="checkbox" className="h-4 w-4 accent-[#086639]" checked={sound} onChange={(e) => setSound(e.target.checked)} />
          Play a short, quiet chime when one arrives
        </label>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const res = await saveMyPreferences({ mutedKinds: muted, sound, wards, textSize: account.prefs.textSize });
                if (!res.success) toast.error(res.error);
                else {
                  toast.success("Notification settings saved");
                  router.refresh();
                }
              } finally {
                setBusy(false);
              }
            }}
          >
            Save notifications
          </Button>
        </div>
      </div>
    </section>
  );
}

function AppearanceSection({ account }: { account: MyAccount }) {
  const router = useRouter();
  const [size, setSize] = useState<TextSize>(account.prefs.textSize);
  const [busy, setBusy] = useState(false);
  return (
    <section className={PANEL}>
      <div className={HEAD}>
        <h2 className={TITLE}>Text size</h2>
      </div>
      <div className="space-y-3 px-4 py-3.5">
        <ul className="space-y-2">
          {(Object.keys(TEXT_SIZES) as TextSize[]).map((s) => (
            <li key={s}>
              <label className="flex items-start gap-2.5">
                <input type="radio" name="text-size" className="mt-0.5 h-4 w-4 accent-[#086639]" checked={size === s} onChange={() => setSize(s)} />
                <span>
                  <span className="block text-[13px] font-semibold text-[#141917] dark:text-foreground">{TEXT_SIZES[s]}</span>
                  <span className={`block ${MUTED}`}>{TEXT_SIZE_NOTES[s]}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || size === account.prefs.textSize}
            onClick={async () => {
              setBusy(true);
              try {
                const p = account.prefs;
                const res = await saveMyPreferences({ mutedKinds: p.mutedKinds, sound: p.sound, wards: p.wards, textSize: size });
                if (!res.success) toast.error(res.error);
                else router.refresh();
              } finally {
                setBusy(false);
              }
            }}
          >
            Save text size
          </Button>
        </div>
      </div>
    </section>
  );
}

function DevicesSection({ account, staff }: { account: MyAccount; staff: boolean }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // Read once on first render: this PC's own record of its last sync (src/lib/offline/sync.ts).
  const [lastSync] = useState(() => (typeof window === "undefined" ? null : window.localStorage.getItem(LAST_SYNC_KEY)));
  return (
    <section className={PANEL}>
      <div className={HEAD}>
        <h2 className={TITLE}>Devices signed in ({account.devices.length})</h2>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(true)}>
          Sign out everywhere
        </Button>
      </div>
      <table className="w-full text-left text-[13px]">
        <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
          <tr>
            <th className="col-name px-4 py-2.5">Device</th>
            <th className="col-fit px-3 py-2.5">Signed in</th>
            <th className="col-fit px-4 py-2.5">Last active</th>
          </tr>
        </thead>
        <tbody>
          {account.devices.map((d) => (
            <tr key={d.id} className="h-[44px] border-b border-[#EEF0EF] last:border-0 dark:border-border">
              <td className="col-name px-4 py-2">
                <span className="text-[#141917] dark:text-foreground">{d.device}</span>
                {d.current ? <span className="ml-2 rounded bg-[#086639]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#086639]">This PC</span> : null}
                {d.current && staff ? <span className={`block text-[12px] ${MUTED}`}>Last sync from this PC: {lastSync ? when.format(new Date(lastSync)) : "nothing sent from here yet"}</span> : null}
              </td>
              <td className="col-fit px-3 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{when.format(new Date(d.signedInAt))}</td>
              <td className="col-fit px-4 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{when.format(new Date(d.lastActiveAt))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Sign out everywhere?</DialogTitle>
            <DialogDescription>
              This account is signed out on every device, this one too: use it if a PC or phone was lost.{" "}
              {staff ? "Work waiting on a PC stays there and goes online once you sign in on it again." : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const { error } = await authClient.revokeSessions();
                  if (error) {
                    toast.error(error.message ?? "Couldn't sign out everywhere");
                    return;
                  }
                  router.push("/sign-in");
                  router.refresh();
                } catch {
                  toast.error("No answer from the server: nothing was signed out");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Sign out everywhere
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
