import Image from "next/image";
import Link from "next/link";
import { requireBillingAccess } from "@/lib/authz";
import { AppShell } from "@/components/layout/app-shell";
import { UserMenu } from "@/components/layout/user-menu";
import { MessagesPollProvider } from "@/hooks/use-messages-poll";
import { getSavedSignatureUrl } from "@/lib/signature";
import { getSidebarData } from "@/lib/sidebar";
import { HOSPITAL_NAME } from "@/lib/brand";

/**
 * Sponsor account pages (Step 29) are shared by clinical staff and the
 * cashier. Staff see them inside the usual AppShell; a cashier gets the
 * cashier area's plain header, with no clinical navigation.
 */
export default async function BillingLayout({ children }: { children: React.ReactNode }) {
  const { session, role } = await requireBillingAccess();

  if (role === "cashier") {
    return (
      <div className="min-h-dvh bg-background">
        <header className="bg-brand-black text-white print:hidden">
          <div className="flex h-14 items-center gap-3 px-3 sm:px-5">
            <Image src="/brand/logo-mark-dark.svg" alt={HOSPITAL_NAME} width={36} height={36} className="shrink-0 rounded-sm bg-white/10 p-0.5" />
            <Link href="/cashier" className="text-sm font-semibold text-white/80 underline-offset-2 hover:text-white hover:underline">
              Back to the desk
            </Link>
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
