# Document viewer (Step 63)

One viewer, `src/components/forms/document-viewer.tsx`, shows every printed
document: lab request, prescription, medical report, receipt, medical
(discharge) bill and statement of account. Its entry points:

| Page | Shows |
| --- | --- |
| `/documents/[recordId]` | a lab request, prescription or medical report |
| `/documents/receipt/[id]` (`?account=` from an account's Payments) | a receipt |
| `/documents/bill/[id]` | a medical bill |
| `/documents/statement/[accountId]` (`?from=&to=`) | a statement |
| `/s/[token]` | a shared form (the public link) |
| Records → Preview | a form, in a dialog |

## What it draws

The document's own print HTML (the same the PDF is made from), in sandboxed
iframes, with its `@media screen` rules switched off so it looks as it prints.
`src/lib/document-pages.ts` reads the page size and margins from the template
(`@page size`, `<meta name="pdf-margin">`, the header and footer templates) and
breaks the pages as Chrome does when printing: each `.page` is a sheet, a long
one runs on under the last whole element that fits, never inside
`break-inside: avoid`, and a table repeats its `<thead>`. The medical report's
letterhead and footer, which the PDF draws in its margins, are drawn there too.

Print, Download PDF and the PDF routes are unchanged (checked byte for byte
when this was built). Save image asks the document's route for `?png=1&page=N`,
a 3× picture of that page.

## Zoom

- Opens on **Fit page**: the whole page, centred, clear of the zoom bar.
- Ctrl (⌘) + wheel zooms about the pointer; the browser's own zoom never fires.
  Plain wheel scrolls, Shift + wheel scrolls sideways.
- Drag to move when the page is bigger than the window (grab cursor).
- Keys: `+` `−` zoom, `0` Fit page, `1` 100%. Range 10–600%.
- Resizing the window refits only on Fit page or Fit width.
- Documents of several pages stack with a gap; the bar shows "Page n of N".

Tests: `npx tsx scripts/test-step63.ts`.
