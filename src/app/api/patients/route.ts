import { NextRequest, NextResponse } from "next/server";
import { getRole, requireCan } from "@/lib/authz";
import { patientSummaries, withAccountMoney } from "@/lib/patient-summary";
import { db } from "@/db";
import { accounts, patients, formRecords } from "@/db/schema";
import { eq, getTableColumns, ilike, isNull, not, or, desc, sql } from "drizzle-orm";
import { registerFromRequest } from "@/lib/patient-registration";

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
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Expected the patient's details" }, { status: 400 });
  const res = await registerFromRequest({ id: session.user.id, name: session.user.name, role: getRole(session) }, body);
  return NextResponse.json(res.body, { status: res.status });
}
