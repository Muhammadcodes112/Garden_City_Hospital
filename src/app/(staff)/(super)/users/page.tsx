import { redirect } from "next/navigation";
import { requireCan } from "@/lib/authz";

export default async function Page() {
  await requireCan("management");
  redirect("/settings?tab=users");
}
