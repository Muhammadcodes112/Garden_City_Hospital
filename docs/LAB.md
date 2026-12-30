# The laboratory (Step 59)

A staff role, `laboratory`. Nobody is given it automatically: a super admin sets it per account in Settings → Users & roles.

## What the lab reaches

Tabs: Dashboard · Lab requests · Patients · Messages · Settings. Nothing else (`src/lib/permissions.ts`: `lab.requests`, `lab.work`, `lab.paymentStatus`, plus the every-role `dashboard`, `messages`, `documents.open`, `settings.own`, and `patients.search`).

**Lab requests** (`/lab-requests`, its working page):

| Tab | Holds |
| --- | --- |
| Waiting | requests a doctor completed (drafts aren't ready), unclaimed, no results; oldest first |
| In progress | claimed by someone in the lab, no results yet |
| Completed | results entered, the first entry in the last 7 days |

A claim is a signal, not a lock: anyone in the lab may enter the results. Two people pressing Claim at once: the first wins, the second is told who.

**Walk-in requests.** "New walk-in request" raises a request for a registered patient who asks for a test without a doctor. It is stored as a completed lab request with a `lab_work` row `raised_by_lab = true`. The queue says "Laboratory (walk-in)"; the request page and every printout (PDF, image, share link) say "Raised by the laboratory: no doctor ordered this test", and "Referring Doctor: None". The patient must be registered first: registering is reception's job.

## What the lab sees of a patient

From `GET /api/patients/:id` (`patientDetailFor` in `src/lib/patient-summary.ts`): identity (with **age and sex**: reference ranges differ by both) and `labHistory`: completed lab requests with the clinical indication and their results. Not prescriptions, medical reports, vitals, medication, allergies, or any money field: those keys are absent from the JSON, not hidden in the page.

A doctor's draft lab request doesn't open for the lab (`canViewForm`, like the pharmacy and draft prescriptions).

## Payment: a chip, never an amount

`labPaymentChips` in `src/lib/lab/work.ts`:

- NHIS / KACHMA account: **Scheme · NHIS** / **Scheme · KACHMA**
- billing or company account: **On account**
- cash: **Paid** when every requested test is on an issued (not voided) receipt for the patient since the request was made, or, when the tests were posted to the account (autopost), when the account owes nothing. Otherwise **Not paid**.

Nothing in the code refuses an unpaid test: an emergency sample is run and the money sorted afterwards.

## Results

`lab_results`, **append-only** (a database trigger refuses UPDATE, and DELETE unless the lab request itself is being deleted). One line per requested test (`{ testId, label, value }`) plus a comment and who entered it. A correction is a new row with `corrects_id` and a required reason; the earlier entry stays, shown beneath as replaced. One first entry per request and one correction per entry (unique indexes), so two people can't fork the chain.

The requesting doctor is told (`lab_result` notification) when results are entered and again on a correction. The lab is told when a doctor completes a new request (`lab_request_waiting`).

**Step 51** (structured results) adds unit, reference range and flag to each line in `results`, and the per-test value fields to the same Results panel (`src/components/lab/lab-results-panel.tsx`): no table or flow changes.

## Dashboard

Waiting (amber when any has waited over 2 hours) · In progress · Completed today · Unpaid among waiting. Then the waiting queue as a table: time raised, patient, age/sex, tests, requested by, payment chip, Claim.

## Checks

`scripts/test-step59.ts` (static), and with `--http` against a dev server on a Neon branch: role × route × status for every staff page (expected status read from each page's and layout's own guard) and the main APIs, the lab's patient JSON, claim/results/correction, the walk-in marking on the record and the printout.
