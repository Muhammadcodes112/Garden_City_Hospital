import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getRole, publicRoute } from "@/lib/authz";
import { homeFor } from "@/lib/permissions";

export default async function RootPage() {
  publicRoute("sends a visitor to sign in, and a signed-in user to their own home");
  const session = await getSession();
  if (!session) redirect("/sign-in");
  redirect(homeFor(getRole(session)));
}
