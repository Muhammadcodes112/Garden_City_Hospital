import { CloudOff, Lock, TriangleAlert } from "lucide-react";

/**
 * Step 55 B: shown IN PLACE of a document preview when it can't be drawn,
 * saying why in words. A refusal is a permission, not a fault, and being
 * offline is neither: never a browser error page in a frame.
 */
export type UnavailableKind = "refused" | "offline" | "error" | "gone";

const ICONS = { refused: Lock, offline: CloudOff, error: TriangleAlert, gone: TriangleAlert } as const;

export function DocumentUnavailable({ kind, message }: { kind: UnavailableKind; message: string }) {
  const Icon = ICONS[kind];
  return (
    <div role="status" className="mx-auto w-full max-w-[440px] rounded-[10px] border border-[#E3E6E4] bg-white px-4 py-3.5 text-left">
      <div className="flex items-start gap-3">
        <Icon className={kind === "refused" ? "mt-0.5 h-4 w-4 shrink-0 text-[#4A524E]" : "mt-0.5 h-4 w-4 shrink-0 text-[#8A5A00]"} aria-hidden />
        <p className="text-[13px] leading-relaxed text-[#141917]">{message}</p>
      </div>
    </div>
  );
}
