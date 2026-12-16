import Image from "next/image";
import { requirePharmacy } from "@/lib/authz";
import { AppShell } from "@/components/layout/app-shell";
import { UserMenu } from "@/components/layout/user-menu";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { getSavedSignatureUrl } from "@/lib/signature";
import { getSidebarData } from "@/lib/sidebar";
import { HOSPITAL_NAME } from "@/lib/brand";

/**
 * The pharmacy (Step 33). A pharmacist gets a plain header and no clinical
 * navigation, like the cashier; a super admin sees it inside the AppShell.
 */
export default async function PharmacyLayout({ children }: { children: React.ReactNode }) {
  const { session, role } = await requirePharmacy();

  if (role === "pharmacist") {
    return (
      <div className="min-h-dvh bg-background">
        <header className="bg-brand-black text-white print:hidden">
          <div className="flex h-14 items-center gap-3 px-3 sm:px-5">
            <Image src="/brand/logo-mark-dark.svg" alt={HOSPITAL_NAME} width={36} height={36} className="shrink-0 rounded-sm bg-white/10 p-0.5" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight">Pharmacy</p>
              <p className="truncate text-[11px] leading-tight text-white/70">{HOSPITAL_NAME}</p>
            </div>
            <span className="flex-1" />
            <UserMenu userName={session.user.name ?? session.user.email} userEmail={session.user.email} showSignature={false} />
          </div>
          <div className="h-1 w-full bg-gradient-to-r from-brand-black via-brand-red to-brand-orange" aria-hidden />
        </header>
        <main className="p-3 sm:p-5">{children}</main>
      </div>
    );
  }

  const [signatureUrl, sidebar] = await Promise.all([getSavedSignatureUrl(session.user.id), getSidebarData(session.user)]);
  return (
    <MessagesPollProvider>
      <AppShell userName={session.user.name ?? session.user.email} userEmail={session.user.email} initialSignatureUrl={signatureUrl} sidebar={sidebar}>
        {children}
      </AppShell>
    </MessagesPollProvider>
  );
}
