import Link from "next/link";
import type { SchemeSection } from "@/lib/scheme-account";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";

/** Step 38: the scheme behind an NHIS, KACHMA or Corporate account. Read-only; claims are made from the Claims report. */
export function SchemeSectionCard({ scheme, showClaimsLink = false }: { scheme: SchemeSection; showClaimsLink?: boolean }) {
  return (
    <section className="rounded-[10px] border border-border bg-card p-4" aria-label="Scheme">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold text-foreground">Scheme: {scheme.name}</h2>
        {showClaimsLink ? (
          <Link href="/claims" className="text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            Claims report →
          </Link>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{scheme.rule}</p>
      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Member / policy numbers</dt>
          <dd>
            <ul className="mt-1 space-y-0.5">
              {scheme.members.map((m) => (
                <li key={m.patientId} className="flex justify-between gap-3">
                  <span className="truncate">{m.name}</span>
                  <span className="shrink-0 font-mono text-xs">
                    {m.schemeNumber ?? <span className="font-sans text-muted-foreground">Not on file</span>}
                    {m.validTo ? <span className="font-sans text-muted-foreground"> · to {formatDate(m.validTo)}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Charges not yet claimed</dt>
          <dd className="mt-1">
            <span className={`text-lg tabular-nums ${scheme.coveredKobo === 0 ? "font-normal text-muted-foreground" : "font-semibold"}`}>{formatMoney(scheme.coveredKobo)}</span>
            <span className="block text-xs text-muted-foreground">
              {scheme.coveredLines} covered line{scheme.coveredLines === 1 ? "" : "s"} on receipts
              {scheme.oldestCovered ? `, since ${formatDate(scheme.oldestCovered)}` : ""}. Nothing yet marks a line as claimed, so this is every covered line on record.
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}
