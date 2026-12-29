# Working without internet (Step 54)

The hospital keeps working through an internet outage of hours, up to about a day.
Forms and the cashier desk work on a PC with no connection, and what was done
offline goes online when the connection returns.

Built in five phases. This file says what each one does and what it does not.

| Phase | What | State |
|---|---|---|
| 1 | The app opens offline; Online/Offline pill; outage log | built |
| 2 | Local store, forms offline, sync, idempotency, conflicts, stuck-sync list | built |
| 3 | Receipt number blocks, offline sales at the cashier desk | built |
| 4 | Hospital number blocks, offline registration | built |
| 5 | Offline dispensing, the rest of the online-only greying | built |

## The local store is NOT encrypted

Unsynced work (form drafts, receipts, registrations) is kept in the browser's
IndexedDB on the PC, **in plain form**. This was decided deliberately: a draft
that can't be recovered after a browser crash defeats the point, and a store
locked with a session key is lost exactly when it is needed.

The protection is **a separate Windows account for each member of staff**, set
up at the hospital. Each Windows account has its own browser profile, so its
own store and its own saved pages. Within one profile, work is also filed under
the staff member who created it, so one person never sees another's unsynced
work (phase 2), but anyone with access to the Windows account can read the
files. Don't assume otherwise.

What else is kept on the PC:
- **Saved pages** (the service worker's caches): the screens of the person
  signed in. Deleted on sign-out.
- **Unsent form work** (IndexedDB `gch-offline`, store `outbox`): the form and
  its patient's details, until the server has it; never more than 7 days.
- **The last 50 patients each person worked on** (IndexedDB, store `patients`):
  name, age, sex, phone, address, hospital number, so they can be found offline.
- **Form version numbers** (localStorage `gch-form-versions`): numbers only.
- **Outages not yet sent** (localStorage): times only, no patient data.
- **A device id** (localStorage): a random id for the PC, so outages are counted per PC.

## Signing in

Signing in needs the internet. Whoever is signed in stays signed in through an
outage and keeps working. After signing out, nobody can sign in on that PC until
the connection returns. No password or password check is stored on the PC.

## Phase 1: the app opens offline

- **Service worker:** [Serwist](https://serwist.pages.dev) 9.6, `@serwist/turbopack`.
  It is the maintained choice for the App Router: next-pwa's last release was in
  2022, and its fork `@ducanh2912/next-pwa` needs webpack and points to Serwist
  itself. This version of Next.js builds with Turbopack and its PWA guide links
  Serwist. The worker is `src/sw/sw.ts`, built at deploy and served at
  `/serwist/sw.js` by `src/app/serwist/[path]/route.ts`. It is off in
  `next dev`: test with `next build && next start`.
- **Precached at install:** the built JS and CSS, the fonts, the logo and brand
  images, and `/offline` (the page shown when a page was never saved on this PC).
- **Saved pages:** while online, the pages in the signed-in person's sidebar are
  fetched and kept, at most once an hour each (`src/lib/offline/page-cache.ts`).
  Online-only pages (Money, Activity log, Settings, Claims) are never kept. Pages
  with a query are never fetched to warm (opening a record logs "viewed"), nor
  `/…/new` pages (they create a draft).
- **Page loads:** the network if it answers within 4 seconds, else the saved copy.
  A router with dead fibre makes requests hang rather than fail; the 4 seconds is
  what keeps the app from freezing then.
- **No auto-reload:** Serwist's reload-on-reconnect is off. It would wipe a form
  someone was typing in.

## Online or offline: how the app decides

`navigator.onLine` only knows about the cable or Wi-Fi: a connected router with
dead internet still says "online". So the app asks `/api/health?probe=1` (which
answers without touching the database, so polling doesn't keep Neon awake):

- at app open, and when the browser says the network is back;
- every minute while online, every 15 seconds while offline;
- on **Sync now**.

The browser's "offline" event is believed at once. One tab per PC does the
checking (a Web Lock picks it) and tells the others, so tabs agree and an outage
is counted once.

The pill in the app bar says **Online** (green), **Offline — 4 items waiting**
(amber) or **Checking connection…**, with **Sync now** beside it.

## Outages

Each PC records when it went offline and when it came back
(`src/lib/offline/connectivity.ts`), keeps the record until the server has it,
and sends it to `/api/offline/outages`. The id is made on the PC, so a record
sent twice is stored once (`device_outages`, `scripts/migrate-step54.ts`).
If the app was closed during an outage, the outage ends when the PC was last
seen offline.

**Settings → Offline** shows each month: outages, PCs affected, total minutes,
the longest. A PC that was switched off saw nothing, so short of a PC running
all day, the figures are a lower bound.

## Phase 2: forms offline

Lab requests, prescriptions and medical reports.

- **Saved to the PC first, always.** Every change goes to IndexedDB
  (`src/lib/offline/store.ts`, with [idb](https://github.com/jakearchibald/idb),
  a 1 KB wrapper: one store and two indexes need nothing bigger, so not Dexie),
  then to the server through the sync queue, online too. The offline path is
  the one used every day, so it is the one that is tested every day.
- **One store, one record per form per person**, with the fields the spec
  names: id (made on the PC), type, payload, created_by, created_at, device_id,
  sync_state (pending, syncing, synced, failed, plus conflict), attempts,
  last_error. A later change replaces the waiting one. Deleted the moment the
  server confirms; anything older than 7 days is deleted regardless.
- **New forms start on the PC:** "New lab request" opens `/lab/draft` (and
  `/prescription/draft`, `/medical-report/draft`), a page saved on the PC. The
  form's id and its new patient's id are made there; the first sync creates
  both online with those ids. The report number is given then. Sharing and the
  medication chart appear once the form is opened from the list after that.
- **On each form list**, "On this PC, not yet online" lists the person's unsent
  work of that kind, each row opening the form with it.
- **Status, in words, on every form:** Saved on this PC · Syncing… · Saved
  online ✓. A refusal says why, with Try again. The pill counts the work waiting.
- **Completing offline:** checked on the PC with the server's own rules first,
  then "Completed on this PC": the form is locked until it goes online. If the
  server still refuses (it checks again), it goes back to a draft with the reason.
- **Finding a patient offline:** the last 50 patients that person worked on, on
  that PC. Anyone else waits for the connection.

### Sync (`src/lib/offline/sync.ts`, `/api/offline/sync`)

- **When:** each time the PC is confirmed online (the browser's event and a
  real `/api/health` answer), at app open, every 2 minutes while online with
  work waiting, soon after each save, and on Sync now.
- **Order:** oldest first, one at a time. One tab per person per PC sends.
- **Idempotency:** every request carries `record id:rev` as its key. The server
  claims the key, does the write and stores its answer in one transaction
  (`client_ops`, `src/lib/offline/idempotency.ts`): a retry gets the first
  answer and writes nothing; two copies at once, the second waits and gets the
  first's answer; a write that fails takes its key with it. Answers are kept 30
  days (the nightly drafts cron prunes them).
- **Retries:** a network error or server fault is tried again after 30 s, 1 m,
  2 m, 4 m. After 5 tries, or a refusal (the form was deleted, a field the server
  can't read), it is **failed**: kept on the PC with the reason, and reported to
  the super admin (**Settings → Offline**, "Stuck on a PC"; `sync_failures`, which
  holds the reason and ids, never the form). It leaves the list once it goes through.

### Conflicts

`form_records.version` is bumped by a database trigger on every change to a
form's content, status, patient or deletion, whatever made it. A save names the
version it was made from. If the form has moved since, nothing is written: the
server answers with the online version and logs `record.sync_conflict`. The form
says "changed online too" and **Choose what to keep** opens both side by side,
only the fields that differ: keep mine, keep the online one, or pick field by
field. The choice is saved on top of the online version and logged
(`record.sync_conflict_resolved`). A save identical to what is stored is a retry
of one that went through, not a conflict. A form completed online while a PC had
changes refuses them; they stay on the PC until the form is reopened.

## Phase 3: receipt numbers and offline sales

Every receipt number, online and offline, comes from a **block of 200 held by
one cashier on one PC** (`receipt_blocks`). The PC hands them out itself
(`src/lib/offline/receipt-numbers.ts`, one at a time across tabs with a Web
Lock); the server reserves blocks and checks each number it is given
(`src/lib/receipt-blocks.ts`).

- **Blocks** are carved off the existing `receipt_no_seq` by
  `reserve_receipt_block(200)` (a SECURITY DEFINER function, so `cashier_app`
  needs no rights on the sequence beyond what it had). Numbering stays one
  series. A PC holds at most two open blocks; below 40 numbers left it reserves
  the next quietly while online. Two tabs asking together get one block.
- **Every number is accounted for:** it becomes a receipt, or it is returned
  with why (`receipt_number_returns`: a sale the server refused, a bill settled
  with nothing to pay, no answer while taking an account payment). A used number
  can't be returned; a returned one can't become a receipt.
- **The number is the request's idempotency key.** The same number from the
  same cashier again is a retry: the server answers with that receipt and
  writes nothing (so a deposit retried after a timeout credits the account once).
- **Sales with no internet:** the sale is saved on the PC and printed there,
  with the server's own receipt template (`src/components/cashier/offline-receipt.ts`),
  numbered from the block. "Receipts on this PC" shows what is waiting. It goes
  online through the sync queue like a form. A sale whose request got no answer
  online is queued the same way, with the same number.
- **Accepted as printed, never refused for what changed meanwhile.** The
  server records the printed amounts, the print count and the time on the
  paper, marks it `issued_offline`, and lists any difference in `offline_flags`:
  a price since changed, the shift closed before it arrived (it stays in that
  shift, so that shift's report doesn't include it), the patient's scheme
  changed, the patient record deleted, the block closed. **Settings → Offline**,
  "Issued offline with differences", lists them until a super admin marks each
  Reviewed. A refusal (the number isn't that PC's) goes to "Stuck on a PC".
- **Online only:** account deposits and payments, settling discharge bills,
  posting to an account, a scheme patient's portion to the account, and starting
  or closing a shift. They are greyed out offline with the reason. Online, they
  still take their number from the block. The shift can't be closed while
  receipts are waiting on the PC.
- **Running out offline:** the sale is refused in words (take payment on paper
  or wait), and when the PC is back online the server is told: logged
  (`receipt.block_exhausted`) and emailed to the super admins.
- **Closing a block** (Settings → Offline → Receipt number blocks, with a
  reason): a lost or replaced PC. Its unused numbers are never issued online;
  a receipt that PC already printed offline is still accepted, flagged. The PC
  drops the block the next time it checks in.
- **Finding a patient offline at the desk:** the patients that cashier served
  on that PC (the same 50-patient cache as forms).
- **An old desk page** (before blocks) sends no number: the server answers
  "reload the desk", rather than numbering it itself.

## Phase 4: hospital numbers and offline registration

New hospital numbers read **GCSH/<year>/<count>**: the count starts at 10001,
never resets and comes from `hospital_no_seq`; the year is the registration
date's, Lagos time. Numbers given before this stay as they are, and an old
folder's own number can still be typed (online).

- **Blocks of 50 per registering PC** (`hospital_number_blocks`), on the same
  pattern as receipts: `reserve_hospital_block(50)` carves them off the
  sequence, the PC hands them out (`src/lib/offline/hospital-numbers.ts`, built
  on the shared `src/lib/offline/number-blocks.ts`), the server checks each
  (`src/lib/hospital-number-blocks.ts`). Below 10 left it reserves the next
  while online. Every new account takes its number from the block, online too.
- **Every number is accounted for:** it becomes an account, or it is returned
  with why (`hospital_number_returns`: the registration was refused, or the form
  was closed without registering). A number held through a "may be someone
  already registered" question is kept for the answer.
- **The number is the request's idempotency key** (`accounts.hospital_no_n`,
  unique). The same number from the same person again is a retry: the server
  answers with the patient it made. The patient's id is made on the PC, so the
  retry and the queue agree on who it is.
- **Registering with no internet:** a new account only. The form is saved on
  the PC with its number, and reception is told the number to write on the
  folder. "Registered on this PC" on the Patients page shows what is waiting; it
  goes online through the sync queue. A registration whose request got no answer
  is queued the same way, with the same number.
- **Correcting a registration still on the PC:** "Correct" reopens the form
  with what was typed; saving keeps the same number and patient. Once it has
  gone online it is corrected on the patient's page like anyone else. A
  correction made after a send that did arrive is reported, not lost.
- **Accepted as registered, never refused for what changed meanwhile.** The
  account is marked `registered_offline`, keeps the time on the PC, and lists
  any difference in `offline_flags`: a possible duplicate (offline the check
  can't run, so it is accepted and shown to the super admin, and it also appears
  under Settings → Duplicates), a folder type since withdrawn or unpriced, cover
  that needs approval (registered as Cash), the block closed. **Settings →
  Offline**, "Registered offline with differences", lists them until a super
  admin marks each Reviewed.
- **Online only:** adding someone to an existing account, typing an old
  folder's number, and editing a patient already online. They are greyed out
  offline with the reason. The folder list is the one last seen online.
- **Running out offline:** registration is refused in words (use a paper
  folder, or wait), and the super admins are told when the PC is back online.
- **Closing a block** (Settings → Offline → Hospital number blocks): as for
  receipts.
- **An old registration page** (before blocks) sends no number: the server
  answers "reload", rather than numbering it itself.

## Phase 5: offline dispensing, and what stays online

- **Dispensing with no internet** (Dispensary → Dispense): the drugs physically
  left the shelf, so the record must say so. Dispense saves the hand-over on the
  PC (`type: "dispense"`, keyed by the prescription); the prescription leaves the
  queue on this PC and "Dispensed with no internet" lists it until it goes. The
  queue offline is the one this PC last saw, with its stock counts then.
- **On arrival it is always recorded, never refused** (`src/lib/offline/dispense-sync.ts`,
  through `/api/offline/sync` with an idempotency key). The stock movements are
  written as usual, dated when the drugs were handed over (never later than
  now). What changed meanwhile is written down in `offline_dispenses.flags`:
  the prescription already dispensed by someone else (handed over twice?),
  reopened as a draft or deleted, a drug no longer under stock control (not
  counted), or the count gone below zero.
- **Every offline dispense is listed for a stock reconciliation**, differences or
  not: **Settings → Offline**, "Dispensed offline: stock to reconcile", until a
  super admin counts those drugs and marks it Stock reconciled.
- **Online only (spec F), greyed out with the reason, never failing silently:**
  - receiving stock, stock takes, write-offs, adjustments and a drug's stock
    settings (Dispensary);
  - changing prices (Price list; the list itself still opens as last seen);
  - Money, Activity log, Settings and Claims: never kept on the PC, and greyed
    in the sidebar with "needs internet";
  - signing in, which says "No internet: signing in needs it" rather than
    "Failed to fetch" (a PC already signed in stays signed in);
  - finding a patient not on this PC: the patient pickers search the last 50
    patients this person worked on, and the Patients page says the list is on
    the server;
  - patient self-booking: says it needs the internet.
