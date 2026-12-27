"use client";

import { useEffect, useState } from "react";
import {
  Copy,
  Check,
  MessageCircle,
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/date";
import { toast } from "sonner";
import * as DialogPrimitive from "@radix-ui/react-dialog";

type AccessCodeInfo = {
  code: string;
  periodSeconds: number;
  anchorAt: string;
  version: number;
  updatedAt: string;
  nextRotationAt: string;
  secondsRemaining: number;
  formattedCountdown: string;
  isUnder24Hours: boolean;
};

type FailedSignup = {
  id: string;
  ipAddress: string | null;
  email: string | null;
  reason: string | null;
  createdAt: string;
};

export function AccessCodeCard() {
  const [data, setData] = useState<AccessCodeInfo | null>(null);
  const [failures, setFailures] = useState<FailedSignup[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [selectedPeriod, setSelectedPeriod] = useState<number>(2592000);
  const [customDays, setCustomDays] = useState<string>("");
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  async function fetchCodeInfo() {
    try {
      const res = await fetch("/api/admin/access-code");
      if (res.ok) {
        const json = await res.json();
        setData(json.accessCode);
        setFailures(json.recentFailures || []);
        setSelectedPeriod(json.accessCode.periodSeconds);
        setSecondsLeft(json.accessCode.secondsRemaining);
      }
    } catch (err) {
      console.error("Failed to fetch access code:", err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchCodeInfo();
  }, []);

  // Live countdown timer when under 24 hours
  useEffect(() => {
    if (secondsLeft <= 0) return;
    const interval = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          fetchCodeInfo();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [secondsLeft]);

  function handleCopy() {
    if (!data) return;
    navigator.clipboard.writeText(data.code);
    setCopied(true);
    toast.success("Access code copied to clipboard");
    setTimeout(() => setCopied(false), 2500);
  }

  function handleWhatsAppShare() {
    if (!data) return;
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const signUpUrl = `${origin}/sign-up`;
    const message = `Here is your Admin Access Code for Garden City Specialist Hospital:\n\nCode: ${data.code}\nSign-up link: ${signUpUrl}\n\nNote: ${data.formattedCountdown}.`;
    const waUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
    window.open(waUrl, "_blank");
  }

  async function handlePeriodChange(seconds: number) {
    setUpdating(true);
    try {
      const res = await fetch("/api/admin/access-code/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "period", periodSeconds: seconds }),
      });
      if (res.ok) {
        const json = await res.json();
        setData(json.accessCode);
        setSelectedPeriod(json.accessCode.periodSeconds);
        setSecondsLeft(json.accessCode.secondsRemaining);
        toast.success("Rotation period updated & code anchor reset");
      } else {
        toast.error("Failed to update rotation period");
      }
    } catch {
      toast.error("Failed to update rotation period");
    } finally {
      setUpdating(false);
    }
  }

  async function handleRegenerateNow() {
    setUpdating(true);
    setRegenOpen(false);
    try {
      const res = await fetch("/api/admin/access-code/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "regenerate" }),
      });
      if (res.ok) {
        const json = await res.json();
        setData(json.accessCode);
        setSecondsLeft(json.accessCode.secondsRemaining);
        toast.success("Access code regenerated! The previous code is now void.");
      } else {
        toast.error("Failed to regenerate access code");
      }
    } catch {
      toast.error("Failed to regenerate access code");
    } finally {
      setUpdating(false);
    }
  }

  const totalPeriod = data?.periodSeconds || 2592000;
  const progressPercent = Math.min(100, Math.max(0, (secondsLeft / totalPeriod) * 100));
  const left =
    secondsLeft >= 86400
      ? `${Math.floor(secondsLeft / 86400)}d ${Math.floor((secondsLeft % 86400) / 3600)}h`
      : `${Math.floor(secondsLeft / 3600)}h ${Math.floor((secondsLeft % 3600) / 60)}m`;
  const PERIODS = [
    { seconds: 86400, label: "1 day" },
    { seconds: 604800, label: "7 days" },
    { seconds: 1209600, label: "14 days" },
    { seconds: 2592000, label: "30 days" },
  ];
  const chip = (on: boolean) =>
    `h-7 rounded-md border px-2.5 text-[12px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
      on
        ? "border-[#053B22] bg-[#053B22] text-white"
        : "border-[#E3E6E4] bg-white text-[#4A524E] hover:bg-[#F7F8F7] dark:border-border dark:bg-transparent dark:text-muted-foreground dark:hover:bg-muted"
    }`;

  if (loading) {
    return <div className="h-[150px] animate-pulse rounded-[10px] border border-border bg-card" />;
  }

  if (!data) return null;

  // Step 45: three thin rows (title + actions, the code + its renewal, the rotation period).
  return (
    <div className="rounded-[10px] border border-[#E3E6E4] bg-white text-[#141917] dark:border-border dark:bg-card dark:text-foreground" data-access-code>
      <div className="flex items-center justify-between gap-3 border-b border-[#EEF0EF] px-4 py-2.5 dark:border-border">
        <div className="min-w-0">
          <h3 className="inline text-[14px] font-semibold">Admin access code</h3>
          <span className="ml-2 text-[12px] text-[#767E7A]">gates new sign-ups · super admin only</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-[12px]" onClick={handleCopy}>
            {copied ? <Check className="h-3.5 w-3.5 text-[#086639]" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-[12px]" onClick={handleWhatsAppShare} title="Share on WhatsApp">
            <MessageCircle className="h-3.5 w-3.5" /> Share
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[#EEF0EF] px-4 py-2.5 dark:border-border">
        <span className="font-mono text-[19px] font-bold tracking-[0.12em] text-[#053B22] dark:text-emerald-300">{data.code}</span>
        <span className="whitespace-nowrap font-mono text-[12px] text-[#767E7A]">
          v{data.version} · set {new Date(data.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
        </span>
        <div className="ml-auto flex min-w-[180px] max-w-[320px] flex-1 basis-[180px] flex-col gap-1">
          <div className="h-[5px] overflow-hidden rounded-full bg-[#EEF0EF] dark:bg-muted" role="progressbar" aria-label="Time until the code renews" aria-valuenow={Math.round(progressPercent)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full ${data.isUnder24Hours ? "bg-[#C2600C]" : "bg-[#086639]"}`} style={{ width: `${progressPercent}%` }} />
          </div>
          <span className="text-right text-[12px] text-[#4A524E] dark:text-muted-foreground">
            Renews automatically in <span className="font-mono font-semibold tabular-nums text-[#141917] dark:text-foreground">{left}</span>
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2.5">
        <span className="mr-1 text-[12px] text-[#767E7A]">Rotate every</span>
        {PERIODS.map((p) => (
          <button
            key={p.seconds}
            type="button"
            className={chip(selectedPeriod === p.seconds && !showCustomInput)}
            disabled={updating}
            aria-pressed={selectedPeriod === p.seconds && !showCustomInput}
            onClick={() => {
              setShowCustomInput(false);
              handlePeriodChange(p.seconds);
            }}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          className={chip(showCustomInput || !PERIODS.some((p) => p.seconds === selectedPeriod))}
          onClick={() => setShowCustomInput(!showCustomInput)}
        >
          {!showCustomInput && !PERIODS.some((p) => p.seconds === selectedPeriod) ? `${Math.round(selectedPeriod / 86400)} days` : "Custom"}
        </button>
        {showCustomInput ? (
          <>
            <input
              type="number"
              min="1"
              max="90"
              aria-label="Days between rotations (1 to 90)"
              placeholder="1–90 days"
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
              className="h-7 w-24 rounded-md border border-[#E3E6E4] bg-white px-2 text-[12px] dark:border-border dark:bg-background"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[12px]"
              disabled={updating}
              onClick={() => {
                const days = parseInt(customDays, 10);
                if (days >= 1 && days <= 90) {
                  handlePeriodChange(days * 86400);
                } else {
                  toast.error("Enter between 1 and 90 days");
                }
              }}
            >
              Apply
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto h-7 gap-1.5 text-[12px] text-[#B12121] hover:text-[#B12121]"
          disabled={updating}
          onClick={() => setRegenOpen(true)}
        >
          <RefreshCw className="h-3.5 w-3.5" /> Regenerate now
        </Button>
      </div>

      {/* FAILED SIGN-UP ATTEMPTS LOG TABLE */}
      {failures.length > 0 ? (
        <div className="space-y-2 border-t border-border px-4 py-3">
          <h4 className="text-xs font-bold text-destructive flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4" /> Failed Sign-Up Attempts (Last 7 Days)
          </h4>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/50 text-muted-foreground uppercase text-[10px] font-semibold">
                <tr>
                  <th className="px-3 py-2">Date / Time</th>
                  <th className="px-3 py-2">IP Address</th>
                  <th className="px-3 py-2">Target Email</th>
                  <th className="px-3 py-2">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {failures.map((f) => (
                  <tr key={f.id} className="hover:bg-muted/30">
                    <td className="px-3 py-1.5 font-mono text-muted-foreground">
                      {formatDate(f.createdAt)}
                    </td>
                    <td className="px-3 py-1.5 font-mono">{f.ipAddress || "N/A"}</td>
                    <td className="px-3 py-1.5">{f.email || "N/A"}</td>
                    <td className="px-3 py-1.5 text-destructive">{f.reason || "Invalid code"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* REGENERATE CONFIRMATION DIALOG */}
      <DialogPrimitive.Root open={regenOpen} onOpenChange={setRegenOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
          {/* docs/UI.md rule 18: the dialog shell. */}
          <DialogPrimitive.Content className="dialog fixed left-1/2 top-1/2 z-50 w-[min(440px,95vw)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 shadow-xl outline-none">
            <div className="dialog-header flex items-center gap-3 text-destructive mb-3">
              <AlertTriangle className="h-6 w-6" />
              <DialogPrimitive.Title className="text-base font-bold text-foreground">
                Regenerate Access Code Immediately?
              </DialogPrimitive.Title>
            </div>
            <p className="dialog-body text-xs text-muted-foreground leading-relaxed mb-6">
              This will increment the code version and reset the anchor timestamp. The current access code will be <strong>voided immediately</strong> and cannot be used for any new admin sign-ups.
            </p>
            <div className="dialog-footer flex items-center justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setRegenOpen(false)}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" size="sm" onClick={handleRegenerateNow}>
                Regenerate Code Now
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
