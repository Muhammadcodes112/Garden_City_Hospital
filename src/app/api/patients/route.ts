import { NextRequest, NextResponse } from "next/server";
import { allows, getRole, requireCan } from "@/lib/authz";
import { patientSummaries, patientSummary, withAccountMoney } from "@/lib/patient-summary";
import { db } from "@/db";
import { accounts, patients, formRecords } from "@/db/schema";
import { eq, getTableColumns, ilike, isNull, or, desc, sql } from "drizzle-orm";
import { NIGERIAN_PHONE_MESSAGE, isValidNigerianPhone } from "@/lib/validators/phone";
import { schemeFieldsSchema } from "@/lib/patient-scheme";
import { billingApprovalError, registerPatient } from "@/lib/accounts";
import { PAYMENT_ARRANGEMENTS, arrangementForScheme, schemeForArrangement, type PaymentArrangement } from "@/lib/payment-arrangement";
import { ACCOUNT_TYPES } from "@/lib/account-labels";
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

    if (statusFilter !== "all") {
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
        all: sql<number>`count(*)`,
        outpatient: sql<number>`count(*) filter (where ${patients.status} ilike '%Outpatient%')`,
        inpatient: sql<number>`count(*) filter (where ${patients.status} ilike '%Inpatient%' or ${patients.status} ilike '%Admitted%')`,
        awaiting: sql<number>`count(*) filter (where ${accounts.registrationPaid} = false)`,
        unset: sql<number>`count(*) filter (where ${patients.schemeSetAt} is null)`,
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

    if (!surname || !firstNames) {
      return NextResponse.json({ error: "Surname and First Name are required" }, { status: 400 });
    }

    if (phone && !isValidNigerianPhone(phone)) {
      return NextResponse.json({ error: `Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
    }
    if (nextOfKinPhone && !isValidNigerianPhone(nextOfKinPhone)) {
      return NextResponse.json({ error: `Next of Kin Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
    }

    // Step 31: the desk picks one payment arrangement; the scheme follows from it. Older clients send a scheme.
    const arrangement: PaymentArrangement = PAYMENT_ARRANGEMENTS.includes(body.arrangement)
      ? body.arrangement
      : arrangementForScheme(body.scheme);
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

    // Auto-generate the account's Hospital Number if not provided (new accounts only).
    let mrn = hospitalNumber?.trim();
    if (!mrn) {
      const year = new Date().getFullYear();
      const randomDigits = Math.floor(1000 + Math.random() * 9000);
      mrn = `GCSH/${year}/${randomDigits}`;
    }

    const values = {
      label: typeof body.label === "string" ? body.label.trim().toUpperCase() || null : null,
      surname: surname.trim(),
      firstNames: firstNames.trim(),
      age: age || "",
      sex: sex || "",
      dob: dob || "",
      maritalStatus: maritalStatus || "",
      phone: phone || "",
      address: address || "",
      nextOfKinName: nextOfKinName || "",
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
      doctor: doctor || "",
      ...scheme.data,
      // Registered without a scheme in the request (older clients): leave it in the "not set" backlog.
      schemeSetAt: body.scheme || body.arrangement ? new Date() : null,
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
