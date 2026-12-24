"use server";

import { asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { inventoryItems } from "@/db/schema";
import { requireCan } from "@/lib/authz";
import { logEvent, type ActorRole } from "@/lib/activity";
import { DRUG_FORMS, DRUG_FORM_LABELS, type DrugForm } from "@/lib/formulary";

/**
 * Formulary upkeep on the Price List page (Step 28): a super admin adds or
 * removes drugs from the formulary as the pharmacy's stock changes.
 */

export type FormularyDrug = {
  id: string;
  name: string;
  strength: string;
  form: DrugForm | null;
  inFormulary: boolean;
  unitPrice: number;
  dispenseCount: number;
};

type Result = { success: true } | { success: false; error: string };

export async function getFormularyDrugs(): Promise<FormularyDrug[]> {
  await requireCan("management");
  const rows = await db
    .select({
      id: inventoryItems.id,
      name: inventoryItems.name,
      strength: inventoryItems.strength,
      form: inventoryItems.form,
      inFormulary: inventoryItems.inFormulary,
      unitPrice: inventoryItems.unitPrice,
      dispenseCount: inventoryItems.dispenseCount,
    })
    .from(inventoryItems)
    .where(eq(inventoryItems.category, "Medication"))
    .orderBy(asc(inventoryItems.name), asc(inventoryItems.strength));
  return rows.map((r) => ({ ...r, strength: r.strength ?? "" }));
}

/** Adds a drug to the formulary (it needs a form, which decides its picker group) or removes it. */
export async function setDrugFormulary(input: { id: string; inFormulary: boolean; form: DrugForm | null }): Promise<Result> {
  const session = await requireCan("management");
  const form = input.form && DRUG_FORMS.includes(input.form) ? input.form : null;
  if (input.inFormulary && !form) return { success: false, error: "Choose the drug's form before adding it to the formulary" };

  const [drug] = await db
    .select({ name: inventoryItems.name, strength: inventoryItems.strength })
    .from(inventoryItems)
    .where(eq(inventoryItems.id, input.id));
  if (!drug) return { success: false, error: "Drug not found" };
  const label = [drug.name, drug.strength].filter(Boolean).join(" ");

  await db.transaction(async (tx) => {
    await tx
      .update(inventoryItems)
      .set({ inFormulary: input.inFormulary, ...(form ? { form } : {}), updatedAt: new Date() })
      .where(eq(inventoryItems.id, input.id));
    await logEvent({
      tx,
      category: "billing",
      action: input.inFormulary ? "formulary.added" : "formulary.removed",
      summary: `${session.user.name} ${input.inFormulary ? `added ${label} to the formulary (${DRUG_FORM_LABELS[form!]})` : `removed ${label} from the formulary`}`,
      actorId: session.user.id,
      actorLabel: session.user.name,
      actorRoleAtTime: (session.user as { role?: ActorRole }).role ?? null,
      targetType: "inventory_item",
      targetId: input.id,
      metadata: { inFormulary: input.inFormulary, form },
    });
  });

  revalidatePath("/price-list");
  return { success: true };
}
