"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { DocumentViewer } from "@/components/forms/document-viewer";
import { FORM_TYPE_LABELS } from "@/lib/routes";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recordId: string;
  filename: string;
  /** Skips filename-sniffing when the real form type is already known (e.g. from a message attachment). */
  formType?: "lab" | "prescription" | "medical_report";
  /** Step 63: for the viewer's title bar, where the caller knows them. */
  patientName?: string;
  hospitalNumber?: string;
};

/** A form opened over the page (Records, Messages): the same viewer as /documents, in a dialog. */
export function PdfPreviewDialog({ open, onOpenChange, recordId, filename, formType: formTypeProp, patientName, hospitalNumber }: Props) {
  const formType =
    formTypeProp ??
    (filename.includes("LabRequest") ? "lab" : filename.includes("Prescription") ? "prescription" : "medical_report");
  const title = FORM_TYPE_LABELS[formType];

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[92vh] w-[min(1200px,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[#E3E6E4] shadow-2xl outline-none"
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <DocumentViewer
            source={{ kind: "form", recordId }}
            title={title}
            patientName={patientName}
            hospitalNumber={hospitalNumber}
            filename={filename.replace(/\.pdf$/i, "")}
            onClose={() => onOpenChange(false)}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
