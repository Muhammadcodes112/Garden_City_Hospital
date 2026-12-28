import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { doctors } from "@/db/schema";
import { publicRoute } from "@/lib/authz";
import { withDoctorTitle } from "@/lib/doctor-title";

export const dynamic = "force-dynamic";

export async function GET() {
  publicRoute("public booking: the doctors list");
  try {
    const activeDoctors = await db
      .select({
        id: doctors.id,
        fullName: doctors.fullName,
        specialty: doctors.specialty,
        slotMinutes: doctors.slotMinutes,
      })
      .from(doctors)
      .where(eq(doctors.active, true));

    // Step 49: names are stored without "Dr."; it is added here, once.
    return NextResponse.json({ doctors: activeDoctors.map((d) => ({ ...d, fullName: withDoctorTitle(d.fullName) })) });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
