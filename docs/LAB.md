# The laboratory (Steps 59 and 60)

A staff role, `laboratory`. Nobody is given it automatically: a super admin sets it per account in Settings → Users & roles.

## What the lab reaches

Tabs: Dashboard · Lab requests · Tests & prices · Patients · Messages · Settings. Nothing else (`src/lib/permissions.ts`: `lab.requests`, `lab.work`, `lab.paymentStatus`, `lab.catalogue`, plus the every-role `dashboard`, `messages`, `documents.open`, `settings.own`, and `patients.search`).

**Lab requests** (`/lab-requests`, its working page):

| Tab | Holds |
| --- | --- |
| Drafts | the lab's own requests saved as drafts; Continue reopens the form |
| Awaiting payment | the lab's own requests for cash patients, sent to the cashier, not yet paid |
| Waiting | requests a doctor completed (drafts aren't ready), and the lab's own once paid or charged to an account; unclaimed, no results; oldest first |
| In progress | claimed by someone in the lab, no results yet |
| Completed | results entered, the first entry in the last 7 days |

A claim is a signal, not a lock: anyone in the lab may enter the results. Two people pressing Claim at once: the first wins, the second is told who.

**The lab's own requests (Step 60).** "New request" opens `/lab-requests/new`: patient search or **Walk-in** (surname, first names, age, sex), the clinical information, the time of collection, then the priced catalogue as a three-column grid under its group headings (two columns under 1180px, one under 760px), with chips to show one group and a search. The panel on the right lists what is ticked with prices, the count, and TOTAL TO PAY. Nothing can be sent or saved until a test is ticked.

- A walk-in is registered on submit: a real hospital number (`reserve_hospital_block(1)`) on a Cash account marked `registered_by_lab`, with no folder fee.
- **Send** creates, in one transaction, the request (`form_records`, completed), its tests with their prices **frozen** (`lab_request_tests`: a trigger refuses UPDATE) and the total on `lab_work`.
  - Cash: `billing_status = awaiting_payment`; the cashier sees it as "Laboratory — 3 tests, ₦10,000.00" with Take payment, which fills the receipt at the frozen prices. The receipt (`labRequestId`) pays the request only when every test is on it; it moves to Waiting. Voiding that receipt puts it back.
  - Billing, NHIS, KACHMA, Corporate: one `lab` charge per test is posted to the account ledger and the request goes straight to Waiting (`awaiting_sample`).
- **Save as draft** keeps the tests without charging; a draft is priced again when it is sent.
- Every request the lab raises says "Laboratory" in the queues; the request page lists the tests (a panel with its contents), and every printout (PDF, image, share link) says "Raised by the laboratory" and "Referring Doctor: None".

Doctor-raised requests are unchanged: they go to Waiting as before, billed as before.

**Tests & prices** (`/lab-tests`). The catalogue (`lab_tests`, seeded with the hospital's 71 tests in nine groups; panels keep their contents in `sub_tests`). The lab reads it; **only a super admin** renames a test, changes a price (Enter to save), confirms a flagged price, adds a test, or removes one (deactivated, never deleted: sent requests name it). Every price change, and every confirmation, is a row in `lab_test_price_history` (append-only: a trigger refuses UPDATE and DELETE), with who and when; History shows it. A price change never touches a request already sent.

**Prices to check.** Sixteen prices were seeded with a "check this price" flag: the seven ₦30,000 haematology tests (bleeding, clotting, platelet, reticulocyte, prothrombin, coagulation, sickling time), T3/T4/TSH at ₦18,000 and the six fertility hormones at ₦12,000. The super admin's dashboard counts them until each is confirmed or corrected.

## What the lab sees of a patient

From `GET /api/patients/:id` (`patientDetailFor` in `src/lib/patient-summary.ts`): identity (with **age and sex**: reference ranges differ by both) and `labHistory`: completed lab requests with the clinical indication and their results. Not prescriptions, medical reports, vitals, medication, allergies, or any money field: those keys are absent from the JSON, not hidden in the page.

A doctor's draft lab request doesn't open for the lab (`canViewForm`, like the pharmacy and draft prescriptions).

## Payment: a chip, never an amount

`labPaymentChips` in `src/lib/lab/work.ts`:

- NHIS / KACHMA account: **Scheme · NHIS** / **Scheme · KACHMA**
- billing or company account: **On account**
- a request the lab raised for cash: **Paid** once its receipt is issued, else **Not paid** (Step 60)
- cash: **Paid** when every requested test is on an issued (not voided) receipt for the patient since the request was made, or, when the tests were posted to the account (autopost), when the account owes nothing. Otherwise **Not paid**.

Nothing in the code refuses an unpaid test: an emergency sample is run and the money sorted afterwards.

## Results

`lab_results`, **append-only** (a database trigger refuses UPDATE, and DELETE unless the lab request itself is being deleted). One line per requested test (`{ testId, label, value }`) plus a comment and who entered it. A correction is a new row with `corrects_id` and a required reason; the earlier entry stays, shown beneath as replaced. One first entry per request and one correction per entry (unique indexes), so two people can't fork the chain.

The requesting doctor is told (`lab_result` notification) when results are entered and again on a correction. The lab is told when a doctor completes a new request (`lab_request_waiting`).

**Step 51** (structured results) adds unit, reference range and flag to each line in `results`, and the per-test value fields to the same Results panel (`src/components/lab/lab-results-panel.tsx`): no table or flow changes.

## Dashboard

Awaiting payment · Waiting to run (amber when any has waited over 2 hours) · In progress · Completed today. Then the waiting queue as a table: time raised, patient, age/sex, tests, requested by, payment chip, Claim.

## Checks

`scripts/test-step59.ts` (static), and with `--http` against a dev server on a Neon branch: role × route × status for every staff page (expected status read from each page's and layout's own guard) and the main APIs, the lab's patient JSON, claim/results/correction, the lab-raised marking on the record and the printout.

`scripts/test-step60.ts` (static), and with `--db` on a Neon branch: the 71-test seed and its 16 flags, FBC + MP + Genotype = ₦10,000.00, a walk-in saved and registered, cash in the cashier's queue then Waiting once receipted (and back on a void), billing posted to the ledger and never queued, a price change leaving the sent total alone, the frozen-price and price-history triggers, drafts.
