import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Step 37: reception opened the account; the cashier hasn't taken the folder
 * fee yet. Shown wherever the patient appears, to every role. It never blocks
 * a consultation: an emergency comes before a folder fee.
 */
export function AwaitingPaymentChip({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-amber-800 dark:text-amber-300",
        className,
      )}
      title="Registered, but the folder fee hasn't been paid at the cashier yet"
    >
      <Clock className="h-3 w-3" aria-hidden /> Awaiting payment
    </span>
  );
}
