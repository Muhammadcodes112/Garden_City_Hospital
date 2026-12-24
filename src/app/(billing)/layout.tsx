import { requireRole, STAFF_ROLES } from "@/lib/authz";
import { AppShell } from "@/components/layout/app-shell";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { getSavedSignatureUrl } from "@/lib/signature";
import { getSidebarData } from "@/lib/sidebar";

/**
 * Sponsor accounts and the admissions board (Steps 29-30). Every staff role
 * gets the AppShell with its own navigation (Step 37); each page states who
 * may open it. This group has no loading.tsx, so a refusal is a real 403.
 */
export default async function BillingLayout({ children }: { children: React.ReactNode }) {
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
