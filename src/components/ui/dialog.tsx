"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/60 backdrop-blur-xs data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/*
 * docs/UI.md rule 18: a dialog never grows past the window. The shell is the
 * .dialog classes in globals.css (max-height min(90vh, 640px); header and
 * footer pinned; only the body scrolls). DialogContent sorts its children into
 * those slots: DialogHeader on top, DialogFooter at the bottom, the rest in the
 * scrolling body. A footer inside a <form> (or any plain wrapper) is found one
 * level down, and that wrapper becomes part of the column. layout="custom" is
 * for a dialog that lays out its own header and scroll region (p-0 dialogs):
 * it keeps the ceiling and the column, and sorts nothing.
 */
function isOfType(node: React.ReactNode, type: unknown): node is React.ReactElement {
  return React.isValidElement(node) && node.type === type;
}

type WithChildren = { children?: React.ReactNode; className?: string };

/** Top-level children, with fragments opened so their footer can be found. */
function flatten(children: React.ReactNode): React.ReactNode[] {
  return React.Children.toArray(children).flatMap((c) =>
    isOfType(c, React.Fragment) ? flatten((c.props as WithChildren).children) : [c],
  );
}

/** A footer somewhere inside plain elements (not inside another component, whose children we can't see rendered). */
function holdsFooter(node: React.ReactNode): boolean {
  if (!React.isValidElement(node)) return false;
  if (node.type === DialogFooter) return true;
  if (typeof node.type !== "string" && node.type !== React.Fragment) return false;
  return flatten((node.props as WithChildren).children).some(holdsFooter);
}

function arrange(children: React.ReactNode): React.ReactNode {
  const items = flatten(children);
  const headers = items.filter((c) => isOfType(c, DialogHeader));
  const rest = items.filter((c) => !isOfType(c, DialogHeader));
  const header = headers.length ? <div className="dialog-header my-0 pb-4">{headers}</div> : null;

  if (rest.some((c) => isOfType(c, DialogFooter))) {
    const body = rest.filter((c) => !isOfType(c, DialogFooter));
    return (
      <>
        {header}
        {body.length ? <div className="dialog-body -mx-6 my-0 grid content-start gap-4 px-6 py-0.5">{body}</div> : null}
        <div className="dialog-footer my-0 pt-4">{rest.filter((c) => isOfType(c, DialogFooter))}</div>
      </>
    );
  }

  const wrapper = rest.find(holdsFooter) as React.ReactElement<WithChildren> | undefined;
  if (wrapper) {
    const props = wrapper.props;
    return (
      <>
        {header}
        {rest.filter((c) => c !== wrapper)}
        {React.cloneElement(wrapper, { className: cn(props.className, "dialog-wrap") }, arrange(props.children))}
      </>
    );
  }

  return (
    <>
      {header}
      {rest.length ? <div className="dialog-body -mx-6 my-0 grid content-start gap-4 px-6 py-0.5">{rest}</div> : null}
    </>
  );
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { layout?: "shell" | "custom" }
>(({ className, children, layout = "shell", ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "dialog fixed left-[50%] top-[50%] z-50 w-full max-w-lg translate-x-[-50%] translate-y-[-50%] border border-border bg-card p-6 shadow-xl duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-xl text-foreground",
        className,
      )}
      {...props}
    >
      {layout === "custom" ? children : arrange(children)}
      <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground">
        <X className="h-4 w-4" />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPortal>
));
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

/** Sticky as a fallback: a footer inside a child component can't be lifted out of the body, so it sticks to its bottom. */
const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("sticky bottom-0 flex flex-col-reverse bg-card sm:flex-row sm:justify-end sm:space-x-2", className)}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-lg font-semibold leading-none tracking-tight text-foreground", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
