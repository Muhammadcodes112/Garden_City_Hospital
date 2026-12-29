"use client";

import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Search, UserPlus, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { PATIENT_STATUSES } from "@/lib/validators/patient";
import { EMPTY_SCHEME, SchemeFields, schemeFormError, type SchemeFormValue } from "@/components/patients/scheme-fields";
import { SchemeChip } from "@/components/patients/scheme-chip";
import {
  findAccountForRegistration,
  getRegistrationFolders,
  type RegistrationAccount,
  type RegistrationFolder,
} from "@/lib/actions/accounts";
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS, type AccountType } from "@/lib/account-labels";
import type { DuplicateCandidate } from "@/lib/duplicate-patients";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useStaffId } from "@/components/offline/offline-provider";
import { useConnection } from "@/components/offline/connection-pill";
import { deviceId } from "@/lib/offline/connectivity";
import { NoNumbersError } from "@/lib/offline/number-blocks";
import { hospitalNoText, remainingHospitalNumbers, returnHospitalNumber, takeHospitalNumber, topUpHospitalNumbers } from "@/lib/offline/hospital-numbers";
import { correctPatient, queuePatient, type PatientOutboxRecord } from "@/lib/offline/store";

/** Step 54 phase 4: the folder list as last seen online, so registration works offline. */
const FOLDERS_KEY = "gch-registration-folders";

/** Step 29: a patient is registered on a new account, or added under an existing hospital number. */
type AccountMode = "new" | "existing";
const EMPTY_NEW_ACCOUNT = { type: "individual" as AccountType, folderServiceId: "", holderName: "", holderPhone: "" };

/** The form, empty. */
const EMPTY_FORM = {
  surname: "",
  firstNames: "",
  age: "",
  sex: "",
  dob: "",
  maritalStatus: "",
  phone: "",
  address: "",
  hospitalNumber: "",
  nextOfKinName: "",
  nextOfKinRelationship: "",
  nextOfKinPhone: "",
  nextOfKinAddress: "",
  xRayNumber: "",
  placeOfOrigin: "",
  tribe: "",
  occupation: "",
  religion: "",
  bloodGroup: "",
  rhesus: "",
  genotype: "",
  allergies: "",
  status: "Outpatient",
  doctor: "",
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: () => void;
  /** Step 37: reception registers but doesn't write clinical fields; the server drops them anyway. */
  clinical?: boolean;
  /** Step 54 phase 4: a registration made offline, still on this PC, being corrected. */
  correcting?: PatientOutboxRecord | null;
};

export function RegisterPatientModal({ open, onOpenChange: setOpen, onRegistered, clinical = false, correcting = null }: Props) {
  // Step 54 phase 4: a new account's number comes from this PC's block of 50, online and offline.
  const staffId = useStaffId();
  const offline = useConnection() === "offline";
  /** The number taken for this registration: kept through a duplicate check, given back if it never happens. */
  const pendingNo = useRef<number | null>(null);
  const patientIdRef = useRef<string | null>(null);
  function onOpenChange(next: boolean) {
    if (!next && pendingNo.current !== null && staffId) {
      void returnHospitalNumber(staffId, pendingNo.current, "Registration abandoned before it was made");
      pendingNo.current = null;
      patientIdRef.current = null;
    }
    setOpen(next);
  }
  const [submitting, setSubmitting] = useState(false);
  const [scheme, setScheme] = useState<SchemeFormValue>(EMPTY_SCHEME);
  const [accountMode, setAccountMode] = useState<AccountMode>("new");
  const [newAccount, setNewAccount] = useState(EMPTY_NEW_ACCOUNT);
  const [folders, setFolders] = useState<RegistrationFolder[]>([]);
  const [lookupNo, setLookupNo] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [existing, setExisting] = useState<RegistrationAccount | null>(null);
  const [lookupMiss, setLookupMiss] = useState(false);
  const [label, setLabel] = useState("");
  // Step 49: the server found possible matches; reception says whether this is the same person.
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[] | null>(null);
  const [duplicateChoice, setDuplicateChoice] = useState<"different" | "added_to_account" | null>(null);
  const [joiningMatch, setJoiningMatch] = useState<string | null>(null);

  // Read fresh from the price list every time the form opens (Step 41): a price changed today shows today.
  useEffect(() => {
    if (!open) return;
    if (staffId) void topUpHospitalNumbers(staffId);
    getRegistrationFolders()
      .then((f) => {
        setFolders(f);
        localStorage.setItem(FOLDERS_KEY, JSON.stringify(f));
      })
      .catch(() => {
        // Offline: the list as last seen online (Step 54).
        try {
          setFolders(JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]") as RegistrationFolder[]);
        } catch {
          /* none saved */
        }
      });
  }, [open, staffId]);

  async function lookUp(number = lookupNo) {
    const no = number.trim();
    if (!no) return null;
    setLookingUp(true);
    setLookupMiss(false);
    try {
      const a = await findAccountForRegistration(no);
      setExisting(a);
      setLookupMiss(!a);
      setLookupNo(no);
      // Members inherit the account's arrangement: reception doesn't re-select it (it can still be changed).
      if (a) {
        setScheme({
          arrangement: a.arrangement,
          schemeNumber: a.schemeNumber ?? "",
          schemeValidTo: a.schemeValidTo ?? "",
          companyName: a.companyName ?? "",
          allowBillingBalance: a.allowBillingBalance,
        });
      }
      return a;
    } catch (err) {
      console.error(err);
      toast.error("Could not look up that hospital number");
      return null;
    } finally {
      setLookingUp(false);
    }
  }

  /** "Add to that account": the form switches to the match's account for reception to check, then Create goes through. */
  async function joinMatchAccount(m: DuplicateCandidate) {
    setJoiningMatch(m.id);
    setAccountMode("existing");
    const a = await lookUp(m.hospitalNumber);
    setJoiningMatch(null);
    if (!a) return;
    setDuplicateChoice("added_to_account");
    setDuplicates(null);
  }

  const [form, setForm] = useState(EMPTY_FORM);

  // Correcting a registration made offline: the form as reception filled it.
  useEffect(() => {
    if (!open || !correcting) return;
    const d = correcting.payload.draft as { form: typeof form; scheme: SchemeFormValue; newAccount: typeof EMPTY_NEW_ACCOUNT; label: string };
    // State from the record being corrected, set once as the dialog opens.
    /* eslint-disable react-hooks/set-state-in-effect */
    setForm(d.form);
    setScheme(d.scheme);
    setNewAccount(d.newAccount);
    setLabel(d.label);
    setAccountMode("new");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, correcting]);

  function resetForm() {
    setScheme(EMPTY_SCHEME);
    setAccountMode("new");
    setNewAccount(EMPTY_NEW_ACCOUNT);
    setLookupNo("");
    setExisting(null);
    setLookupMiss(false);
    setLabel("");
    setDuplicates(null);
    setDuplicateChoice(null);
    setForm(EMPTY_FORM);
  }

  /** No internet (or no answer): saved on this PC with its number, sent when the connection returns. */
  async function saveOnPc(body: Record<string, unknown> & { blockNo: number; patientId: string }, draft: Record<string, unknown>) {
    const at = new Date();
    const hospitalNo = hospitalNoText(body.blockNo, at);
    const name = `${form.firstNames.trim()} ${form.surname.trim()}`;
    await queuePatient(staffId!, { body: { ...body, offline: { registeredAt: at.toISOString() } }, name, hospitalNo, draft });
    pendingNo.current = null;
    patientIdRef.current = null;
    toast.success(`Saved on this PC. Write ${hospitalNo} on ${name}'s folder: that is their hospital number.`, { duration: 30_000 });
    setOpen(false);
    resetForm();
  }

  /** Refused: the number goes back with why, and the next try takes a new one. */
  function giveBack(error: unknown) {
    if (pendingNo.current === null || !staffId) return;
    void returnHospitalNumber(staffId, pendingNo.current, `Registration refused: ${typeof error === "string" ? error : "error"}`);
    pendingNo.current = null;
    patientIdRef.current = null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await register(duplicateChoice);
  };

  const register = async (choice: "different" | "added_to_account" | null) => {
    if (offline && accountMode === "existing" && !correcting) {
      toast.error("Adding someone to an existing account needs the internet: the account list is on the server.");
      return;
    }
    if (offline && form.hospitalNumber.trim()) {
      toast.error("An old folder's own number is checked online. Leave it blank for this PC's next number, or wait for the connection.");
      return;
    }
    if (!form.surname.trim() || !form.firstNames.trim()) {
      toast.error("Surname and First Name are required");
      return;
    }
    // Step 49: required, with no blank default.
    if (!form.dob && !form.age.trim()) {
      toast.error("Enter the date of birth, or the age if the date isn't known");
      return;
    }
    if (scheme.arrangement === "") {
      toast.error("Choose how the patient pays. Pick Cash if you don't know; it can be changed later.");
      return;
    }
    if (accountMode === "new" && !newAccount.folderServiceId) {
      toast.error("Choose the folder type");
      return;
    }
    if (form.phone && form.phone.length !== 11) {
      toast.error("Phone number must be exactly 11 digits");
      return;
    }
    if (form.nextOfKinPhone && form.nextOfKinPhone.length !== 11) {
      toast.error("Next of Kin phone number must be exactly 11 digits");
      return;
    }
    const schemeError = schemeFormError(scheme);
    if (schemeError) {
      toast.error(schemeError);
      return;
    }
    if (accountMode === "existing" && !existing) {
      toast.error("Find the account by its hospital number first");
      return;
    }
    if (accountMode === "existing" && existing?.status !== "open") {
      toast.error(`Account ${existing?.hospitalNo} is closed`);
      return;
    }
    if (accountMode === "new" && newAccount.type === "corporate" && !newAccount.holderName.trim()) {
      toast.error("Enter the company that holds the account");
      return;
    }

    const request = {
      ...form,
      ...scheme,
      label,
      duplicateChoice: choice,
      account:
        accountMode === "existing"
          ? { mode: "existing", accountId: existing!.id }
          : {
              mode: "new",
              type: newAccount.type,
              folderServiceId: newAccount.folderServiceId || null,
              holderName: newAccount.type === "corporate" ? newAccount.holderName : null,
              holderPhone: newAccount.type === "corporate" ? newAccount.holderPhone : null,
            },
    };
    const draft = { form, scheme, newAccount, label };

    // A correction to a registration still on this PC: same number, same patient (Step 54).
    if (correcting) {
      const b = correcting.payload.body;
      const result = await correctPatient(correcting.id, {
        ...correcting.payload,
        body: { ...request, blockNo: b.blockNo, deviceId: b.deviceId, patientId: b.patientId, offline: b.offline },
        name: `${form.firstNames.trim()} ${form.surname.trim()}`,
        draft,
      });
      if (result === "saved") toast.success(`Corrected on this PC: ${correcting.payload.hospitalNo}`);
      else if (result === "sending") toast.error("It is being sent right now. Try again in a moment.");
      else toast.error("It has already gone online: correct it on the patient's page.");
      setOpen(false);
      resetForm();
      return;
    }

    if (!staffId) return;
    const usesBlock = accountMode === "new" && !form.hospitalNumber.trim();
    setSubmitting(true);
    let blockNo: number | null = null;
    if (usesBlock) {
      try {
        pendingNo.current ??= await takeHospitalNumber(staffId);
        blockNo = pendingNo.current;
      } catch (err) {
        setSubmitting(false);
        toast.error(err instanceof NoNumbersError ? err.message : "Could not get a hospital number. Try again.", { duration: 15_000 });
        return;
      }
    }
    patientIdRef.current ??= crypto.randomUUID();
    const body = { ...request, ...(blockNo !== null ? { blockNo, deviceId: deviceId(), patientId: patientIdRef.current } : {}) };
    try {
      if (offline && blockNo !== null) {
        await saveOnPc({ ...body, blockNo, patientId: patientIdRef.current }, draft);
        return;
      }
      let res: Response;
      try {
        res = await fetch("/api/patients", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      } catch (err) {
        // No answer: kept on the PC with the same number. If it did arrive, sending it again returns that patient.
        if (blockNo === null) throw err;
        await saveOnPc({ ...body, blockNo, patientId: patientIdRef.current }, draft);
        return;
      }

      if (res.status === 409) {
        const data = await res.json();
        if (Array.isArray(data.duplicates)) {
          // Reception decides; the same number waits for the answer.
          setDuplicates(data.duplicates);
          return;
        }
        toast.error(data.error || "Failed to create patient file");
        giveBack(data.error);
        return;
      }
      if (res.ok) {
        const made = (await res.json().catch(() => ({}))) as { hospitalNumber?: string };
        pendingNo.current = null;
        patientIdRef.current = null;
        toast.success(made.hospitalNumber ? `Patient registered: ${made.hospitalNumber}` : "Patient Case File created successfully!");
        onOpenChange(false);
        onRegistered();
        resetForm();
      } else {
        const data = await res.json();
        toast.error(data.error || "Failed to create patient file");
        giveBack(data.error);
      }
    } catch (err) {
      console.error(err);
      toast.error("Error creating patient file");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-brand-black dark:text-white">
            <UserPlus className="h-5 w-5 text-brand-green" /> {correcting ? `Correct ${correcting.payload.hospitalNo}, registered on this PC` : "Register New Patient Case File"}
          </DialogTitle>
        </DialogHeader>

        {duplicates ? (
          <div className="space-y-3 pt-2">
            <div className="flex items-start gap-2 rounded-[10px] border border-[#C2600C]/40 bg-[#C2600C]/[.07] px-3 py-2.5 text-[13px] text-[#141917] dark:text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#C2600C]" aria-hidden />
              <p>
                <span className="font-semibold">Is this the same person?</span> {duplicates.length === 1 ? "A patient" : `${duplicates.length} patients`} on file match{duplicates.length === 1 ? "es" : ""} {form.firstNames.trim()} {form.surname.trim()}. Two records for one person can&apos;t be safely merged later.
              </p>
            </div>
            <div className="overflow-hidden rounded-[10px] border border-[#E3E6E4] dark:border-border">
              <table className="w-full table-auto text-[13px]">
                <thead className="bg-[#F7F8F7] text-left text-[11px] font-semibold uppercase tracking-wide text-[#767E7A] dark:bg-muted/40">
                  <tr>
                    <th className="col-name px-[9px] py-2">Patient on file</th>
                    <th className="col-fit px-[9px] py-2">Hospital no.</th>
                    <th className="col-fit px-[9px] py-2">Age</th>
                    <th className="col-fit px-[9px] py-2 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {duplicates.map((m) => (
                    <tr key={m.id} className="h-[44px] border-t border-[#EEF0EF] dark:border-border">
                      <td className="col-name px-[9px] py-[7px]">
                        <div className="truncate font-semibold text-[#141917] dark:text-foreground" title={m.name}>{m.name}</div>
                        <div className="truncate text-[11px] text-[#4A524E] dark:text-muted-foreground">{m.reasons}</div>
                      </td>
                      <td className="col-fit px-[9px] py-[7px] font-mono text-[12px] text-[#4A524E] dark:text-muted-foreground">{m.hospitalNumber}</td>
                      <td className="col-fit px-[9px] py-[7px] tabular-nums text-[#4A524E] dark:text-muted-foreground">{m.age ? `${m.age} yrs` : m.dob || "—"}</td>
                      <td className="col-fit px-[9px] py-[7px]">
                        <div className="flex justify-end gap-1.5">
                          {/* A full page load: the Patients page opens ?open= on arrival. */}
                          <Button asChild type="button" variant="outline" size="sm" className="h-8 px-2 text-xs">
                            <a href={`/patients?open=${m.id}`}>Open record</a>
                          </Button>
                          <Button type="button" variant="outline" size="sm" className="h-8 px-2 text-xs" disabled={joiningMatch !== null} onClick={() => void joinMatchAccount(m)}>
                            {joiningMatch === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Add to that account
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[12px] text-[#4A524E] dark:text-muted-foreground">
              If this is someone else with the same name, register them. The decision is logged.
            </p>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setDuplicates(null)}>
                Back to the form
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={submitting}
                onClick={() => void register("different")}
                className="bg-brand-green hover:bg-emerald-700 text-white font-semibold gap-1.5"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Someone different: register
              </Button>
            </DialogFooter>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className={cn("space-y-4 text-xs pt-2", duplicates && "hidden")}>
          {/* Step 54 phase 4: what works with no internet, in words. */}
          {correcting ? (
            <p className="rounded-lg border border-[#E3E6E4] bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#8A5A00]">
              Still on this PC: the correction goes online with it, under the same number.
            </p>
          ) : offline ? (
            <p className="rounded-lg border border-[#E3E6E4] bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#8A5A00]">
              No internet. A new account can still be registered: its number comes from this PC (
              <span className="font-mono">{staffId ? remainingHospitalNumbers(staffId) : 0}</span> left) and it goes online when the connection returns. Adding to an
              existing account, and an old folder&apos;s own number, wait for the connection.
            </p>
          ) : null}

          {/* Account: new, or add to an existing hospital number */}
          <div className="rounded-lg border border-border p-3 space-y-3">
            <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1" role="radiogroup" aria-label="Account">
              {(["new", "existing"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={accountMode === m}
                  onClick={() => setAccountMode(m)}
                  disabled={m === "existing" && (offline || Boolean(correcting))}
                  title={m === "existing" && offline ? "Needs the internet: the account list is on the server" : undefined}
                  className={cn(
                    "h-9 rounded text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:text-[#A7AFAB]",
                    accountMode === m ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {m === "new" ? "New account" : "Add to an existing account"}
                </button>
              ))}
            </div>

            {accountMode === "new" ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <Label className="text-xs font-semibold">Account type</Label>
                  <select
                    value={newAccount.type}
                    onChange={(e) => setNewAccount({ ...newAccount, type: e.target.value as AccountType })}
                    className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="reg-folder" className="text-xs font-semibold">Folder *</Label>
                  {/* Step 42: a select like Account type beside it; each option carries its price, live from the price list. */}
                  <select
                    id="reg-folder"
                    value={newAccount.folderServiceId}
                    onChange={(e) => setNewAccount({ ...newAccount, folderServiceId: e.target.value })}
                    className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs tabular-nums"
                  >
                    {/* Step 49: required, no blank choice; only folders with a price are offered. */}
                    <option value="" disabled>Choose…</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} · {formatMoney(f.priceKobo)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs font-semibold">Hospital File No (Optional)</Label>
                  <Input
                    value={form.hospitalNumber}
                    onChange={(e) => setForm({ ...form, hospitalNumber: e.target.value })}
                    disabled={offline || Boolean(correcting)}
                    title={offline ? "Needs the internet: an old folder's number is checked online" : undefined}
                    placeholder={correcting ? correcting.payload.hospitalNo : "Blank: the next number from this PC"}
                    className="mt-1 h-9 text-xs font-mono"
                  />
                </div>
                {newAccount.type === "corporate" ? (
                  <>
                    <div className="sm:col-span-2">
                      <Label className="text-xs font-semibold">Company holding the account *</Label>
                      <Input
                        value={newAccount.holderName}
                        onChange={(e) => setNewAccount({ ...newAccount, holderName: e.target.value })}
                        placeholder="Prints at the top of the bill"
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                    <div>
                      <Label className="text-xs font-semibold">Company phone</Label>
                      <Input
                        value={newAccount.holderPhone}
                        onChange={(e) => setNewAccount({ ...newAccount, holderPhone: e.target.value })}
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  </>
                ) : null}
                <p className="sm:col-span-3 text-[11px] text-muted-foreground">
                  {newAccount.type === "corporate"
                    ? "The company holds the account; this patient is its first member."
                    : "This patient holds the account. Add family members under its number later. The folder is paid once, for the account, at the cashier desk."}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <Input
                    value={lookupNo}
                    onChange={(e) => {
                      setLookupNo(e.target.value);
                      setExisting(null);
                      setLookupMiss(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void lookUp();
                      }
                    }}
                    placeholder="Hospital number, e.g. 15626"
                    className="h-9 text-xs font-mono"
                    aria-label="Hospital number of the account"
                  />
                  <Button type="button" variant="outline" size="sm" className="h-9 gap-1" onClick={() => void lookUp()} disabled={lookingUp || !lookupNo.trim()}>
                    {lookingUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />} Find
                  </Button>
                </div>
                {lookupMiss ? <p className="text-xs font-semibold text-rose-700">No account has that hospital number.</p> : null}
                {existing ? (
                  <div className="rounded-md border border-border bg-muted/30 p-2.5">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-foreground">
                      {existing.displayName}
                      <span className="font-mono text-xs text-muted-foreground">{existing.hospitalNo}</span>
                      <SchemeChip arrangement={existing.arrangement} />
                      {existing.status !== "open" ? <span className="text-xs text-rose-700">Closed</span> : null}
                    </p>
                    <p className="text-xs text-muted-foreground">Sponsor: {existing.holderName}</p>
                    <ul className="mt-1.5 space-y-0.5 text-xs">
                      {existing.members.map((m) => (
                        <li key={m.id} className="flex gap-2">
                          <span className="w-16 shrink-0 font-mono text-muted-foreground">{m.label ?? ""}</span>
                          <span className="text-foreground">{m.name}</span>
                          {m.isHolder ? <span className="font-bold text-brand-green">SPONSOR</span> : null}
                          <span className="text-muted-foreground">{m.age ? `${m.age} yrs` : ""}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      The new member takes the account&apos;s payment arrangement below; change it only if they pay differently.
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* Patient Name & statement label */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs font-semibold">Surname *</Label>
              <Input
                required
                value={form.surname}
                onChange={(e) => { setForm({ ...form, surname: e.target.value }); setDuplicateChoice(null); }}
                placeholder="e.g. Yusuf"
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs font-semibold">First Names *</Label>
              <Input
                required
                value={form.firstNames}
                onChange={(e) => { setForm({ ...form, firstNames: e.target.value }); setDuplicateChoice(null); }}
                placeholder="e.g. Fatima Zarah"
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs font-semibold">Statement label</Label>
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value.toUpperCase())}
                placeholder="e.g. MRS ASD (initials if blank)"
                className="mt-1 h-9 text-xs font-mono"
                maxLength={20}
              />
            </div>
          </div>

          {/* Demographics. Step 49: date of birth, or the age when the date isn't known. */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <Label htmlFor="reg-dob" className="text-xs font-semibold">Date of birth *</Label>
              <Input
                id="reg-dob"
                type="date"
                value={form.dob}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setForm({ ...form, dob: e.target.value })}
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs font-semibold">Age (years){form.dob ? "" : " *"}</Label>
              <Input
                value={form.age}
                onChange={(e) => setForm({ ...form, age: e.target.value })}
                placeholder={form.dob ? "From date of birth" : "If no date of birth"}
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs font-semibold">Sex</Label>
              <select
                value={form.sex}
                onChange={(e) => setForm({ ...form, sex: e.target.value })}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                <option value="">Select…</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
              </select>
            </div>
            <div>
              <Label className="text-xs font-semibold">Marital Status</Label>
              <select
                value={form.maritalStatus}
                onChange={(e) => setForm({ ...form, maritalStatus: e.target.value })}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                <option value="">Select…</option>
                <option value="Single">Single</option>
                <option value="Married">Married</option>
                <option value="Widowed">Widowed</option>
              </select>
            </div>
          </div>

          {/* Phone & address */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <Label className="text-xs font-semibold">Phone Number</Label>
              <Input
                value={form.phone}
                onChange={(e) =>
                  setForm({ ...form, phone: e.target.value.replace(/\D/g, "").slice(0, 11) })
                }
                inputMode="numeric"
                maxLength={11}
                placeholder="0803XXXXXXX"
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div className="sm:col-span-3">
              <Label className="text-xs font-semibold">House Address</Label>
              <Input
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="Full residence address in Kaduna or state"
                className="mt-1 h-9 text-xs"
              />
            </div>
          </div>

          {/* Next of Kin Section */}
          <div className="rounded-lg border border-border p-3 bg-muted/30 space-y-3">
            <h4 className="font-bold text-xs text-foreground uppercase tracking-wider">
              Next of Kin Information
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs font-semibold">Next of Kin Name</Label>
                <Input
                  value={form.nextOfKinName}
                  onChange={(e) => setForm({ ...form, nextOfKinName: e.target.value })}
                  placeholder="Full name"
                  className="mt-1 h-8 text-xs bg-background"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Relationship</Label>
                <Input
                  value={form.nextOfKinRelationship}
                  onChange={(e) => setForm({ ...form, nextOfKinRelationship: e.target.value })}
                  placeholder="e.g. Spouse / Brother / Sister"
                  className="mt-1 h-8 text-xs bg-background"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Phone Number</Label>
                <Input
                  value={form.nextOfKinPhone}
                  onChange={(e) =>
                    setForm({ ...form, nextOfKinPhone: e.target.value.replace(/\D/g, "").slice(0, 11) })
                  }
                  inputMode="numeric"
                  maxLength={11}
                  placeholder="090XXXXXXXX"
                  className="mt-1 h-8 text-xs bg-background"
                />
              </div>
            </div>
          </div>

          {/* Medical Profile & Allergies */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {clinical ? (
            <>
            <div>
              <Label className="text-xs font-semibold">Blood Group</Label>
              <select
                value={form.bloodGroup}
                onChange={(e) => setForm({ ...form, bloodGroup: e.target.value })}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                <option value="">Unknown / not tested</option>
                <option value="O+">O+</option>
                <option value="O-">O-</option>
                <option value="A+">A+</option>
                <option value="A-">A-</option>
                <option value="B+">B+</option>
                <option value="B-">B-</option>
                <option value="AB+">AB+</option>
                <option value="AB-">AB-</option>
              </select>
            </div>
            <div>
              <Label className="text-xs font-semibold">Genotype</Label>
              <select
                value={form.genotype}
                onChange={(e) => setForm({ ...form, genotype: e.target.value })}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                <option value="">Unknown / not tested</option>
                <option value="AA">AA</option>
                <option value="AS">AS</option>
                <option value="SS">SS</option>
                <option value="AC">AC</option>
              </select>
            </div>
            <div>
              <Label className="text-xs font-semibold">Patient Status</Label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                {PATIENT_STATUSES.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs font-semibold">Attending Doctor</Label>
              <Input
                value={form.doctor}
                onChange={(e) => setForm({ ...form, doctor: e.target.value })}
                placeholder="Amir Ibrahim (no Dr.)"
                className="mt-1 h-9 text-xs"
              />
            </div>
            </>
            ) : null}
            <SchemeFields value={scheme} onChange={setScheme} withBillingBalance={accountMode === "new"} />
          </div>

          {/* Allergies Box */}
          {clinical ? (
          <div>
            <Label className="text-xs font-semibold text-rose-600 dark:text-rose-400">
              Medical Allergies &amp; Sensitivities
            </Label>
            <Input
              value={form.allergies}
              onChange={(e) => setForm({ ...form, allergies: e.target.value })}
              placeholder="e.g. Penicillin, NSAIDs, Sulfa (leave blank if none)"
              className="mt-1 h-9 text-xs border-rose-300 dark:border-rose-800"
            />
          </div>
          ) : null}

          <DialogFooter className="pt-2 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting}
              className="bg-brand-green hover:bg-emerald-700 text-white font-semibold gap-1.5"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {correcting ? "Save correction" : "Create Patient Case File"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
