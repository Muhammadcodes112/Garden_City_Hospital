import { NextRequest, NextResponse } from "next/server";
import { allows, getRole, requireCan } from "@/lib/authz";
import { patientSummaries, patientSummary, withAccountMoney } from "@/lib/patient-summary";
import { db } from "@/db";
import { accounts, patients, formRecords, serviceCategories, services } from "@/db/schema";
import { eq, getTableColumns, ilike, isNull, not, or, desc, sql } from "drizzle-orm";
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
import { z } from "zod";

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

export async function GET(req: NextRequest) {
  const session = await requireCan("patients.search");
  const role = session.role;

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim().toLowerCase() || "";
  const statusFilter = searchParams.get("status") || "all";
  // "unset": patients whose scheme the front desk hasn't confirmed yet (the Step 25 backlog).
  const schemeFilter = searchParams.get("scheme");
  const limit = Math.min(parseInt(searchParams.get("limit") || "50", 10), 100);
  const page = Math.max(parseInt(searchParams.get("page") || "1", 10), 1);
  const offset = (page - 1) * limit;

  try {
    let baseQuery = db.select().from(patients);
    let conditions = [];

    // Each word must match some field, so "Ammar Zara" finds first name + surname.
    for (const word of q.split(/\s+/).filter(Boolean)) {
      conditions.push(
        or(
          ilike(patients.surname, `%${word}%`),
          ilike(patients.firstNames, `%${word}%`),
          ilike(patients.hospitalNumber, `%${word}%`),
          ilike(patients.phone, `%${word}%`),
          ilike(patients.doctor, `%${word}%`),
        ),
      );
    }

    // Step 45: the tab counts follow the search but not the tab itself.
    const searchConditions = [...conditions];

    // Step 49: a form's placeholder patient (DRAFT-...) is never in the main list, only under Drafts.
    const isDraft = ilike(patients.hospitalNumber, "DRAFT-%");
    conditions.push(statusFilter === "drafts" ? isDraft : not(isDraft));

    if (statusFilter !== "all" && statusFilter !== "drafts") {
      if (statusFilter === "awaiting") {
        conditions.push(eq(accounts.registrationPaid, false));
      } else if (statusFilter === "unset") {
        conditions.push(isNull(patients.schemeSetAt));
      } else if (statusFilter === "inpatient") {
        conditions.push(or(ilike(patients.status, "%Inpatient%"), ilike(patients.status, "%Admitted%")));
      } else if (statusFilter === "outpatient") {
        conditions.push(ilike(patients.status, "%Outpatient%"));
      } else if (statusFilter === "discharged") {
        conditions.push(ilike(patients.status, "%Discharged%"));
      }
    }

    if (schemeFilter === "unset") {
      conditions.push(isNull(patients.schemeSetAt));
    }

    // Step 31: each row carries its account's payment arrangement (a patient's own one overrides it).
    // Step 37: and whether the folder fee is still owed. The serialiser below strips by role.
    const patientList = await db
      .select({ ...getTableColumns(patients), accountArrangement: accounts.paymentArrangement, registrationPaid: accounts.registrationPaid })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(conditions.length > 0 ? sql.join(conditions, sql` AND `) : undefined)
      .orderBy(desc(patients.updatedAt))
      .limit(limit)
      .offset(offset);

    const [totalCountObj] = await db
      .select({ count: sql<number>`count(*)` })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(conditions.length > 0 ? sql.join(conditions, sql` AND `) : undefined);

    const total = Number(totalCountObj?.count || 0);

    const [c] = await db
      .select({
        all: sql<number>`count(*) filter (where not ${isDraft})`,
        outpatient: sql<number>`count(*) filter (where not ${isDraft} and ${patients.status} ilike '%Outpatient%')`,
        inpatient: sql<number>`count(*) filter (where not ${isDraft} and (${patients.status} ilike '%Inpatient%' or ${patients.status} ilike '%Admitted%'))`,
        awaiting: sql<number>`count(*) filter (where not ${isDraft} and ${accounts.registrationPaid} = false)`,
        unset: sql<number>`count(*) filter (where not ${isDraft} and ${patients.schemeSetAt} is null)`,
        drafts: sql<number>`count(*) filter (where ${isDraft})`,
      })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(searchConditions.length > 0 ? sql.join(searchConditions, sql` AND `) : undefined);
    const counts = Object.fromEntries(Object.entries(c ?? {}).map(([k, v]) => [k, Number(v || 0)]));

    return NextResponse.json({
      items: patientSummaries(role, await withAccountMoney(db, role, patientList)),
      total,
      counts,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    });
  } catch (err) {
    console.error("Failed to fetch patients:", err);
    return NextResponse.json({ error: "Failed to fetch patients" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = await requireCan("patients.register");
  // Reception registers identity, contact and cover; clinical fields are a doctor's to write.
  const clinical = allows(session.role, "patients.editClinical");

  try {
    const body = await req.json();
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

    // Step 49: stored without titles, in natural case ("MRS FATIMA YUSUF" -> "Fatima Yusuf").
    const cleanSurname = personName(surname);
    const cleanFirstNames = personName(firstNames);
    if (!cleanSurname || !cleanFirstNames) {
      return NextResponse.json({ error: "Surname and First Name are required" }, { status: 400 });
    }
    // Step 49: these three are required, with no blank default.
    if (!String(dob ?? "").trim() && !String(age ?? "").trim()) {
      return NextResponse.json({ error: "Enter the date of birth, or the age if the date isn't known" }, { status: 400 });
    }
    if (!PAYMENT_ARRANGEMENTS.includes(body.arrangement)) {
      return NextResponse.json({ error: "Choose how the patient pays. Pick Cash if you don't know; it can be changed later." }, { status: 400 });
    }

    if (phone && !isValidNigerianPhone(phone)) {
      return NextResponse.json({ error: `Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
    }
    if (nextOfKinPhone && !isValidNigerianPhone(nextOfKinPhone)) {
      return NextResponse.json({ error: `Next of Kin Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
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
      return NextResponse.json({ error: scheme.error.issues[0]?.message ?? "Invalid payment scheme" }, { status: 400 });
    }

    const choice = accountChoiceSchema.safeParse(body.account ?? undefined);
    if (!choice.success) {
      return NextResponse.json({ error: choice.error.issues[0]?.message ?? "Choose a new or existing account" }, { status: 400 });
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
        return NextResponse.json({ error: "Choose the folder type" }, { status: 400 });
      }
      if (needsPrice(folder, folder.category)) {
        return NextResponse.json({ error: "That folder has no price yet. A super admin must set it on the price list first." }, { status: 400 });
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
    const duplicateChoice = body.duplicateChoice === "different" || body.duplicateChoice === "added_to_account" ? body.duplicateChoice : null;
    if (duplicates.length > 0 && !duplicateChoice) {
      return NextResponse.json({ error: "This may be someone already registered", duplicates }, { status: 409 });
    }

    // Auto-generate the account's Hospital Number if not provided (new accounts only).
    let mrn = hospitalNumber?.trim();
    if (!mrn) {
      const year = new Date().getFullYear();
      const randomDigits = Math.floor(1000 + Math.random() * 9000);
      mrn = `GCSH/${year}/${randomDigits}`;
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

    const actor = { id: session.user.id, name: session.user.name, role: getRole(session) };
    const c = choice.data;
    // A member inherits the account's arrangement; choosing another one is their own override.
    const [joining] = c.mode === "existing"
      ? await db.select({ arrangement: accounts.paymentArrangement }).from(accounts).where(eq(accounts.id, c.accountId))
      : [];
    const override = joining && joining.arrangement !== arrangement ? arrangement : null;
    const blocked = await billingApprovalError(db, actor, c.mode === "new" ? arrangement : override);
    if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });

    const result = await db.transaction(async (tx) => {
      const res = await registerPatient(
        tx,
        actor,
        { ...values, paymentArrangement: override },
        c.mode === "existing"
          ? c
          : { mode: "new", account: { ...c, hospitalNo: mrn, arrangement, allowBillingBalance } },
      );
      if (!res.ok) return res;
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
      return { ok: true as const, value: row! };
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    const newPatient = result.value;

    return NextResponse.json(patientSummary(session.role, newPatient), { status: 201 });
  } catch (err: any) {
    console.error("Failed to create patient:", err);
    if ((err?.code ?? err?.cause?.code) === "23505") {
      return NextResponse.json({ error: "Hospital Number already exists" }, { status: 409 });
    }
    return NextResponse.json({ error: "Failed to create patient file" }, { status: 500 });
  }
}
