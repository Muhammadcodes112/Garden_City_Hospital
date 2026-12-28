import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { duplicatePairs, type DuplicateCandidate } from "@/lib/duplicate-patients";

/**
 * Step 49: Settings → Duplicates. Pairs of patient records that are probably
 * one person, so a super admin can deal with them while neither has much
 * history. Registration stops new ones (src/app/api/patients); this finds the
 * ones already on file.
 */

function Record({ p }: { p: DuplicateCandidate }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <Link href={`/patients?open=${p.id}`} className="truncate font-semibold text-[#141917] underline-offset-2 hover:underline dark:text-foreground" title={p.name}>
        {p.name}
      </Link>
      <span className="shrink-0 font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{p.hospitalNumber}</span>
      {p.age || p.dob ? <span className="shrink-0 tabular-nums text-[12px] text-[#767E7A]">{p.age ? `${p.age} yrs` : p.dob}</span> : null}
    </div>
  );
}

export async function DuplicatesView({ nav }: { nav: React.ReactNode }) {
  const pairs = await duplicatePairs();
  const likely = pairs.filter((p) => p.strong).length;

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" nav={nav} />

      <section className="rounded-xl border border-[#E3E6E4] bg-card dark:border-border">
        <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3 dark:border-border">
          <h2 className="text-[14px] font-semibold text-[#141917] dark:text-foreground">Possible duplicate patients</h2>
          <p className="truncate text-[13px] text-[#4A524E] dark:text-muted-foreground">
            {pairs.length === 0 ? "" : `${pairs.length} pair${pairs.length === 1 ? "" : "s"}${likely ? `, ${likely} likely` : ""}. Open both records to compare.`}
          </p>
        </div>
        {pairs.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-[#4A524E] dark:text-muted-foreground">No two patients look like the same person.</p>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A] dark:border-border">
              <tr>
                <th className="col-name px-4 py-2.5">Records</th>
                <th className="col-fit px-3 py-2.5">Why</th>
                <th className="col-status px-3 py-2.5">How likely</th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((p) => (
                <tr key={`${p.a.id}:${p.b.id}`} className="border-b border-[#EEF0EF] last:border-0 dark:border-border">
                  <td className="col-name px-4 py-[7px]">
                    <Record p={p.a} />
                    <Record p={p.b} />
                  </td>
                  <td className="col-fit px-3 text-[#4A524E] dark:text-muted-foreground">{p.reasons}</td>
                  <td className="col-status px-3">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${p.strong ? "bg-[#FFF4E5] text-[#8A5A00]" : "bg-[#EEF0EF] text-[#4A524E]"}`}>
                      {p.strong ? "Likely the same person" : "Same name only"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
