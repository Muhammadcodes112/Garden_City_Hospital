import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/date";
import { isSchemeExpired, schemeChipText, type PatientScheme } from "@/lib/patient-scheme";
import { ARRANGEMENT_LABELS, schemeForArrangement, type PaymentArrangement } from "@/lib/payment-arrangement";

const TONE: Record<PatientScheme | "billing" | "expired", string> = {
  self_paying: "border-[var(--scheme-self-line)] bg-[var(--scheme-self-tint)] text-[var(--scheme-self-text)]",
  billing: "border-[var(--scheme-billing-line)] bg-[var(--scheme-billing-tint)] text-[var(--scheme-billing-text)]",
  nhis: "border-[var(--scheme-nhis-line)] bg-[var(--scheme-nhis-tint)] text-[var(--scheme-nhis-text)]",
  kachma: "border-[var(--scheme-kachma-line)] bg-[var(--scheme-kachma-tint)] text-[var(--scheme-kachma-text)]",
  company: "border-[var(--scheme-company-line)] bg-[var(--scheme-company-tint)] text-[var(--scheme-company-text)]",
  expired: "border-[var(--scheme-expired-line)] bg-[var(--scheme-expired-tint)] text-[var(--scheme-expired-text)]",
};

/**
 * The patient's payment scheme, in words (never colour alone). An expired
 * scheme reads "NHIS — expired 12/08/2026" in the red tone. Given an
 * arrangement (Step 31), it reads CASH / BILLING / NHIS / KACHMA / CORPORATE.
 */
export function SchemeChip({
  scheme,
  arrangement,
  companyName,
  schemeValidTo,
  className,
}: {
  scheme?: PatientScheme | null;
  arrangement?: PaymentArrangement | null;
  companyName?: string | null;
  schemeValidTo?: string | null;
  className?: string;
}) {
  const s = arrangement ? schemeForArrangement(arrangement) : scheme ?? "self_paying";
  const expired = isSchemeExpired(s, schemeValidTo);
  const base = arrangement
    ? arrangement === "corporate" && companyName
      ? `CORPORATE · ${companyName}`
      : ARRANGEMENT_LABELS[arrangement].toUpperCase()
    : null;
  const text = base ? (expired ? `${base} — expired ${formatDate(schemeValidTo)}` : base) : schemeChipText({ scheme: s, companyName, schemeValidTo });
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded border px-1.5 py-px text-[10px] font-bold leading-4",
        TONE[expired ? "expired" : arrangement === "billing" ? "billing" : s],
        className,
      )}
    >
      {text}
    </span>
  );
}
