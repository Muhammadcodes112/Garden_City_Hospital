import { cn } from "@/lib/utils";
import { isSchemeExpired, schemeChipText, type PatientScheme } from "@/lib/patient-scheme";

const TONE: Record<PatientScheme | "expired", string> = {
  self_paying: "border-[var(--scheme-self-line)] bg-[var(--scheme-self-tint)] text-[var(--scheme-self-text)]",
  nhis: "border-[var(--scheme-nhis-line)] bg-[var(--scheme-nhis-tint)] text-[var(--scheme-nhis-text)]",
  kachma: "border-[var(--scheme-kachma-line)] bg-[var(--scheme-kachma-tint)] text-[var(--scheme-kachma-text)]",
  company: "border-[var(--scheme-company-line)] bg-[var(--scheme-company-tint)] text-[var(--scheme-company-text)]",
  expired: "border-[var(--scheme-expired-line)] bg-[var(--scheme-expired-tint)] text-[var(--scheme-expired-text)]",
};

/**
 * The patient's payment scheme, in words (never colour alone). An expired
 * scheme reads "NHIS — expired 12/08/2026" in the red tone.
 */
export function SchemeChip({
  scheme,
  companyName,
  schemeValidTo,
  className,
}: {
  scheme?: PatientScheme | null;
  companyName?: string | null;
  schemeValidTo?: string | null;
  className?: string;
}) {
  const s = scheme ?? "self_paying";
  const expired = isSchemeExpired(s, schemeValidTo);
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded border px-1.5 py-px text-[10px] font-bold leading-4",
        TONE[expired ? "expired" : s],
        className,
      )}
    >
      {schemeChipText({ scheme: s, companyName, schemeValidTo })}
    </span>
  );
}
