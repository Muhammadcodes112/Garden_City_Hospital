"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";

/** Step 48: browser errors carry the signed-in ROLE as a tag; never a name or email. */
export function SentryRole({ role }: { role: string }) {
  useEffect(() => {
    Sentry.setTag("role", role);
  }, [role]);
  return null;
}
