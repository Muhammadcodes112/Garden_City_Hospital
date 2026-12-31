import { ageSex } from "@/lib/lab/labels";
import { LAB_CATEGORY_LABELS, isLabCategory } from "@/lib/lab/catalogue";

/**
 * Step 60: a request raised from the catalogue: who, why, when the sample was
 * taken, and the tests. Step 61: a doctor's request too (one form for both);
 * a doctor's request from before Step 61 shows its own form instead.
 * No prices: the cashier and the account hold those.
 */
export function LabRequestSummary({
  patient,
  indication,
  collected,
  tests,
  requestedBy,
}: {
  patient: { surname: string; firstNames: string; hospitalNumber: string; age: string; sex: string };
  indication: string;
  collected: string;
  tests: { id: string; name: string; category: string; subTests: string | null }[];
  /** Step 61: "Laboratory", or the doctor who ordered it. */
  requestedBy: string;
}) {
  return (
    <section className="rounded-[10px] border border-[#E3E6E4] bg-card dark:border-border">
      <div className="flex items-center justify-between gap-3 border-b border-[#EEF0EF] px-4 py-2.5 dark:border-border">
        <h2 className="text-[14px] font-semibold">
          Laboratory request <span className="font-normal text-[#767E7A]">· requested by {requestedBy}</span>
        </h2>
        <span className="text-[12px] text-[#767E7A]">
          {tests.length} test{tests.length === 1 ? "" : "s"}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 px-4 py-3 text-[13px] min-[900px]:grid-cols-4">
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Patient</dt>
          <dd className="font-medium">
            {`${patient.firstNames} ${patient.surname}`.trim()} <span className="font-mono text-[12px] font-normal text-[#767E7A]">{patient.hospitalNumber}</span>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Age/sex</dt>
          <dd>{ageSex(patient)}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Clinical information</dt>
          <dd>{indication || "—"}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]">Collected</dt>
          <dd className="font-mono text-[12px]">{collected || "—"}</dd>
        </div>
      </dl>
      <ul className="border-t border-[#EEF0EF] px-4 py-2 dark:border-border">
        {tests.map((t) => (
          <li key={t.id} className="flex min-h-[29px] items-baseline gap-3 py-1 text-[13px]">
            <span className="min-w-0 flex-1">
              {t.name}
              {t.subTests ? <span className="block text-[10.5px] text-[#767E7A]">{t.subTests}</span> : null}
            </span>
            <span className="shrink-0 text-[12px] text-[#767E7A]">{isLabCategory(t.category) ? LAB_CATEGORY_LABELS[t.category] : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
