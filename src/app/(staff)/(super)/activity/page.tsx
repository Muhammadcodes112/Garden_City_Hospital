import { redirect } from "next/navigation";
import { publicRoute } from "@/lib/route-declaration";

export default function Page() {
  publicRoute("moved: redirects to settings, which checks the role");
  redirect("/settings?tab=activity");
}
