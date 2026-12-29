import type { Metadata } from "next";
import { allergyState } from "@/lib/allergies";
import Link from "next/link";
import { requireCan } from "@/lib/authz";
import { db } from "@/db";
import { getDispenseQueue } from "@/lib/stock";

export const metadata: Metadata = { title: "Prescriptions | Garden City Specialist Hospital" };
export const dynamic = "force-dynamic";

const HEAD = "border-b border-[#EEF0EF] text-[11px] font-semibold uppercase tracking-wider text-[#767E7A]";
const ROW = "h-[44px] border-b border-[#EEF0EF] last:border-0";
const BUTTON = "inline-flex h-7 items-center rounded-md border border-[#E3E6E4] bg-white px-2.5 text-[12px] font-medium text-[#141917] hover:bg-[#F7F8F7]";
const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Step 55: the pharmacy's working list. Completed prescriptions waiting to be
 * dispensed, each opening as the doctor wrote it (/documents/[id]); dispensing
 * itself stays on the Pharmacy page's "To dispense" tab.
 */
export default async function PrescriptionsPage() {
  await requireCan("prescriptions.dispensary");
  const queue = await getDispenseQueue(db);

  return (
    <section className="rounded-[10px] border border-[#E3E6E4] bg-white">
      <div className="flex items-center justify-between gap-4 border-b border-[#EEF0EF] px-4 py-3">
        <h2 className="text-[14px] font-semibold text-[#141917]">Waiting to dispense ({queue.length})</h2>
        <p className="truncate text-[13px] text-[#4A524E]">Completed in the last 14 days, not yet dispensed.</p>
      </div>
      {queue.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-[#4A524E]">No completed prescriptions are waiting to be dispensed.</p>
      ) : (
        <table className="w-full text-left text-[13px]">
          <thead className={HEAD}>
            <tr>
              <th className="col-fit px-4 py-2.5">Completed</th>
              <th className="col-fit px-3 py-2.5">Patient</th>
              <th className="col-fit px-3 py-2.5">Hospital no.</th>
              <th className="col-name px-3 py-2.5">Drugs</th>
              <th className="col-fit px-3 py-2.5">Allergies</th>
              <th className="col-fit px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {queue.map((rx) => (
              <tr key={rx.prescriptionId} className={ROW}>
                <td className="col-fit px-4 font-mono text-[12px] text-[#4A524E]">{when.format(new Date(rx.completedAt))}</td>
                <td className="col-fit px-3 text-[#141917]">{rx.patientName}</td>
                <td className="col-fit px-3 font-mono text-[12px] text-[#4A524E]">{rx.hospitalNo}</td>
                <td className="col-name px-3 text-[#4A524E]">
                  <span className="block truncate">{rx.items.map((i) => i.name).join(", ") || "No drugs listed"}</span>
                </td>
                <AllergyCell allergies={rx.allergies} />
                <td className="col-fit px-4 text-right">
                  <span className="inline-flex gap-1.5">
                    <Link href={`/documents/${rx.prescriptionId}`} className={BUTTON}>
                      Open
                    </Link>
                    <Link href="/pharmacy?tab=dispense" className={BUTTON}>
                      Dispense
                    </Link>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function AllergyCell({ allergies }: { allergies: string | null }) {
  const state = allergyState(allergies);
  if (state === "allergic") return <td className="col-fit px-3 font-semibold text-[#B12121]">{allergies!.trim()}</td>;
  if (state === "none_known") return <td className="col-fit px-3 text-[#767E7A]">No known allergies</td>;
  return <td className="col-fit px-3 text-[#8A5A00]">Not recorded · ask</td>;
}
