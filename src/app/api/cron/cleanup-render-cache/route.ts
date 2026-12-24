import { NextResponse } from "next/server";
import { pruneRenderCache } from "@/lib/pdf-cache";
import { cronRoute } from "@/lib/authz";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  cronRoute(request);

  try {
    const result = await pruneRenderCache();
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    console.error("Render cache cleanup failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
