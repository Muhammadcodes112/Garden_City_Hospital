import { checkConnection } from "@/lib/offline/connectivity";
import type { UnavailableKind } from "@/components/forms/document-unavailable";

export type DocumentFailure = { kind: UnavailableKind; message: string };

/**
 * Step 55 B: why a document request failed, in words the person can act on.
 * `res` is null when the request never got an answer.
 */
export async function describeDocumentFailure(res: Response | null): Promise<DocumentFailure> {
  if (!res) {
    return (await checkConnection())
      ? { kind: "offline", message: "Cannot load the preview — the server didn't answer. Try again in a moment." }
      : { kind: "offline", message: "Cannot load the preview — this PC is offline. Sync and try again." };
  }
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    return { kind: "refused", message: body?.error ?? "Your role can't open this document. Ask a super admin if you need it for your work." };
  }
  if (res.status === 401) return { kind: "refused", message: "You've been signed out. Sign in again to open this document." };
  if (res.status === 404) return { kind: "gone", message: "This document is no longer available. It may have been deleted, or the link has expired." };
  return { kind: "error", message: `Cannot load the preview — the server had an error (${res.status}). Try again; if it keeps happening, tell a super admin.` };
}
