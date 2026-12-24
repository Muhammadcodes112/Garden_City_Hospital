import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { accounts, patients, services } from "@/db/schema";
import type { Client } from "@/lib/accounts";

/**
 * Step 37: accounts reception opened whose folder fee the cashier hasn't
 * taken yet, oldest first. Draft accounts (a form's placeholder patient,
 * DRAFT-...) are not registrations and never wait here. Identity only: the
 * patient to bill, the folder and its price.
 */
export type AwaitingFolder = {
  accountId: string;
  hospitalNo: string;
  displayName: string;
  openedAt: string;
  folder: { id: string; name: string; priceKobo: number } | null;
  /** The holder if they are a patient, else the first member registered. */
  patientId: string | null;
  patientName: string;
};

export async function awaitingFolderPayment(client: Client, limit = 50): Promise<AwaitingFolder[]> {
  const rows = await client
    .select({
      accountId: accounts.id,
      hospitalNo: accounts.hospitalNo,
      displayName: accounts.displayName,
      openedAt: accounts.openedAt,
      holderPatientId: accounts.holderPatientId,
      folderId: services.id,
      folderName: services.name,
      folderPrice: services.priceKobo,
    })
    .from(accounts)
    .leftJoin(services, eq(accounts.folderServiceId, services.id))
    .where(and(eq(accounts.registrationPaid, false), eq(accounts.status, "open"), sql`${accounts.hospitalNo} NOT LIKE 'DRAFT-%'`))
    .orderBy(asc(accounts.openedAt))
    .limit(limit);
  if (!rows.length) return [];
  const members = await client
    .select({ id: patients.id, accountId: patients.accountId, name: sql<string>`trim(${patients.firstNames} || ' ' || ${patients.surname})` })
    .from(patients)
    .where(inArray(patients.accountId, rows.map((r) => r.accountId)))
    // The cashier connection reads only identity columns of patients (scripts/setup-cashier-role.ts).
    .orderBy(asc(patients.surname), asc(patients.firstNames));
  return rows.map((r) => {
    const mine = members.filter((m) => m.accountId === r.accountId);
    const who = mine.find((m) => m.id === r.holderPatientId) ?? mine[0] ?? null;
    return {
      accountId: r.accountId,
      hospitalNo: r.hospitalNo,
      displayName: r.displayName,
      openedAt: r.openedAt.toISOString(),
      folder: r.folderId ? { id: r.folderId, name: r.folderName ?? "Folder", priceKobo: r.folderPrice ?? 0 } : null,
      patientId: who?.id ?? null,
      patientName: who?.name ?? r.displayName,
    };
  });
}

export async function awaitingFolderCount(client: Client): Promise<number> {
  const [row] = await client
    .select({ n: sql<number>`count(*)::int` })
    .from(accounts)
    .where(and(eq(accounts.registrationPaid, false), eq(accounts.status, "open"), sql`${accounts.hospitalNo} NOT LIKE 'DRAFT-%'`));
  return row?.n ?? 0;
}
