"use client";

import { useEffect, useState } from "react";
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
import { formatMoney } from "@/lib/money";
import { FOLDER_SWATCH } from "@/lib/folder-colours";
import { cn } from "@/lib/utils";

/** Step 29: a patient is registered on a new account, or added under an existing hospital number. */
type AccountMode = "new" | "existing";
const EMPTY_NEW_ACCOUNT = { type: "individual" as AccountType, folderServiceId: "", holderName: "", holderPhone: "" };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: () => void;
  /** Step 37: reception registers but doesn't write clinical fields; the server drops them anyway. */
  clinical?: boolean;
};

export function RegisterPatientModal({ open, onOpenChange, onRegistered, clinical = false }: Props) {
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

  // Read fresh from the price list every time the form opens (Step 41): a price changed today shows today.
  useEffect(() => {
    if (!open) return;
    getRegistrationFolders()
      .then(setFolders)
      .catch((err) => console.error("Folders failed:", err));
  }, [open]);

  async function lookUp() {
    const no = lookupNo.trim();
    if (!no) return;
    setLookingUp(true);
    setLookupMiss(false);
    try {
      const a = await findAccountForRegistration(no);
      setExisting(a);
      setLookupMiss(!a);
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
    } catch (err) {
      console.error(err);
      toast.error("Could not look up that hospital number");
    } finally {
      setLookingUp(false);
    }
  }

  const [form, setForm] = useState({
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
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.surname.trim() || !form.firstNames.trim()) {
      toast.error("Surname and First Name are required");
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

    setSubmitting(true);
    try {
      const res = await fetch("/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          ...scheme,
          label,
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
        }),
      });

      if (res.ok) {
        toast.success("Patient Case File created successfully!");
        onOpenChange(false);
        onRegistered();
        // Reset form
        setScheme(EMPTY_SCHEME);
        setAccountMode("new");
        setNewAccount(EMPTY_NEW_ACCOUNT);
        setLookupNo("");
        setExisting(null);
        setLookupMiss(false);
        setLabel("");
        setForm({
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
        });
      } else {
        const data = await res.json();
        toast.error(data.error || "Failed to create patient file");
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
            <UserPlus className="h-5 w-5 text-brand-green" /> Register New Patient Case File
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs pt-2">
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
                  className={cn(
                    "h-9 rounded text-xs font-bold transition-colors",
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
                {/* Step 41: each folder with its price, live from the price list, so the attendant can quote it. */}
                <fieldset className="sm:col-span-2">
                  <legend className="text-xs font-semibold">Folder</legend>
                  <div role="radiogroup" className="mt-1 divide-y divide-[#EEF0EF] overflow-hidden rounded-md border border-input">
                    {[{ id: "", name: "Not recorded", priceKobo: -1, folderColour: null as string | null }, ...folders].map((f) => {
                      const picked = newAccount.folderServiceId === f.id;
                      return (
                        <label
                          key={f.id || "none"}
                          className={`flex h-9 cursor-pointer items-center gap-2.5 px-3 text-xs ${picked ? "bg-[#086639]/[.06]" : "hover:bg-muted/50"}`}
                        >
                          <input
                            type="radio"
                            name="folder"
                            value={f.id}
                            checked={picked}
                            onChange={() => setNewAccount({ ...newAccount, folderServiceId: f.id })}
                            className="h-3.5 w-3.5 accent-[#086639]"
                          />
                          {f.folderColour && FOLDER_SWATCH[f.folderColour] ? (
                            <span aria-hidden className={`h-3 w-3 shrink-0 rounded-sm border ${FOLDER_SWATCH[f.folderColour]}`} />
                          ) : null}
                          <span className={`min-w-0 flex-1 truncate ${picked ? "font-semibold" : ""}`}>{f.name}</span>
                          {f.priceKobo > 0 ? (
                            <span className="shrink-0 tabular-nums font-semibold">{formatMoney(f.priceKobo)}</span>
                          ) : f.priceKobo === 0 ? (
                            <span className="shrink-0 text-[#767E7A]">Price not set</span>
                          ) : null}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
                <div>
                  <Label className="text-xs font-semibold">Hospital File No (Optional)</Label>
                  <Input
                    value={form.hospitalNumber}
                    onChange={(e) => setForm({ ...form, hospitalNumber: e.target.value })}
                    placeholder="Auto-generated if blank"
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
                  <Button type="button" variant="outline" size="sm" className="h-9 gap-1" onClick={lookUp} disabled={lookingUp || !lookupNo.trim()}>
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
                onChange={(e) => setForm({ ...form, surname: e.target.value })}
                placeholder="e.g. Yusuf"
                className="mt-1 h-9 text-xs"
              />
            </div>
            <div>
              <Label className="text-xs font-semibold">First Names *</Label>
              <Input
                required
                value={form.firstNames}
                onChange={(e) => setForm({ ...form, firstNames: e.target.value })}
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

          {/* Demographics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <Label className="text-xs font-semibold">Age (Years)</Label>
              <Input
                value={form.age}
                onChange={(e) => setForm({ ...form, age: e.target.value })}
                placeholder="e.g. 28"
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
          </div>

          {/* Address */}
          <div>
            <Label className="text-xs font-semibold">House Address</Label>
            <Input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Full residence address in Kaduna or state"
              className="mt-1 h-9 text-xs"
            />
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
                placeholder="Dr. Amir Ibrahim"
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
              Create Patient Case File
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
