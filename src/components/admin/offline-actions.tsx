"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { closeReceiptBlock, markOfflineDispenseReconciled, markOfflineReceiptReviewed, markOfflineRegistrationReviewed } from "@/lib/actions/receipt-blocks";

/** Step 54: Settings → Offline, withdraw a PC's receipt numbers, with why. */
export function CloseBlockButton({ blockId, label, left, kind = "receipt" }: { blockId: string; label: string; left: number; kind?: "receipt" | "hospital" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const res = await closeReceiptBlock({ blockId, reason, kind });
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`Block ${label} closed`);
      setOpen(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" className="h-8 text-[13px]" onClick={() => setOpen(true)}>
        Close block
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Close block {label}</DialogTitle>
            <DialogDescription>
              Its {left} unused number{left === 1 ? "" : "s"} will never be used online.{" "}
              {kind === "hospital" ? "A patient that PC already registered offline with one" : "A receipt that PC already printed with one"} is still accepted when it arrives, and listed for review.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim().length >= 3) void submit();
            }}
          >
            <Label htmlFor={`close-${blockId}`}>Why</Label>
            <Input id={`close-${blockId}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. PC replaced" autoComplete="off" />
          </form>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>
              Close block
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ReviewedButton({ receiptId, accountId }: { receiptId?: string; accountId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-8 text-[13px]"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = accountId ? await markOfflineRegistrationReviewed(accountId) : await markOfflineReceiptReviewed(receiptId!);
          if (!res.success) toast.error(res.error);
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      Reviewed
    </Button>
  );
}

/** Step 54 phase 5: the stock has been counted since this offline dispense. */
export function ReconciledButton({ dispenseId }: { dispenseId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-8 text-[13px]"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await markOfflineDispenseReconciled(dispenseId);
          if (!res.success) toast.error(res.error);
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      Stock reconciled
    </Button>
  );
}
