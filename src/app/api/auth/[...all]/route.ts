import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";
import { publicRoute } from "@/lib/authz";

const handler = toNextJsHandler(auth);

// Sign-in, sign-out and the session: public by nature, better-auth checks the credentials.
export async function GET(req: Request) {
  publicRoute("better-auth: session and sign-in endpoints");
  return handler.GET(req);
}

// This is an invite-free application: there is no self sign-up through
// better-auth's own endpoint (patients sign up through /api/sign-up, and
// staff accounts are created by a super admin). Block the public sign-up
// endpoint here so it can't be hit directly.
export async function POST(req: Request) {
  publicRoute("better-auth: sign-in and sign-out; its own sign-up endpoint is refused");
  const url = new URL(req.url);
  if (url.pathname.endsWith("/sign-up/email")) {
    return new Response("Not found", { status: 404 });
  }
  return handler.POST(req);
}
