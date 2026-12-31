import { requireCan } from "@/lib/authz";
import { getSavedSignatureUrl } from "@/lib/signature";
import { LocalForm } from "@/components/offline/local-form";

export const dynamic = "force-dynamic";

/** Step 54: a new form that starts on this PC and works with no internet (src/components/offline/local-form.tsx). */
export default async function NewLabDraftPage() {
  const session = await requireCan("clinical.write");
  const savedSignatureUrl = await getSavedSignatureUrl(session.user.id);
  return <LocalForm type="lab" savedSignatureUrl={savedSignatureUrl} userName={session.user.name} />;
}
