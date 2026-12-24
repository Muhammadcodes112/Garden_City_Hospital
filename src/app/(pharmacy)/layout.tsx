import { requireRole, STAFF_ROLES } from "@/lib/authz";
import { AppShell } from "@/components/layout/app-shell";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { getSavedSignatureUrl } from "@/lib/signature";
import { getSidebarData } from "@/lib/sidebar";

/**
 * The pharmacy (Step 33). Since Step 37 the pharmacy has a dashboard, the
 * price list and messages too, so it gets the AppShell like every role; the
 * page itself states who may open it.
 */
export default async function PharmacyLayout({ children }: { children: React.ReactNode }) {
  const session = await requireRole(...STAFF_ROLES);
  const [signatureUrl, sidebar] = await Promise.all([getSavedSignatureUrl(session.user.id), getSidebarData(session.user)]);
  return (
    <MessagesPollProvider>
      <AppShell userName={session.user.name ?? session.user.email} userEmail={session.user.email} initialSignatureUrl={signatureUrl} sidebar={sidebar}>
        {children}
      </AppShell>
    </MessagesPollProvider>
  );
}
