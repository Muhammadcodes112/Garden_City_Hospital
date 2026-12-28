"use client";

import { useState } from "react";
import type { FormAutosave } from "@/hooks/use-form-autosave";
import { useConnection } from "@/components/offline/connection-pill";
import { ConflictDialog } from "@/components/offline/conflict-dialog";

/**
 * Step 54 C: where this form's work is, in words, always: "Saved on this PC",
 * "Syncing…", "Saved online ✓". A refusal says why and offers Try again; a
 * conflict opens the side-by-side choice.
 */
export function SaveStatus({ autosave }: { autosave: FormAutosave }) {
  const { status, record } = autosave;
  const connection = useConnection();
  const [choosing, setChoosing] = useState(false);
  if (status.state === "idle") return null;

  const link = "ml-1 font-medium text-[#086639] underline underline-offset-2";
  let body: React.ReactNode;
  let tone = "text-[#4A524E]";

  if (status.state === "syncing") body = "Syncing…";
  if (status.state === "online") {
    body = "Saved online ✓";
    tone = "text-[#053B22]";
  }
  if (status.state === "local") {
    const what = status.completing ? "Completed on this PC" : "Saved on this PC";
    const why = connection === "offline" ? " · goes online when the internet returns" : status.error ? ` · not sent yet: ${status.error}` : "";
    body = `${what}${why}`;
    tone = "text-[#8A5A00]";
  }
  if (status.state === "failed") {
    tone = "text-[#B12121]";
    body = (
      <>
        Saved on this PC, not sent: {status.error}
        <button type="button" className={link} onClick={() => void autosave.retry()}>
          Try again
        </button>
      </>
    );
  }
  if (status.state === "conflict") {
    tone = "text-[#8A5A00]";
    body = (
      <>
        Saved on this PC · changed online too
        <button type="button" className={link} onClick={() => setChoosing(true)}>
          Choose what to keep
        </button>
      </>
    );
  }

  return (
    <>
      <p className={`text-xs ${tone}`} role="status" aria-live="polite">
        {body}
      </p>
      {record?.conflict ? (
        <ConflictDialog open={choosing} onOpenChange={setChoosing} mine={record.payload} theirs={record.conflict} onResolve={autosave.resolve} />
      ) : null}
    </>
  );
}
