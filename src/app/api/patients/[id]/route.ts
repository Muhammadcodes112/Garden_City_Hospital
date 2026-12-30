import { NextRequest, NextResponse } from "next/server";
import { allows, getRole, requireCan, requireRole } from "@/lib/authz";
import { patientDetailFor, patientSummary, withAccountMoney } from "@/lib/patient-summary";
import { db } from "@/db";
import { accounts, patients, formRecords, patientPayments, patientVitals, receipts, user, cashierShifts } from "@/db/schema";
import { and, eq, desc, getTableColumns, isNull, sql } from "drizzle-orm";
import { NIGERIAN_PHONE_MESSAGE, isValidNigerianPhone } from "@/lib/validators/phone";
import { PatientDeletionBlocked, deletePatientsCascade } from "@/lib/patient-deletion";
import { schemeFieldsSchema } from "@/lib/patient-scheme";
import { logEvent } from "@/lib/activity";
import { billingApprovalError } from "@/lib/accounts";
import { ARRANGEMENT_LABELS, PAYMENT_ARRANGEMENTS, schemeForArrangement, type PaymentArrangement } from "@/lib/payment-arrangement";
import { personName } from "@/lib/person-name";
import { stripDoctorTitle } from "@/lib/doctor-title";
import { labHistoryFor } from "@/lib/lab/work";

const CLINICAL_FIELDS = ["bloodGroup", "rhesus", "genotype", "allergies", "xRayNumber", "caseFileData", "doctor", "status"];

/** The request body, minus the fields the caller's role may not write. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the request body, as the handler always took it
function editableFields(role: string, body: Record<string, unknown>): Record<string, any> {
  const identity = allows(role, "patients.editIdentity");
  const clinical = allows(role, "patients.editClinical");
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body ?? {})) {
    // The old per-patient payment fields are the cashier's record, not the desk's.
    const allowed = k.startsWith("payment") ? allows(role, "billing.ledger") : CLINICAL_FIELDS.includes(k) ? clinical : identity;
    if (allowed) out[k] = v;
  }
  return out;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireCan("patients.search");
  const role = session.role;

  const { id } = await params;

  try {
    const [row] = await db
      .select({ ...getTableColumns(patients), accountArrangement: accounts.paymentArrangement, registrationPaid: accounts.registrationPaid })
      .from(patients)
      .innerJoin(accounts, eq(patients.accountId, accounts.id))
      .where(eq(patients.id, id));
    const [patient] = row ? await withAccountMoney(db, role, [row]) : [];
    if (!patient) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }

    // Step 37: each list below is only queried for a role that may see it.
    const clinical = allows(role, "clinical.read");
    // Step 42: reception reads the payment history too (billing.history); writing payment fields stays billing.ledger.
    const ledger = allows(role, "billing.history");

    // Fetch patient's medical form records (Lab, Prescription, Medical Report)
    const records = !clinical ? [] : await db
      .select({
        id: formRecords.id,
        patientId: formRecords.patientId, // Step 56: the view proves each record is this patient's
        type: formRecords.type,
        status: formRecords.status,
        updatedAt: formRecords.updatedAt,
        createdAt: formRecords.createdAt,
        data: formRecords.data,
      })
      .from(formRecords)
      .where(and(eq(formRecords.patientId, id), isNull(formRecords.deletedAt)))
      .orderBy(desc(formRecords.updatedAt));

    // Payment history is the cashier's receipts. patient_payments holds the
    // pre-receipt "Confirm Payment" clearances, kept read-only as history.
    const patientReceipts = !ledger ? [] : await db
      .select({
        id: receipts.id,
        patientId: receipts.patientId,
        receiptNo: receipts.receiptNo,
        issuedAt: receipts.issuedAt,
        payerName: receipts.payerName,
        totalKobo: receipts.totalKobo,
        paymentMode: receipts.paymentMode,
        status: receipts.status,
        voidReason: receipts.voidReason,
        issuedByName: sql<string>`coalesce(${cashierShifts.cashierName}, ${user.name})`,
      })
      .from(receipts)
      .innerJoin(user, eq(receipts.issuedBy, user.id))
      .innerJoin(cashierShifts, eq(receipts.shiftId, cashierShifts.id))
      .where(eq(receipts.patientId, id))
      .orderBy(desc(receipts.issuedAt));

    const payments = !ledger ? [] : await db
      .select()
      .from(patientPayments)
      .where(eq(patientPayments.patientId, id))
      .orderBy(desc(patientPayments.confirmedAt));

    const vitals = !clinical ? [] : await db
      .select()
      .from(patientVitals)
      .where(eq(patientVitals.patientId, id))
      .orderBy(desc(patientVitals.recordedAt));

    // Step 59: lab requests with their results, for those who may open lab requests (the lab included).
    const labHistory = allows(role, "lab.requests") ? await labHistoryFor(id) : [];

    return NextResponse.json(patientDetailFor(role, { patient, records, receipts: patientReceipts, payments, vitals, labHistory }));
  } catch (err) {
    console.error("Failed to fetch patient detail:", err);
    return NextResponse.json({ error: "Failed to fetch patient" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Reception edits identity, contact and cover; a doctor edits the clinical
  // fields. Each keeps only the fields their role may write (below).
  const session = await requireRole("super_admin", "reception", "doctor");

  const { id } = await params;

  try {
    const body = editableFields(session.role, await req.json());

    if (body.phone && !isValidNigerianPhone(body.phone)) {
      return NextResponse.json({ error: `Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
    }
    if (body.nextOfKinPhone && !isValidNigerianPhone(body.nextOfKinPhone)) {
      return NextResponse.json({ error: `Next of Kin Phone: ${NIGERIAN_PHONE_MESSAGE}` }, { status: 400 });
    }

    // The scheme is saved as a block: validated together, and stamped as set by the desk.
    // Step 31: the desk picks a payment arrangement and the scheme follows from it; older clients send a scheme.
    const { scheme, schemeNumber, schemeValidTo, companyName, arrangement, ...rest } = body;
    delete rest.schemeSetAt; // stamped here, never taken from the request
    delete rest.accountId; // moving between accounts is a logged super-admin action (Step 29)
    delete rest.paymentArrangement; // set from `arrangement` below, against the account's
    // Step 49: names are stored without titles, in natural case.
    if (typeof rest.surname === "string") rest.surname = personName(rest.surname);
    if (typeof rest.firstNames === "string") rest.firstNames = personName(rest.firstNames);
    if (typeof rest.nextOfKinName === "string") rest.nextOfKinName = personName(rest.nextOfKinName);
    if (typeof rest.doctor === "string") rest.doctor = stripDoctorTitle(rest.doctor);
    if (rest.surname === "" || rest.firstNames === "") {
      return NextResponse.json({ error: "Surname and First Name are required" }, { status: 400 });
    }
    let schemeUpdate = {};
    let arrangementChange: { from: PaymentArrangement; to: PaymentArrangement; hospitalNo: string } | null = null;
    if (arrangement !== undefined && !PAYMENT_ARRANGEMENTS.includes(arrangement)) {
      return NextResponse.json({ error: "Choose a payment arrangement" }, { status: 400 });
    }
    if (scheme !== undefined || arrangement !== undefined) {
      const parsed = schemeFieldsSchema.safeParse({
        scheme: arrangement !== undefined ? schemeForArrangement(arrangement) : scheme,
        schemeNumber,
        schemeValidTo,
        companyName,
      });
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid payment scheme" }, { status: 400 });
      }
      schemeUpdate = { ...parsed.data, schemeSetAt: new Date() };
    }
    if (arrangement !== undefined) {
      // The account's arrangement applies unless this patient is the exception.
      const [current] = await db
        .select({ own: patients.paymentArrangement, account: accounts.paymentArrangement, hospitalNo: accounts.hospitalNo })
        .from(patients)
        .innerJoin(accounts, eq(patients.accountId, accounts.id))
        .where(eq(patients.id, id));
      if (!current) return NextResponse.json({ error: "Patient not found" }, { status: 404 });
      const override = arrangement === current.account ? null : (arrangement as PaymentArrangement);
      const from = current.own ?? current.account;
      if (override !== current.own) {
        const actor = { id: session.user.id, name: session.user.name, role: getRole(session) };
        const blocked = await billingApprovalError(db, actor, override);
        if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
        schemeUpdate = { ...schemeUpdate, paymentArrangement: override };
        if (from !== arrangement) arrangementChange = { from, to: arrangement, hospitalNo: current.hospitalNo };
      }
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(patients)
        .set({
          ...rest,
          ...schemeUpdate,
          updatedAt: new Date(),
        })
        .where(eq(patients.id, id))
        .returning();
      if (row && arrangementChange) {
        await logEvent({
          tx,
          category: "billing",
          action: "patient.arrangement_changed",
          summary: `${session.user.name} changed ${row.firstNames} ${row.surname} (account ${arrangementChange.hospitalNo}) from ${ARRANGEMENT_LABELS[arrangementChange.from]} to ${ARRANGEMENT_LABELS[arrangementChange.to]}${row.paymentArrangement ? ", an exception to the account" : ", back to the account's arrangement"}`,
          actorId: session.user.id,
          actorLabel: session.user.name,
          actorRoleAtTime: getRole(session),
          targetType: "patient",
          targetId: id,
          metadata: { ...arrangementChange, override: row.paymentArrangement },
        });
      }
      return row;
    });

    if (!updated) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }

    return NextResponse.json(patientSummary(session.role, updated));
  } catch (err) {
    console.error("Failed to update patient:", err);
    return NextResponse.json({ error: "Failed to update patient" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  await requireCan("patients.delete");

  const { id } = await params;

  try {
    await db.transaction((tx) => deletePatientsCascade(tx, [id]));
    return NextResponse.json({ success: true, message: "Patient file deleted successfully" });
  } catch (err) {
    if (err instanceof PatientDeletionBlocked) return NextResponse.json({ error: err.message }, { status: 409 });
    console.error("Failed to delete patient:", err);
    return NextResponse.json({ error: "Failed to delete patient" }, { status: 500 });
  }
}
