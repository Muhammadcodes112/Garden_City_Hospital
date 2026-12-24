"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { requireCan } from "@/lib/authz";
import { recordExpense, voidExpense, type ExpenseInput } from "@/lib/finance";

// The money page's writes (Step 34): super admin only, on the main connection.

type Result = { success: true } | { success: false; error: string };

async function actor() {
  const session = await requireCan("finance");
  return { id: session.user.id, name: session.user.name, role: "super_admin" as const };
}

export async function recordExpenseAction(input: ExpenseInput): Promise<Result> {
  const a = await actor();
  const res = await recordExpense(db, a, input);
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/finance");
  return { success: true };
}

export async function voidExpenseAction(id: string, reason: string): Promise<Result> {
  const a = await actor();
  const res = await voidExpense(db, a, id, reason ?? "");
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/finance");
  return { success: true };
}
