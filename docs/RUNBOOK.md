# Runbook: is the system up, and who hears when it breaks

**If you are reading this because the hospital app is down or misbehaving:**
start at "Something is wrong" below. You don't need to understand the code.

There are three alarms, each catching a different kind of failure:

| What | Catches | Who hears |
|---|---|---|
| **Uptime monitor** (UptimeRobot) | The whole site is down, or the database is down | Email after 2 failed checks (10 minutes) |
| **Sentry** | Errors inside the app: a page that crashes, a button that fails | Sentry's own alert emails, to whoever is a member of the Sentry project |
| **The app's own alert emails** | A crash on the server, a payment or receipt that failed to save, a database transaction that failed | Every super admin, at most one email per kind every 15 minutes |

Sentry also watches the daily **appointment reminders** job (17:00 UTC, 18:00
Lagos): it emails Sentry members if the job fails or doesn't run within 10
minutes of its time. The free plan includes one cron monitor; the other four
scheduled jobs in `vercel.json` aren't monitored (each extra is $0.78/month).
Failures inside them still reach Sentry as errors.

Super admins also see the last 50 errors in the app: **Settings → Errors**.
That page needs no Sentry account.

---

## Accounts: where the logins are

> Fill these in when the accounts are created. **Never write a password in
> this file**: it is in GitHub. Write where the password is kept instead
> (a password manager entry, a sealed envelope in the MD's office, etc.).

| Service | URL | Account email | Password is kept in | Owner |
|---|---|---|---|---|
| UptimeRobot | https://uptimerobot.com | _to fill in_ | _to fill in_ | _to fill in_ |
| Sentry | https://sentry.io | _to fill in_ | _to fill in_ | _to fill in_ |
| Resend (sends the alert emails) | https://resend.com | _to fill in_ | _to fill in_ | _to fill in_ |
| Vercel (hosting, environment variables) | https://vercel.com | _to fill in_ | _to fill in_ | _to fill in_ |
| Neon (database) | https://console.neon.tech | _to fill in_ | _to fill in_ | _to fill in_ |

Give at least one other trusted person access to each, so the system does
not depend on one person being reachable.

---

## Uptime monitor (UptimeRobot, free plan)

The monitor opens `https://<the app's address>/api/health` every 5 minutes.
That address runs a real database query and answers:

- `200` and `{"ok":true,"db":true,"time":"…"}`: healthy.
- `503` and `{"ok":false,"db":false,…}`: the app is running but the database
  did not answer within 8 seconds. Patients can't be looked up or billed.
- No answer, or any other code: the app itself is down.

### Setting it up (once)

1. Sign up at https://uptimerobot.com with a shared hospital email address,
   not a personal one. Record it in the table above.
2. **Add New Monitor**:
   - Monitor type: **HTTP(s)**
   - Friendly name: `Garden City Hospital`
   - URL: `https://<the app's address>/api/health`
   - Monitoring interval: **5 minutes**
3. Under alerting, choose the email contact(s) and set it to notify
   **after 2 consecutive failures** (UptimeRobot calls this the alert delay
   or "notify after X failures"; on the free plan, 2 checks = 10 minutes).
   Add every super admin's email as an alert contact.
4. Optional: in the monitor's advanced settings, require the response to
   contain the keyword `"ok":true`. Then a 200 page that somehow says
   `false` also counts as down.
5. Save, then click **Test notification** and make sure the email arrives.

---

## Sentry (error tracking)

The code is already wired: the SDK, the scrubbing, the role and environment
tags. It sends nothing until a project key (DSN) is set.

### Setting it up (once)

1. Sign up at https://sentry.io (the free Developer plan is enough to start)
   and create a project of platform **Next.js**. Record the login above.
2. Copy the project's **DSN** (Settings → Projects → the project → Client Keys).
3. In Vercel → the project → Settings → Environment Variables, add for
   **Production** and **Preview**:
   - `SENTRY_DSN` = the DSN
   - `NEXT_PUBLIC_SENTRY_DSN` = the same DSN
   - Optional, for readable stack traces: `SENTRY_ORG`, `SENTRY_PROJECT`,
     `SENTRY_AUTH_TOKEN` (an org auth token with `project:releases`).
4. Redeploy. Every event is tagged `environment` (production / preview) and
   `role` (super_admin, doctor, cashier, …). Never a name or email.
5. In Sentry → Alerts, create an issue alert "a new issue is created" →
   email the team. Add the super admins to the Sentry team if they should
   get Sentry's emails too. (The app's own alert emails go to every super
   admin regardless.)

### What Sentry never receives

`src/lib/sentry-scrub.ts` removes, before anything leaves the server or browser:
patient names, hospital numbers, dates (of birth), phone numbers, emails,
diagnoses and clinical notes, drug names and doses, lab values, receipt lines,
payer names and naira amounts; request bodies, cookies, query strings and all
headers but the browser type; stack-frame variables; the user object. Error
messages keep their *shape* only: "No account for [x] [x] ([redacted])".
`scripts/test-step48.ts` proves it with a realistic fake patient.

One known gap: a lowercase clinical word inside an error message (for example
"malaria" in a message the code wrote itself) is not recognised as a name. Error
messages in this codebase don't include clinical text; keep it that way.

---

## The app's own alert emails

Sent through Resend (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`) to every super
admin who isn't banned or deleted; if the database is down, to
`SUPER_ADMIN_EMAIL`. For:

- **Unhandled server error**: a page, API route or form action crashed.
- **A payment or receipt failed to save**: issuing or voiding a receipt,
  a payment onto an account, or a sale posted to an account threw an error.
  The cashier saw an error, and nothing was saved; check the till.
- **A database transaction failed**: Postgres refused or lost the
  connection mid-save (not a validation message the user was shown).

Never for 404s, refused access, or a patient's phone losing signal. At most one
email per kind per 15 minutes; Settings → Errors lists every one.

The error log needs the `app_errors` table. Create it once per database:

```
npx tsx scripts/migrate-step48.ts            # dry run
npx tsx scripts/migrate-step48.ts --apply
```

---

## Testing that the alarms work

Do this after setting up, and after any change to Sentry or email settings.
Sign in as a super admin, then open:

1. `https://<the app's address>/api/admin/test-error`
   → an error page. Within a minute: a new issue in Sentry (its message reads
   "Deliberate test error for [x] [x] ([redacted]), [redacted]": search the
   issue for "Testpatient" and "2099" and find nothing), a row in
   Settings → Errors, and an email to the super admins.
2. `…/api/admin/test-error?kind=payment` → the same, as a failed payment.
   (A second test within 15 minutes of the same kind sends no email: that's
   the rate limit, not a failure.)
3. For the uptime monitor: UptimeRobot's **Test notification** button.

---

## Something is wrong

1. Open `https://<the app's address>/api/health`.
   - **No answer / Vercel error page**: the app is down. Check
     https://www.vercel-status.com and the Vercel dashboard → Deployments.
     If the last deployment broke it, use **Instant Rollback** to the one before.
   - **`"db":false`**: the database isn't answering. Check
     https://neonstatus.com and the Neon console. If the database is gone,
     follow **docs/RESTORE.md**.
   - **`"ok":true`**: the system is up; the problem is narrower.
2. Settings → Errors: what failed, where, and for which role.
3. Sentry: the full stack trace for that error.
