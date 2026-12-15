/** Step 34 vocabulary. Client-safe. */

export const EXPENSE_CATEGORIES = ["drug_purchase", "consumables", "salaries", "utilities", "diesel", "rent", "maintenance", "equipment", "transport", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_LABELS: Record<ExpenseCategory, string> = {
  drug_purchase: "Drug purchases",
  consumables: "Consumables",
  salaries: "Salaries",
  utilities: "Utilities",
  diesel: "Diesel",
  rent: "Rent",
  maintenance: "Maintenance",
  equipment: "Equipment",
  transport: "Transport",
  other: "Other",
};
