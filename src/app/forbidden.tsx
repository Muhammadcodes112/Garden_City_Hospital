import Link from "next/link";
import { ShieldAlert } from "lucide-react";

/**
 * Next's 403 page (forbidden() from requireRole/requireCan, src/lib/authz.ts).
 * Plain on purpose: a signed-in member of staff opened a page that belongs
 * to another role. Home is the dashboard, which every staff role has; a
 * patient is redirected to their own area before they get here.
 */
export default function Forbidden() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center bg-background px-4 text-center">
      <div className="mb-6 flex items-center justify-center rounded-full bg-muted p-4">
        <ShieldAlert className="h-10 w-10 text-muted-foreground" aria-hidden />
      </div>
      <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">This area is for a different role</h1>
      <p className="mt-3 max-w-md text-sm text-muted-foreground">
        Your account doesn&apos;t use this page. If you need it for your work, ask a super admin to check your role.
      </p>
      <Link
        href="/dashboard"
        className="mt-8 inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
      >
        Go to my dashboard
      </Link>
    </div>
  );
}
