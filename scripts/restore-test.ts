/**
 * Step 32: restore an encrypted backup and prove it is whole.
 *
 *   npx tsx scripts/restore-test.ts --dump <file.dump.age> --key <age-private-key-file> --target <postgres-url>
 *
 * Decrypts the backup with the private key (supplied here, at run time; it is
 * never stored by this script or anywhere in the repo), restores it into the
 * target database, then prints what is in it: row counts per table, the most
 * recent receipt and patient, and the sum of the account ledger. The full,
 * step-by-step procedure is docs/RESTORE.md.
 *
 * The decrypted dump never touches the disk: age's output is piped straight
 * into pg_restore. Uses age and pg_restore (Postgres 18+) if they are
 * installed; otherwise runs both inside Docker (postgres:18-alpine).
 *
 * Refuses to restore into a database that already has tables, so it can never
 * be pointed at the live database by mistake.
 */
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import postgres from "postgres";

const PG_MAJOR = 18;
const IMAGE = `postgres:${PG_MAJOR}-alpine`;

function usage(message?: string): never {
  if (message) console.error(`\n${message}\n`);
  console.error("Usage: npx tsx scripts/restore-test.ts --dump <file.dump.age> --key <private-key-file> --target <postgres-url>");
  console.error("       (--target may instead be given as RESTORE_TARGET_URL in the environment)\n");
  process.exit(2);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The major version a tool reports ("pg_restore (PostgreSQL) 18.1" -> 18), or null if it isn't installed. */
function localMajor(cmd: string): number | null {
  const r = spawnSync(cmd, ["--version"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const m = /(\d+)(?:\.\d+)?/.exec(r.stdout);
  return m ? Number(m[1]) : 0;
}

function have(cmd: string, args: string[]): boolean {
  return spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
}

function seconds(since: number): string {
  return `${((Date.now() - since) / 1000).toFixed(1)}s`;
}

async function main() {
  const dump = arg("dump");
  const key = arg("key");
  const target = arg("target") ?? process.env.RESTORE_TARGET_URL;
  if (!dump || !key || !target) usage("Give the backup file, the private key file and the target database.");
  if (!fs.existsSync(dump)) usage(`No such backup file: ${dump}`);
  if (!fs.existsSync(key)) usage(`No such key file: ${key}`);
  if (!fs.readFileSync(key, "utf8").includes("AGE-SECRET-KEY-")) usage(`${key} doesn't contain an age private key (a line starting AGE-SECRET-KEY-).`);
  console.log(`Backup: ${path.basename(dump)} (${fs.statSync(dump).size.toLocaleString()} bytes, encrypted)`);

  // 1. The target must be empty: this script never restores over existing data.
  const sql = postgres(target, { prepare: false, max: 1, connect_timeout: 30, onnotice: () => {} });
  try {
    const [{ n }] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    if (n > 0) {
      console.error(`\nREFUSED: the target database already has ${n} table(s). Restore into a NEW, EMPTY database (docs/RESTORE.md, step 4).\n`);
      process.exit(1);
    }
    const [{ v }] = await sql<{ v: string }[]>`SHOW server_version`;
    console.log(`Target: an empty Postgres ${v} database.`);
  } catch (err) {
    console.error(`\nCould not connect to the target database: ${err instanceof Error ? err.message : err}\nCheck the connection string (docs/RESTORE.md, step 4).\n`);
    process.exit(1);
  }

  // 2. Decrypt and restore, piped: the plain dump is never written anywhere.
  const restoreArgs = ["--no-owner", "--no-privileges", "--verbose"];
  const started = Date.now();
  let status: number | null;
  const pgMajor = localMajor("pg_restore");
  if (have("age", ["--version"]) && pgMajor !== null && pgMajor >= PG_MAJOR) {
    console.log(`Restoring with the installed age and pg_restore ${pgMajor}...\n`);
    const r = spawnSync(
      process.platform === "win32" ? "cmd" : "sh",
      process.platform === "win32"
        ? ["/c", `age --decrypt -i "${key}" "${dump}" | pg_restore ${restoreArgs.join(" ")} -d "%RESTORE_TARGET%"`]
        : ["-c", `age --decrypt -i "$KEY" "$DUMP" | pg_restore ${restoreArgs.join(" ")} -d "$RESTORE_TARGET"`],
      { stdio: "inherit", env: { ...process.env, KEY: key, DUMP: dump, RESTORE_TARGET: target } },
    );
    status = r.status;
  } else if (have("docker", ["info"])) {
    console.log(`age or pg_restore ${PG_MAJOR}+ isn't installed: using Docker (${IMAGE}). The first run downloads it.\n`);
    // Inside the container "localhost" is the container itself; a database on this computer is host.docker.internal.
    const inDocker = target.replace(/@(localhost|127\.0\.0\.1)([:/])/, "@host.docker.internal$2");
    const r = spawnSync(
      "docker",
      [
        "run", "--rm",
        "-e", "RESTORE_TARGET",
        "-v", `${path.resolve(dump)}:/backup/dump.age:ro`,
        "-v", `${path.resolve(key)}:/backup/key.txt:ro`,
        IMAGE,
        "sh", "-c",
        `apk add --quiet --no-cache age && age --decrypt -i /backup/key.txt /backup/dump.age | pg_restore ${restoreArgs.join(" ")} -d "$RESTORE_TARGET"`,
      ],
      { stdio: "inherit", env: { ...process.env, RESTORE_TARGET: inDocker } },
    );
    status = r.status;
  } else {
    await sql.end();
    usage(`Needs either age and pg_restore (Postgres ${PG_MAJOR} or newer) installed, or Docker running. See docs/RESTORE.md, step 3.`);
  }
  console.log(`\nRestore finished in ${seconds(started)} (exit code ${status}).`);

  // 3. What is in it now.
  const count = async (table: string) => {
    try {
      const [{ n }] = await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table.replace(/"/g, '""')}"`);
      return n;
    } catch {
      return "error";
    }
  };
  const tables = await sql<{ t: string }[]>`
    SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`;
  const counts: Record<string, number | string> = {};
  for (const { t } of tables) counts[t] = await count(t);
  console.log(`\nRows per table (${tables.length} tables):`);
  console.table(Object.entries(counts).map(([table, rows]) => ({ table, rows })));

  const one = async <T,>(label: string, q: () => Promise<T[]>): Promise<T | string> => {
    try {
      return (await q())[0] ?? "none";
    } catch (err) {
      return `could not read (${label}): ${err instanceof Error ? err.message : err}`;
    }
  };
  const receipt = await one("receipts", () =>
    sql<{ receipt_no: string; issued_at: Date; status: string }[]>`SELECT receipt_no::text, issued_at, status FROM receipts ORDER BY receipt_no DESC LIMIT 1`,
  );
  const patient = await one("patients", () =>
    sql<{ hospital_number: string; name: string; created_at: Date }[]>`
      SELECT hospital_number, trim(first_names || ' ' || surname) AS name, created_at FROM patients ORDER BY created_at DESC LIMIT 1`,
  );
  const ledger = await one("account_entries", () =>
    sql<{ kobo: string }[]>`SELECT coalesce(sum(amount_kobo), 0)::text AS kobo FROM account_entries WHERE voided_at IS NULL`,
  );
  const activity = await one("activity_events", () => sql<{ at: Date }[]>`SELECT max(occurred_at) AS at FROM activity_events`);
  await sql.end();

  const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });
  const naira = (kobo: string) => {
    const k = BigInt(kobo);
    const hundred = BigInt(100);
    return `₦${(k / hundred).toLocaleString("en-NG")}.${(k % hundred).toString().replace("-", "").padStart(2, "0")}`;
  };
  console.log("\nChecks:");
  console.table([
    {
      check: "Most recent receipt",
      value: typeof receipt === "string" ? receipt : `Nº ${receipt.receipt_no.padStart(7, "0")}, ${when(receipt.issued_at)} (${receipt.status})`,
    },
    {
      check: "Most recent patient",
      value: typeof patient === "string" ? patient : `${patient.hospital_number} ${patient.name}, registered ${when(patient.created_at)}`,
    },
    { check: "Account ledger total (not voided)", value: typeof ledger === "string" ? ledger : `${naira(ledger.kobo)} (${ledger.kobo} kobo)` },
    { check: "Newest activity", value: typeof activity === "string" ? activity : activity.at ? when(activity.at) : "none" },
  ]);

  if (status !== 0) {
    console.log("\nRESTORE FINISHED WITH ERRORS. Read the pg_restore messages above, then docs/RESTORE.md, 'If something goes wrong'.");
    process.exit(1);
  }
  console.log("\nRESTORE OK. Compare the figures above with what you expect (docs/RESTORE.md, step 6).");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
