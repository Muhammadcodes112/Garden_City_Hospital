"use server";

import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { formRecords, patients, user } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { DOCUMENT_VIEWERS, PERMISSIONS, cannotOpenWarning } from "@/lib/permissions";
import {
  sendPatientFilesToColleaguesSchema,
  sendRecordToColleaguesSchema,
  sendRecordsToColleaguesSchema,
  type SendPatientFilesToColleaguesInput,
  type SendRecordToColleaguesInput,
  type SendRecordsToColleaguesInput,
} from "@/lib/validators/send-to-colleague";
import { findDmConversationId, getOrCreateDmConversation, insertMessageWithAttachment, isUnderSendRateLimit } from "@/lib/messages";
import { createShareLink } from "@/lib/actions/share";
import type { ActorRole } from "@/lib/activity";

export type ActiveAdmin = { id: string; name: string; email: string; isSuperAdmin: boolean; role: string };

/**
 * Step 55: who can be sent a clinical document at all: anyone whose role
 * opens at least one form type. Which document a given colleague may open
 * is checked per record (canViewForm), here and in the picker.
 */
const DOCUMENT_RECIPIENT_ROLES = [...new Set([...DOCUMENT_VIEWERS.lab, ...DOCUMENT_VIEWERS.prescription, ...DOCUMENT_VIEWERS.medical_report])];

/** Refuses the whole send, naming who can't open what, rather than delivering something that won't open. */
function refuseUnopenable(recipients: { role: string | null }[], records: { type: "lab" | "prescription" | "medical_report"; status: "draft" | "completed" }[]) {
  const problems = new Set<string>();
  for (const r of recipients) for (const rec of records) {
    const warning = cannotOpenWarning(r.role, { kind: rec.type, status: rec.status });
    if (warning) problems.add(warning);
  }
  if (problems.size) throw new Error(`${[...problems].join(" ")} Untick them, or send it to someone who can.`);
}

/**
 * Every active (non-banned, non-deleted) colleague except the caller — the picker's roster.
 * "patient_files": roles that read the clinical record. "documents" (Step 55): also the
 * pharmacy, for prescriptions; the picker greys out anyone who can't open the one being sent.
 */
export async function listActiveAdmins(purpose: "patient_files" | "documents" = "patient_files"): Promise<ActiveAdmin[]> {
  const session = await requireCan("clinical.read");
  const roles = purpose === "documents" ? DOCUMENT_RECIPIENT_ROLES : [...PERMISSIONS["clinical.read"]];
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email, role: user.role })
    .from(user)
    .where(
      and(
        ne(user.id, session.user.id),
        eq(user.banned, false),
        isNull(user.deletedAt),
        inArray(user.role, roles),
      ),
    );
  return rows.map((r) => ({ id: r.id, name: r.name, email: r.email, isSuperAdmin: r.role === "super_admin", role: r.role ?? "" }));
}

export async function sendRecordToColleagues(input: SendRecordToColleaguesInput): Promise<{ count: number }> {
  const session = await requireCan("clinical.read");
  const meId = session.user.id;
  const parsed = sendRecordToColleaguesSchema.parse(input);

  const [record] = await db.select({ id: formRecords.id, type: formRecords.type, status: formRecords.status }).from(formRecords).where(eq(formRecords.id, parsed.formRecordId));
  if (!record) throw new Error("Record not found");

  const recipientRows = await db
    .select({ id: user.id, role: user.role, banned: user.banned, deletedAt: user.deletedAt })
    .from(user)
    .where(and(inArray(user.id, parsed.recipientUserIds), inArray(user.role, DOCUMENT_RECIPIENT_ROLES)));
  const recipients = recipientRows.filter((r) => r.id !== meId && !r.banned && !r.deletedAt);
  if (recipients.length === 0) throw new Error("No valid recipients selected");
  // Step 55 C: sharing grants nothing, so a document goes only to people who can open it.
  refuseUnopenable(recipients, [record]);
  const recipientIds = recipients.map((r) => r.id);

  if (!(await isUnderSendRateLimit(meId, recipientIds.length))) {
    throw new Error("Too many messages at once — try sending to fewer colleagues, or again in a minute.");
  }

  let shareLinkId: string | undefined;
  if (parsed.createExternalLink) {
    const link = await createShareLink({ formRecordId: parsed.formRecordId, expiryDays: 7 });
    shareLinkId = link.id;
  }

  const body = parsed.note && parsed.note.length > 0 ? parsed.note : null;

  for (const recipientId of recipientIds) {
    const conversationId = (await findDmConversationId(meId, recipientId)) ?? (await getOrCreateDmConversation(meId, recipientId));

    await insertMessageWithAttachment({
      conversationId,
      senderId: meId,
      body,
      attachment: shareLinkId ? { kind: "share_link", shareLinkId } : { kind: "form_record", formRecordId: parsed.formRecordId },
      activityLog: {
        category: "sharing",
        action: "record.shared_colleague",
        summary: `${session.user.name} sent a record to a colleague`,
        actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
        actorLabel: session.user.name,
        metadata: { recipientId, formRecordId: parsed.formRecordId },
      },
    });
  }

  return { count: recipientIds.length };
}

/** Bulk variant for the Records page: sends several records to several colleagues in one go. */
export async function sendRecordsToColleagues(
  input: SendRecordsToColleaguesInput,
): Promise<{ count: number }> {
  const session = await requireCan("clinical.read");
  const meId = session.user.id;
  const parsed = sendRecordsToColleaguesSchema.parse(input);

  const records = await db
    .select({ id: formRecords.id, type: formRecords.type, status: formRecords.status })
    .from(formRecords)
    .where(inArray(formRecords.id, parsed.formRecordIds));
  if (records.length === 0) throw new Error("Records not found");

  const recipientRows = await db
    .select({ id: user.id, role: user.role, banned: user.banned, deletedAt: user.deletedAt })
    .from(user)
    .where(and(inArray(user.id, parsed.recipientUserIds), inArray(user.role, DOCUMENT_RECIPIENT_ROLES)));
  const recipients = recipientRows.filter((r) => r.id !== meId && !r.banned && !r.deletedAt);
  if (recipients.length === 0) throw new Error("No valid recipients selected");
  refuseUnopenable(recipients, records);
  const recipientIds = recipients.map((r) => r.id);

  const totalMessages = recipientIds.length * records.length;
  if (!(await isUnderSendRateLimit(meId, totalMessages))) {
    throw new Error("Too many messages at once — try sending fewer records or colleagues, or again in a minute.");
  }

  const note = parsed.note && parsed.note.length > 0 ? parsed.note : null;

  for (const recipientId of recipientIds) {
    const conversationId =
      (await findDmConversationId(meId, recipientId)) ?? (await getOrCreateDmConversation(meId, recipientId));

    for (const [index, record] of records.entries()) {
      await insertMessageWithAttachment({
        conversationId,
        senderId: meId,
        body: index === 0 ? note : null,
        attachment: { kind: "form_record", formRecordId: record.id },
        activityLog: {
          category: "sharing",
          action: "record.shared_colleague",
          summary: `${session.user.name} sent ${records.length} record${records.length === 1 ? "" : "s"} to a colleague`,
          actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
          actorLabel: session.user.name,
          metadata: { recipientId, formRecordId: record.id },
        },
      });
    }
  }

  return { count: recipientIds.length * records.length };
}

/** Bulk variant for the Patients page: sends several patient files to several colleagues in one go. */
export async function sendPatientFilesToColleagues(
  input: SendPatientFilesToColleaguesInput,
): Promise<{ count: number }> {
  const session = await requireCan("clinical.read");
  const meId = session.user.id;
  const parsed = sendPatientFilesToColleaguesSchema.parse(input);

  const patientRows = await db
    .select({ id: patients.id })
    .from(patients)
    .where(inArray(patients.id, parsed.patientIds));
  if (patientRows.length === 0) throw new Error("Patient files not found");

  const recipientRows = await db
    .select({ id: user.id, banned: user.banned, deletedAt: user.deletedAt })
    .from(user)
    .where(and(inArray(user.id, parsed.recipientUserIds), inArray(user.role, [...PERMISSIONS["clinical.read"]])));
  const recipientIds = recipientRows.filter((r) => r.id !== meId && !r.banned && !r.deletedAt).map((r) => r.id);
  if (recipientIds.length === 0) throw new Error("No valid recipients selected");

  const totalMessages = recipientIds.length * patientRows.length;
  if (!(await isUnderSendRateLimit(meId, totalMessages))) {
    throw new Error("Too many messages at once — try sending fewer patient files or colleagues, or again in a minute.");
  }

  const note = parsed.note && parsed.note.length > 0 ? parsed.note : null;

  for (const recipientId of recipientIds) {
    const conversationId =
      (await findDmConversationId(meId, recipientId)) ?? (await getOrCreateDmConversation(meId, recipientId));

    for (const [index, patient] of patientRows.entries()) {
      await insertMessageWithAttachment({
        conversationId,
        senderId: meId,
        body: index === 0 ? note : null,
        attachment: { kind: "patient_file", patientId: patient.id },
        activityLog: {
          category: "sharing",
          action: "patient_file.shared_colleague",
          summary: `${session.user.name} sent ${patientRows.length} patient file${patientRows.length === 1 ? "" : "s"} to a colleague`,
          actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
          actorLabel: session.user.name,
          metadata: { recipientId, patientId: patient.id },
        },
      });
    }
  }

  return { count: recipientIds.length * patientRows.length };
}
