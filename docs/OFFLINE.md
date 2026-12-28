# Working without internet (Step 54)

The hospital keeps working through an internet outage of hours, up to about a day.
Forms and the cashier desk work on a PC with no connection, and what was done
offline goes online when the connection returns.

Built in five phases. This file says what each one does and what it does not.

| Phase | What | State |
|---|---|---|
| 1 | The app opens offline; Online/Offline pill; outage log | built |
| 2 | Local store, forms offline, sync, idempotency, conflicts | to do |
| 3 | Receipt number blocks | to do |
| 4 | Hospital number blocks, offline registration | to do |
| 5 | Offline dispensing, stuck-sync list for the super admin | to do |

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
