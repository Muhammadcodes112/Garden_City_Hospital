"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { requireSuperAdmin } from "@/lib/authz";
import { recordExpense, voidExpense, type ExpenseInput } from "@/lib/finance";

// The money page's writes (Step 34): super admin only, on the main connection.

type Result = { success: true } | { success: false; error: string };

async function actor() {
  const session = await requireSuperAdmin();
  return { id: session.user.id, name: session.user.name, role: "super_admin" as const };
}

export async function recordExpenseAction(input: ExpenseInput): Promise<Result> {
  const res = await recordExpense(db, await actor(), input);
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/finance");
  return { success: true };
}

export async function voidExpenseAction(id: string, reason: string): Promise<Result> {
  const res = await voidExpense(db, await actor(), id, reason ?? "");
  if (!res.ok) return { success: false, error: res.error };
  revalidatePath("/finance");
  return { success: true };
}
