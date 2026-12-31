"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { LabFormEditor } from "@/components/lab/lab-form-editor";
import { PrescriptionFormEditor } from "@/components/prescription/prescription-form-editor";
import { MedicalReportEditor } from "@/components/medical-report/medical-report-editor";
import { getForRecord } from "@/lib/offline/store";
import { knownVersion } from "@/lib/offline/sync";
import { formEditHref } from "@/lib/routes";
import type { LabRequestData } from "@/lib/validators/lab-request";
import { defaultPrescriptionData, type PrescriptionData } from "@/lib/validators/prescription";
import { defaultMedicalReportData, type MedicalReportData } from "@/lib/validators/medical-report";
import type { FormType } from "@/lib/validators/form-data";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blankPatient = () => ({ id: crypto.randomUUID(), surname: "", firstNames: "", age: "", sex: "", phone: "", address: "", hospitalNumber: "" });

type Opened =
  | { kind: "loading" }
  | { kind: "online-only"; recordId: string }
  | { kind: "moved" }
  | {
      kind: "form";
      recordId: string;
      version: number | null;
      patient: ReturnType<typeof blankPatient>;
      data: Record<string, unknown>;
    };

/**
 * Step 54: a form that starts on this PC: /lab/draft, /prescription/draft,
 * /medical-report/draft. Works with no internet: the page itself is saved on
 * the PC, the form's id (after #) and its new patient's id are made here, and
 * its first sync creates both online with those ids.
 *
 * Also opens unsent work from the "On this PC" list. A form that has gone
 * online and has nothing waiting here opens from the server, never as a blank.
 */
export function LocalForm({ type, savedSignatureUrl, userName }: { type: FormType; savedSignatureUrl: string | null; userName: string }) {
  const staffId = useStaffId();
  const router = useRouter();
  const connection = useConnection();
  const [hash, setHash] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened>({ kind: "loading" });

  useEffect(() => {
    const read = () => {
      let id = window.location.hash.slice(1);
      if (!UUID.test(id)) {
        id = crypto.randomUUID();
        window.history.replaceState(null, "", `#${id}`);
      }
      setHash(id);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  useEffect(() => {
    if (!hash || !staffId) return;
    let live = true;
    void getForRecord(staffId, hash).then((r) => {
      if (!live) return;
      if (r) {
        setOpened({ kind: "form", recordId: hash, version: r.base_version, patient: r.payload.patient, data: r.payload.data });
      } else if (knownVersion(hash) !== null) {
        setOpened({ kind: "online-only", recordId: hash });
      } else if (type === "lab") {
        // Step 61: a new lab request is made on the one catalogue form (online). Drafts already on this PC still open here.
        setOpened({ kind: "moved" });
      } else {
        const data = type === "prescription" ? defaultPrescriptionData() : defaultMedicalReportData("");
        setOpened({ kind: "form", recordId: hash, version: null, patient: blankPatient(), data });
      }
    });
    return () => {
      live = false;
    };
  }, [hash, staffId, type]);

  useEffect(() => {
    if (opened.kind === "online-only" && connection === "online") router.replace(formEditHref(type, opened.recordId));
    if (opened.kind === "moved") router.replace("/lab-requests/new");
  }, [opened, connection, router, type]);

  if (opened.kind === "moved") return <p className="text-[13px] text-[#767E7A]">Opening the lab request form…</p>;
  if (opened.kind === "loading") return <p className="text-[13px] text-[#767E7A]">Opening the form saved on this PC…</p>;
  if (opened.kind === "online-only") {
    return (
      <p className="text-[13px] text-[#4A524E]">
        {connection === "online" ? "Opening…" : "This form has gone online and nothing of it is waiting on this PC. Open it from the list when the internet returns."}
      </p>
    );
  }

  const base = {
    recordId: opened.recordId,
    status: "draft" as const,
    updatedAt: new Date().toISOString(),
    version: opened.version,
    savedSignatureUrl,
    userName,
    canEdit: true,
    patient: opened.patient,
  };
  if (type === "lab") return <LabFormEditor key={opened.recordId} initial={{ ...base, data: opened.data as LabRequestData }} />;
  if (type === "prescription") return <PrescriptionFormEditor key={opened.recordId} initial={{ ...base, canAdminister: false, data: opened.data as PrescriptionData }} />;
  return <MedicalReportEditor key={opened.recordId} initial={{ ...base, data: opened.data as MedicalReportData }} />;
}
