import { requireSuperAdmin } from "@/lib/authz";
import { AppShell } from "@/components/layout/app-shell";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { getSavedSignatureUrl } from "@/lib/signature";
import { getSidebarData } from "@/lib/sidebar";

/**
 * The money page (Step 34) lives outside the (staff) group on purpose: that
 * group has a loading.tsx, which starts streaming (and commits a 200) before
 * a page's own check runs. Here the super-admin check runs before anything is
 * sent, so anyone else gets a real 403.
 */
export default async function FinanceLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSuperAdmin();
  const [signatureUrl, sidebar] = await Promise.all([getSavedSignatureUrl(session.user.id), getSidebarData(session.user)]);
  return (
    <MessagesPollProvider>
      <AppShell userName={session.user.name ?? session.user.email} userEmail={session.user.email} initialSignatureUrl={signatureUrl} sidebar={sidebar}>
        {children}
      </AppShell>
    </MessagesPollProvider>
  );
}
