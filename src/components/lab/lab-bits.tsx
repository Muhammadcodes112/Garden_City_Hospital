"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { claimLabRequestAction } from "@/lib/actions/lab";
import type { LabPaymentChip } from "@/lib/lab/labels";

/** Step 59: Paid · Not paid · On account · Scheme. A status, never an amount, and it never blocks the work. */
export function PaymentChip({ chip }: { chip: LabPaymentChip }) {
  const tone =
    chip.status === "paid"
      ? "border-[#086639]/30 bg-[#086639]/[.07] text-[#086639]"
      : chip.status === "not_paid"
        ? "border-[#8A5A00]/30 bg-[#8A5A00]/[.07] text-[#8A5A00]"
        : "border-[#E3E6E4] bg-[#F7F8F7] text-[#4A524E] dark:border-border dark:bg-transparent dark:text-muted-foreground";
  return <span className={`inline-flex items-center whitespace-nowrap rounded border px-1.5 py-px text-[10.5px] font-semibold leading-4 ${tone}`}>{chip.label}</span>;
}

export function ClaimButton({ recordId }: { recordId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 px-2.5 text-[12px]"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await claimLabRequestAction(recordId);
          if (!res.success) toast.error(res.error);
          else toast.success("Claimed: it's in your In progress list");
          router.refresh();
        } catch {
          toast.error("No answer from the server: nothing was claimed");
        } finally {
          setBusy(false);
        }
      }}
    >
      Claim
    </Button>
  );
}
