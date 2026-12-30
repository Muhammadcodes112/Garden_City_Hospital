# Notifications and Settings (Step 57)

## Settings

Every account has Settings: staff at `/settings`, patients at `/patient/settings`.

- **Profile:** name and phone. The email is the sign-in name and is shown read-only; changing it needs a verification email, which waits on a sending domain.
- **Change password:** better-auth `changePassword`, current password required.
- **Devices:** this account's live sessions (browser, system, when signed in, last active). "Last sync" is shown for this PC only, from `localStorage` (`gch-last-sync`, written by `src/lib/offline/sync.ts` whenever work gets through). **Sign out everywhere** revokes every session, this one too. Work waiting on a PC stays in its outbox and goes once someone signs in there again.
- **Notifications:** the kinds this role receives, each can be switched off; a chime on/off (on by default for staff, off for patients); nurses pick wards (none ticked = every ward).
- **Text size:** Normal / Large (110%) / Larger (120%), applied with CSS `zoom` on `<html>` because most text is sized in px.

The super admin sees the same as a "My account" tab beside its own tabs (users, access code, metrics, offline and the rest). Other roles see only their own sections.

There is no offline PIN: staff stay signed in on their PC (Step 54 decision).

## Notifications

Table `notifications` (one row per person told). Created by `notify()` in `src/lib/notifications/in-app.ts`:

- runs inside the caller's transaction as a savepoint and never throws: a notification can't break the thing it reports;
- adds the super admins to every kind except `message`;
- drops people whose role may not receive the kind (`src/lib/notification-kinds.ts`), who switched it off, nurses outside the ward, the deleted and banned, and whoever did the thing (`except`);
- `dedupeKey` makes it once per person (unique index), used by the timed and daily checks.

| Role | Told when |
| --- | --- |
| Doctor | a message; results are in for their lab request (Step 59); a patient they admitted is discharged; their prescription is dispensed |
| Nurse | a message; medication due (per patient and round); no vitals for 6 hours; new admission to their ward |
| Laboratory | a message; a doctor completes a new lab request (Step 59) |
| Pharmacy | a message; a prescription is completed; a drug falls to its reorder level; a batch expires within 30 days (daily) |
| Cashier | a message; a new patient's folder is unpaid; an admission bill is approved |
| Reception | a message; an appointment booked, moved or cancelled; a patient arrives |
| Super admin | every staff kind but others' messages, plus stuck offline work, app errors (once a day per distinct error), roles to review (daily) |
| Patient | their own appointment confirmed, changed or cancelled. Nothing clinical, ever. |

Lab results arrived in Step 59 (docs/LAB.md): the requesting doctor is told when the lab enters them, and again on a correction.

**Delivery.** Staff: the existing 4-second message poll (`/api/messages/poll`) also returns new notifications and runs the timed checks (medication due, observations overdue), at most once a minute across the whole hospital (`notification_checks`). Patients: `/api/notifications?since=` every 15 seconds. Offline, the poll's cursor doesn't move, so whatever arrived meanwhile shows on reconnect.

**Pop-ups.** Top-right, 10 seconds then slides away; the timer pauses while the pointer is on it; a click opens the thing and marks it read; at most 3, the rest collapse to "+N more". No slide with `prefers-reduced-motion`.

**Sound.** One short quiet chime per batch (three at once = one chime). Never when the tab was hidden for more than a minute.

**Bell.** Unread count; newest first; click marks read and goes there; "Mark all as read". Read ones are deleted after 30 days by the nightly `expire-drafts` cron.
