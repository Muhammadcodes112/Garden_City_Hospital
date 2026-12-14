# Restoring the hospital database

**If you are reading this because the database is gone: stop, breathe.**
The data is safe in encrypted backups taken every night. Follow the steps
below in order. You do not need to understand the code. Expect about
**1 to 2 hours** the first time (most of it installing tools and creating
accounts); the restore itself is a few minutes at today's size (~200 MB).
Write down the time each step took in the log at the bottom.

What you will lose: anything entered after the last backup (taken at
**02:00 Nigeria time** every night). Paper records from that morning must be
re-entered afterwards (step 8).

---

## What you need before you start

1. **The private key.** Backups are locked with a key pair. The public half
   is in GitHub (it can only lock). The **private half unlocks them and is
   kept offline only** — never in GitHub, Vercel or this repository:
   - Copy 1: held by hospital management — **TO FILL IN: where (e.g. sealed envelope in the MD's safe), and who**
   - Copy 2: held by the developer — **TO FILL IN: name and phone**

   It is a text file (or printout) with a line starting `AGE-SECRET-KEY-1…`.
   If printed, type it into a file called `key.txt`, exactly, on one line.
2. **The Cloudflare account** that holds the backups (R2 storage) —
   **TO FILL IN: login email and who has the password.**
3. **A Neon account** (neon.tech) — the old one, or a new free one.
4. A computer with internet, where you can install software.

---

## Step 1 — Download the newest backup

1. Log in to **dash.cloudflare.com** → **R2 Object Storage** → the backup bucket.
2. Open `backups/` → `daily/`. Files are named by date, e.g. `2026-12-14.dump.age`.
3. Download the **newest** one. (Older copies: `weekly/` keeps 4 Sundays,
   `monthly/` keeps 12 first-of-the-months. Ignore `suspect/`: those were
   rejected as too small.)

## Step 2 — Get the code

Install **Node.js 20+** (nodejs.org, "LTS"). Then in a terminal:

```bash
git clone https://github.com/Muhammadcodes112/Garden_City_Hospital.git
cd Garden_City_Hospital
npm install
```

## Step 3 — Install the restore tools (pick ONE)

- **Easiest: Docker Desktop** (docker.com). Install it and start it. The
  restore script then fetches everything else itself.
- Or install **age** (github.com/FiloSottile/age) and the **PostgreSQL 18
  client tools** (`pg_restore`), so both run from the terminal.

## Step 4 — Create a new, empty database on Neon (about 5 minutes)

1. Log in at **console.neon.tech** → **New project**.
2. Postgres version **18**. Region **AWS US East (N. Virginia)** (the old
   database's region; the app's server is near it).
3. After it is created: **Connect** → turn **Connection pooling OFF** →
   copy the connection string (`postgresql://…neon.tech/neondb?sslmode=require`).
   This is the **target**. Keep it private: it is the key to the database.

The script refuses to restore into a database that already has tables, so
you cannot overwrite live data by mistake.

## Step 5 — Restore

```bash
npx tsx scripts/restore-test.ts --dump path/to/2026-12-14.dump.age --key path/to/key.txt --target "postgresql://…"
```

It decrypts the backup (the unlocked copy is never saved to disk), loads it
into the new database, and prints a report. A few hundred lines of
`pg_restore` progress scrolling past is normal.

## Step 6 — Check the report

It ends with **RESTORE OK** or **RESTORE FINISHED WITH ERRORS**, then shows:

- **Rows per table** — `patients`, `receipts`, `accounts`, `account_entries`
  should be in the hundreds or thousands, not 0.
- **Most recent receipt** and **most recent patient** — should be from the
  evening before the backup date.
- **Account ledger total** — what all accounts owe together.
- **Newest activity** — the last thing anyone did before the backup.

If these look right, the data is back. Delete `key.txt` from the computer
(the key stays with its offline holders).

## Step 7 — Point the hospital system at the new database

1. In the new database, recreate the two restricted logins (the restore
   does not copy logins or permissions). With `DATABASE_URL` set to the
   **target** string in a `.env` file in the code folder:
   ```bash
   npx tsx scripts/setup-cashier-role.ts      # prints CASHIER_DATABASE_URL
   npx tsx scripts/setup-retention-role.ts    # prints ACTIVITY_RETENTION_DATABASE_URL
   ```
2. **vercel.com** → the project → **Settings → Environment Variables**:
   set `DATABASE_URL` (the target, pooling may be ON here), `CASHIER_DATABASE_URL`
   and `ACTIVITY_RETENTION_DATABASE_URL` to the new values. Then
   **Deployments → Redeploy**.
3. **GitHub** → the repository → **Settings → Secrets → Actions**: update
   `DATABASE_URL` so tonight's backup copies the new database.

## Step 8 — Before anyone issues a receipt

The database now remembers receipt numbers only up to the backup. **Receipts
printed after the backup must not be re-used.** Find the highest receipt
number in the paper/printed receipts since the backup and, in the Neon
console's **SQL Editor**, run (replace the number):

```sql
SELECT setval('receipt_no_seq', 1234567);        -- the highest number already printed
SELECT setval('discharge_bill_no_seq', 123);     -- likewise for discharge bills, if any were prepared
```

Then re-enter that morning's registrations, charges and payments from paper.

## If something goes wrong

- **"REFUSED: the target database already has … tables"** — you pointed it at
  a database with data. Make a new empty one (step 4).
- **"Could not connect"** — re-copy the connection string; it must include
  `?sslmode=require`.
- **"doesn't contain an age private key"** / **"no identity matched"** — wrong
  or mistyped key file, or a backup made with a different key.
- **"Needs either age and pg_restore … or Docker running"** — start Docker Desktop (step 3).
- **Errors during restore** — copy the red `pg_restore` lines and send them
  to the developer. Errors about roles, owners or "extension" are usually
  harmless; missing tables are not.

---

## Setting up the backups (once, by the developer)

The workflow is `.github/workflows/backup.yml`: daily at 02:00 WAT it dumps
the database, encrypts it with the public key, uploads it to R2, keeps 7
daily / 4 weekly / 12 monthly, and fails (and emails the super admins) on any
error or if the dump is over 40% smaller than the previous one.

1. Make the key pair on an offline computer: `age-keygen -o key.txt`. It
   prints the **public key** (`age1…`). Store `key.txt` offline with its two
   holders; never upload it anywhere.
2. Cloudflare: create an R2 bucket and an R2 API token with **Object Read &
   Write** for that bucket only.
3. GitHub repository secrets: `DATABASE_URL`, `BACKUP_PUBLIC_KEY` (the
   `age1…` line), `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_BUCKET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and optionally
   `BACKUP_ALERT_EMAILS` (comma-separated, used if the database itself can't
   be asked for the super admins).
4. Actions → **Encrypted database backup** → **Run workflow**. It must go
   green. Then do a real drill: steps 1–6 into a scratch Neon project, and
   record it below.

Note: GitHub switches off scheduled workflows after 60 days without any
commit in a public repository (it emails the owner first). If the hospital
code goes quiet, re-enable it from the Actions tab.

## Drill log

| Date | Backup file | Size | Restore time | Result | By |
|---|---|---|---|---|---|
| — | — | — | — | not yet drilled | — |

The previous, unencrypted backup pipeline (Vercel Blob,
`.github/workflows/backup-db.yml`) and its tested procedure are described in
this file's git history (commit `aa13d37`).
