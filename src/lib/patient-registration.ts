import "server-only";
import { allows, type Role } from "@/lib/permissions";
import { patientSummary } from "@/lib/patient-summary";
import { db } from "@/db";
import { accounts, hospitalNumberBlocks, patients, serviceCategories, services } from "@/db/schema";
import { eq, getTableColumns } from "drizzle-orm";
import { NIGERIAN_PHONE_MESSAGE, isValidNigerianPhone } from "@/lib/validators/phone";
import { schemeFieldsSchema } from "@/lib/patient-scheme";
import { billingApprovalError, registerPatient } from "@/lib/accounts";
import { PAYMENT_ARRANGEMENTS, schemeForArrangement, type PaymentArrangement } from "@/lib/payment-arrangement";
import { ACCOUNT_TYPES } from "@/lib/account-labels";
import { personName } from "@/lib/person-name";
import { stripDoctorTitle } from "@/lib/doctor-title";
import { needsPrice } from "@/lib/service-pricing";
import { findDuplicateCandidates } from "@/lib/duplicate-patients";
import { logEvent } from "@/lib/activity";
import { notify } from "@/lib/notifications/in-app";
import { z } from "zod";
import { checkHospitalNumber, formatHospitalNo } from "@/lib/hospital-number-blocks";
import { isDeviceId } from "@/lib/receipt-blocks";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Step 54 phase 4: the same hospital number again from the same person is a
 * retry (a timeout, then the PC's queue): answered with the patient it made.
 */
async function registeredWith(n: number, actorId: string): Promise<{ mine: true; patientId: string } | { mine: false } | null> {
  const [a] = await db
    .select({ id: accounts.id, holderPatientId: accounts.holderPatientId, holderId: hospitalNumberBlocks.holderId })
    .from(accounts)
    .leftJoin(hospitalNumberBlocks, eq(accounts.numberBlockId, hospitalNumberBlocks.id))
    .where(eq(accounts.hospitalNoN, n));
  if (!a) return null;
  if (a.holderId !== actorId) return { mine: false };
  const [p] = a.holderPatientId ? [{ id: a.holderPatientId }] : await db.select({ id: patients.id }).from(patients).where(eq(patients.accountId, a.id)).limit(1);
  return p ? { mine: true, patientId: p.id } : { mine: false };
}

// "New account, or add someone to an existing one?" Absent (older clients) = a new individual account.
const accountChoiceSchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("existing"), accountId: z.string().uuid() }),
    z.object({
      mode: z.literal("new"),
      type: z.enum(ACCOUNT_TYPES),
      folderServiceId: z.string().uuid().nullish(),
      displayName: z.string().trim().max(120).nullish(),
      holderName: z.string().trim().max(120).nullish(),
      holderPhone: z.string().trim().max(20).nullish(),
    }),
  ])
  .default({ mode: "new", type: "individual" });

/** Who is registering: the signed-in member of staff. */
export type Registrar = { id: string; name: string; role: Role };

/**
 * POST /api/patients, as a function of who is asking (so scripts can drive
 * it): registers a patient on a new account or an existing one. Step 54
 * phase 4: a new account's number comes from the PC's block; the same number
 * again from the same person is answered with the patient it made; a
 * registration made offline is accepted as written on the folder, with any
 * differences listed for the super admin.
 */
export async function registerFromRequest(registrar: Registrar, body: Awaited<ReturnType<Request["json"]>>): Promise<{ status: number; body: unknown }> {
  // Reception registers identity, contact and cover; clinical fields are a doctor's to write.
  const clinical = allows(registrar.role, "patients.editClinical");

  try {
    const {
      surname,
      firstNames,
      age,
      sex,
      dob,
      maritalStatus,
      phone,
      address,
      hospitalNumber,
      nextOfKinName,
      nextOfKinRelationship,
      nextOfKinPhone,
      nextOfKinAddress,
      xRayNumber,
      placeOfOrigin,
      tribe,
      occupation,
      religion,
      bloodGroup,
      rhesus,
      genotype,
      allergies,
      status,
      doctor,
      caseFileData,
    } = body;

    // Step 54 phase 4: a new account's number comes from this PC's block (blockNo, deviceId).
    // `offline`: registered with no internet, accepted as written on the folder.
    const blockNo: number | null = Number.isSafeInteger(body.blockNo) && body.blockNo > 0 ? body.blockNo : null;
    const deviceId: string | null = isDeviceId(body.deviceId) ? body.deviceId : null;
    const offline = body.offline && typeof body.offline.registeredAt === "string" && !Number.isNaN(Date.parse(body.offline.registeredAt))
      ? { registeredAt: new Date(Math.min(Date.now(), Date.parse(body.offline.registeredAt))) }
      : null;
    const givenPatientId: string | undefined = typeof body.patientId === "string" && UUID.test(body.patientId) ? body.patientId : undefined;
    const flags: string[] = [];
    if (blockNo !== null) {
      if (!deviceId) return { status: 400, body: { error: "A hospital number needs the PC it came from" } };
      const before = await registeredWith(blockNo, registrar.id);
      if (before?.mine) {
        const [row] = await db
          .select({ ...getTableColumns(patients), registrationPaid: accounts.registrationPaid })
          .from(patients)
          .innerJoin(accounts, eq(patients.accountId, accounts.id))
          .where(eq(patients.id, before.patientId));
        return { status: 200, body: { ...patientSummary(registrar.role, row!), replayed: true } };
      }
      if (before) return { status: 409, body: { error: `Hospital number ${blockNo} is already in use` } };
    } else if (offline) return { status: 400, body: { error: "A registration made offline must carry its hospital number" } };

    // Step 49: stored without titles, in natural case ("MRS FATIMA YUSUF" -> "Fatima Yusuf").
    const cleanSurname = personName(surname);
    const cleanFirstNames = personName(firstNames);
    if (!cleanSurname || !cleanFirstNames) {
      return { status: 400, body: { error: "Surname and First Name are required" } };
    }
    // Step 49: these three are required, with no blank default.
    if (!String(dob ?? "").trim() && !String(age ?? "").trim()) {
      return { status: 400, body: { error: "Enter the date of birth, or the age if the date isn't known" } };
    }
    if (!PAYMENT_ARRANGEMENTS.includes(body.arrangement)) {
      return { status: 400, body: { error: "Choose how the patient pays. Pick Cash if you don't know; it can be changed later." } };
    }

    if (phone && !isValidNigerianPhone(phone)) {
      return { status: 400, body: { error: `Phone: ${NIGERIAN_PHONE_MESSAGE}` } };
    }
    if (nextOfKinPhone && !isValidNigerianPhone(nextOfKinPhone)) {
      return { status: 400, body: { error: `Next of Kin Phone: ${NIGERIAN_PHONE_MESSAGE}` } };
    }

    // Step 31: the desk picks one payment arrangement; the scheme follows from it.
    const arrangement: PaymentArrangement = body.arrangement;
    const allowBillingBalance = body.allowBillingBalance !== false;
    const scheme = schemeFieldsSchema.safeParse({
      scheme: schemeForArrangement(arrangement),
      schemeNumber: body.schemeNumber,
      schemeValidTo: body.schemeValidTo,
      companyName: body.companyName,
    });
    if (!scheme.success) {
      return { status: 400, body: { error: scheme.error.issues[0]?.message ?? "Invalid payment scheme" } };
    }

    const choice = accountChoiceSchema.safeParse(body.account ?? undefined);
    if (!choice.success) {
      return { status: 400, body: { error: choice.error.issues[0]?.message ?? "Choose a new or existing account" } };
    }
    // Step 49: a new account names its folder, and only a folder with a price (an existing account already has one, or is legacy).
    if (choice.data.mode === "new") {
      const folderId = choice.data.folderServiceId;
      const [folder] = folderId
        ? await db
            .select({ priceKobo: services.priceKobo, allowCustomAmount: services.allowCustomAmount, active: services.active, category: serviceCategories.name })
            .from(services)
            .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
            .where(eq(services.id, folderId))
        : [];
      if (!folder || !folder.active || !/^registration/i.test(folder.category)) {
        if (!offline || !folder) return { status: 400, body: { error: "Choose the folder type" } };
        flags.push("The folder chosen on the PC is no longer on the price list");
      } else if (needsPrice(folder, folder.category)) {
        if (!offline) return { status: 400, body: { error: "That folder has no price yet. A super admin must set it on the price list first." } };
        flags.push("The folder chosen on the PC has no price now");
      }
    }

    // Step 49: someone already on file? Reception must say so before a second record is made.
    const duplicates = await findDuplicateCandidates({
      firstNames: cleanFirstNames,
      surname: cleanSurname,
      dob,
      phone,
      accountId: choice.data.mode === "existing" ? choice.data.accountId : null,
    });
    // Offline, reception couldn't be asked: accepted, and listed (here and under Settings → Duplicates).
    const duplicateChoice = body.duplicateChoice === "different" || body.duplicateChoice === "added_to_account" ? body.duplicateChoice : offline && duplicates.length ? "different" : null;
    if (offline && duplicates.length) flags.push(`May be someone already registered: ${duplicates.map((d) => d.hospitalNumber).join(", ")}`);
    if (duplicates.length > 0 && !duplicateChoice) {
      return { status: 409, body: { error: "This may be someone already registered", duplicates } };
    }

    // The account's hospital number: typed (an old folder, online only), else from this PC's block (Step 54).
    let mrn = hospitalNumber?.trim();
    let numberBlockId: string | null = null;
    if (choice.data.mode === "new" && !mrn) {
      if (blockNo === null || !deviceId) {
        return { status: 400, body: { error: "This page is out of date. Reload it to register patients." } };
      }
      const check = await checkHospitalNumber(db, registrar.id, deviceId, blockNo);
      if (!check.ok) return { status: 409, body: { error: check.error } };
      if (check.blockClosed) {
        if (!offline) return { status: 409, body: { error: "This PC's hospital numbers were withdrawn by a super admin. Reload the page to get new ones." } };
        flags.push("Its block of numbers had been closed by a super admin before it arrived");
      }
      numberBlockId = check.blockId;
      mrn = formatHospitalNo(blockNo, offline?.registeredAt);
    } else if (offline) {
      return { status: 400, body: { error: "Only a new account can be registered offline" } };
    }
    // A typed number in the counted shape would one day meet the count itself.
    if (choice.data.mode === "new" && hospitalNumber?.trim() && /^GCSH\/\d{4}\/\d{5,}$/i.test(hospitalNumber.trim())) {
      return { status: 400, body: { error: "Numbers like GCSH/2026/10001 are given by the system. Leave the file number blank, or type the old folder's own number." } };
    }

    const values = {
      label: typeof body.label === "string" ? body.label.trim().toUpperCase() || null : null,
      surname: cleanSurname,
      firstNames: cleanFirstNames,
      age: age || "",
      sex: sex || "",
      dob: dob || "",
      maritalStatus: maritalStatus || "",
      phone: phone || "",
      address: address || "",
      nextOfKinName: personName(nextOfKinName),
      nextOfKinRelationship: nextOfKinRelationship || "",
      nextOfKinPhone: nextOfKinPhone || "",
      nextOfKinAddress: nextOfKinAddress || "",
      xRayNumber: xRayNumber || "",
      placeOfOrigin: placeOfOrigin || "",
      tribe: tribe || "",
      occupation: occupation || "",
      religion: religion || "",
      bloodGroup: (clinical && bloodGroup) || "",
      rhesus: (clinical && rhesus) || "",
      genotype: (clinical && genotype) || "",
      allergies: (clinical && allergies) || "",
      status: status || "Outpatient",
      doctor: stripDoctorTitle(doctor),
      ...scheme.data,
      schemeSetAt: new Date(),
      lastVisit: new Date().toISOString().split("T")[0],
      caseFileData: (clinical && caseFileData) || {
        hospitalHistory: [],
        diagnoses: [],
        operations: [],
        vitals: { bp: "120/80", pulse: "75", temp: "36.8°C", spo2: "98%" },
        prescriptions: [],
        consent: { agreed: true, date: new Date().toISOString().split("T")[0] },
      },
    };

    const actor = registrar;
    const c = choice.data;
    // A member inherits the account's arrangement; choosing another one is their own override.
    const [joining] = c.mode === "existing"
      ? await db.select({ arrangement: accounts.paymentArrangement }).from(accounts).where(eq(accounts.id, c.accountId))
      : [];
    const override = joining && joining.arrangement !== arrangement ? arrangement : null;
    let accountArrangement = arrangement;
    const blocked = await billingApprovalError(db, actor, c.mode === "new" ? arrangement : override);
    if (blocked) {
      if (!offline) return { status: 403, body: { error: blocked } };
      // Billing needs a super admin's approval: on Cash until one gives it.
      accountArrangement = "cash";
      flags.push("Chosen as Billing on the PC; Billing needs a super admin's approval, so registered as Cash");
    }

    const result = await db.transaction(async (tx) => {
      const res = await registerPatient(
        tx,
        actor,
        { ...values, paymentArrangement: override },
        c.mode === "existing"
          ? c
          : { mode: "new", account: { ...c, hospitalNo: mrn!, arrangement: accountArrangement, allowBillingBalance } },
        givenPatientId,
      );
      if (!res.ok) return res;
      if (blockNo !== null && numberBlockId) {
        await tx
          .update(accounts)
          .set({
            hospitalNoN: blockNo,
            numberBlockId,
            ...(offline ? { registeredOffline: true, clientRegisteredAt: offline.registeredAt, openedAt: offline.registeredAt, offlineFlags: flags.length ? flags : null } : {}),
          })
          .where(eq(accounts.id, res.value.accountId));
      }
      if (offline) {
        await logEvent({
          tx,
          category: "records",
          action: "patient.registered_offline",
          summary: `${actor.name} registered ${cleanFirstNames} ${cleanSurname} (${res.value.hospitalNo}) with no internet; accepted when it arrived${flags.length ? `, ${flags.length} difference${flags.length === 1 ? "" : "s"} for review` : ""}`,
          actorId: actor.id,
          actorRoleAtTime: actor.role,
          actorLabel: actor.name,
          targetType: "patient",
          targetId: res.value.patientId,
          metadata: { hospitalNo: res.value.hospitalNo, registeredAt: offline.registeredAt.toISOString(), flags, deviceId },
        });
      }
      if (duplicates.length > 0) {
        // A second record under a name already on file is a decision someone made: keep it on the record.
        await logEvent({
          tx,
          category: "records",
          action: "patient.duplicate_confirmed",
          summary: `${actor.name} registered ${cleanFirstNames} ${cleanSurname} (${res.value.hospitalNo}) ${duplicateChoice === "added_to_account" ? "on the account of a matching patient" : "as a different person"}, despite ${duplicates.length} similar record${duplicates.length === 1 ? "" : "s"}: ${duplicates.map((d) => d.hospitalNumber).join(", ")}`,
          actorId: actor.id,
          actorRoleAtTime: actor.role,
          actorLabel: actor.name,
          targetType: "patient",
          targetId: res.value.patientId,
          metadata: { choice: duplicateChoice, matches: duplicates.map((d) => ({ id: d.id, hospitalNumber: d.hospitalNumber, reasons: d.reasons })) },
        });
      }
      const [row] = await tx
        .select({ ...getTableColumns(patients), registrationPaid: accounts.registrationPaid })
        .from(patients)
        .innerJoin(accounts, eq(patients.accountId, accounts.id))
        .where(eq(patients.id, res.value.patientId));
      // Step 57: a new account waiting to pay for its folder: the cashier is told.
      if (c.mode === "new" && row && !row.registrationPaid) {
        await notify(tx, { roles: ["cashier"] }, {
          kind: "folder_payment",
          title: `Folder to pay: ${cleanFirstNames} ${cleanSurname}`,
          body: `${res.value.hospitalNo} · registered by ${actor.name}`,
          link: "/cashier",
          relatedType: "account",
          relatedId: res.value.accountId,
        });
      }
      return { ok: true as const, value: row! };
    });
    if (!result.ok) return { status: result.status, body: { error: result.error } };
    const newPatient = result.value;

    return { status: 201, body: patientSummary(registrar.role, newPatient) };
  } catch (err: any) {
    console.error("Failed to create patient:", err);
    if ((err?.code ?? err?.cause?.code) === "23505") {
      return { status: 409, body: { error: "Hospital Number already exists" } };
    }
    return { status: 500, body: { error: "Failed to create patient file" } };
  }
}
