"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SignaturePad } from "@/components/forms/signature-pad";
import { BarButton } from "@/components/forms/form-action-bar";
import type { LabRequestData } from "@/lib/validators/lab-request";

type Signature = LabRequestData["doctorSignature"];

/**
 * Step 62: Sign & send uses the signature saved on the doctor's account. With none
 * saved, this asks for one once, then sends.
 */
export function SignDialog({ open, onOpenChange, onSign, action }: { open: boolean; onOpenChange: (o: boolean) => void; onSign: (sig: NonNullable<Signature>) => void; action: string }) {
  const [sig, setSig] = useState<Signature>(undefined);
  const ready = Boolean(sig?.data);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Sign</DialogTitle>
          <DialogDescription>No signature is saved on your account. Sign here; you can save one under My signature in the account menu.</DialogDescription>
        </DialogHeader>
        <SignaturePad value={sig} onChange={setSig} />
        <DialogFooter>
          <BarButton onClick={() => onOpenChange(false)}>Cancel</BarButton>
          <button
            type="button"
            disabled={!ready}
            onClick={() => sig && onSign(sig)}
            className="inline-flex h-9 items-center rounded-[8px] bg-[#086639] px-4 text-[13px] font-semibold text-white hover:bg-[#053B22] disabled:cursor-not-allowed disabled:bg-[#E3E6E4] disabled:text-[#A7AFAB]"
          >
            {action}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Step 62: Preview opens the printed layout, unchanged. Height ceiling per docs/UI.md rule 18. */
export function PreviewDialog({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; children: React.ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(90vh,640px)] max-w-[720px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>As it prints.</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
