import "server-only";
import * as Sentry from "@sentry/nextjs";
import { forbidden, unauthorized } from "next/navigation";
import { getSession } from "@/lib/session";
import { STAFF_ROLES, allows, type Action, type Role, type StaffRole } from "@/lib/permissions";

export { STAFF_ROLES, allows, type Action, type Role, type StaffRole } from "@/lib/permissions";
export { publicRoute } from "@/lib/route-declaration";

/**
 * The single authorization checkpoint (Step 37). Every page, route handler
 * and server action calls one of requireRole / requireCan as its FIRST line
 * (scripts/test-route-coverage.ts fails on any that doesn't), or
 * declares itself public with publicRoute() / cronRoute().
 *
 * They THROW, never return false: a refusal is Next's forbidden() or
 * unauthorized() (next/navigation), a real 403/401 in route handlers and the
 * forbidden.tsx page in rendered routes. There is no boolean a caller could
 * forget to check. Who may do what lives in src/lib/permissions.ts.
 */

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type SessionUser = Session["user"] & {
  role?: Role | null;
  banned?: boolean | null;
  deletedAt?: string | Date | null;
};

function roleOf(session: Session): Role {
  const role = ((session.user as SessionUser).role ?? "patient") as Role;
  // Step 48: every Sentry event from this request says which role hit it (never who).
  Sentry.setTag("role", role);
  return role;
}

/** Signed in, not banned, not deleted. Internal: callers state a role with requireRole / requireCan. */
async function signedIn(): Promise<Session> {
  const session = await getSession();
  if (!session) unauthorized();
  const u = session.user as SessionUser;
  if (u.banned || u.deletedAt) unauthorized();
  return session;
}

/** The session, if its role is one of `roles`; otherwise a 403. */
export async function requireRole(...roles: readonly Role[]): Promise<Session & { role: Role }> {
  const session = await signedIn();
  const role = roleOf(session);
  if (!roles.includes(role)) forbidden();
  return Object.assign(session, { role });
}

/** The session, if its role may perform `action` (src/lib/permissions.ts); otherwise a 403. */
export async function requireCan(action: Action): Promise<Session & { role: StaffRole }> {
  const session = await signedIn();
  const role = roleOf(session);
  can({ role }, action);
  return Object.assign(session, { role: role as StaffRole });
}

/** Throws a 403 unless `user` may perform `action`. Never returns false. */
export function can(user: { role?: string | null }, action: Action): void {
  if (!allows(user.role, action)) forbidden();
}

/**
 * Vercel Cron: when CRON_SECRET is set, the request must carry
 * `Bearer CRON_SECRET`, or it gets a 401. (Unset, the cron routes stay open,
 * as they were before Step 37: see .env.example.)
 */
export function cronRoute(request: Request): void {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) unauthorized();
}

/** Reads the role off an already-fetched session without re-authorizing. */
export function getRole(session: Session): Role {
  return roleOf(session);
}
