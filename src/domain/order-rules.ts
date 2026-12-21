/**
 * Money rules for an order. Pure, so the same verdict is reached at preview
 * time and again at placement.
 */

/** Orders strictly above this need a second, explicit confirmation (brief, M5). */
export const HIGH_VALUE_THRESHOLD = 2000;

export const MAX_QUANTITY_PER_ITEM = 50;
export const MAX_CART_LINES = 30;

export interface BudgetCheck {
  /** The limit that applies, or null when there is none. */
  limit: number | null;
  /** Where the limit came from: stated for this order, or the profile default. */
  source: "request" | "profile" | null;
  within_budget: boolean;
  /** Rupees over the limit (0 when within it). */
  over_by: number;
}

/** A limit stated for this order ("under 300") beats the profile's default budget. */
export function evaluateBudget(
  total: number,
  requestLimit: number | null | undefined,
  profileLimit: number | null,
): BudgetCheck {
  const limit = requestLimit ?? profileLimit ?? null;
  const source = requestLimit != null ? "request" : profileLimit != null ? "profile" : null;
  const over = limit != null ? Math.max(0, total - limit) : 0;
  return { limit, source, within_budget: over === 0, over_by: over };
}

export type ReconfirmReason = "HIGH_VALUE" | "OVER_BUDGET";

/**
 * Why an order needs the user to say yes a second time. Empty means one
 * confirmation is enough.
 */
export function reconfirmationReasons(total: number, budget: BudgetCheck): ReconfirmReason[] {
  const reasons: ReconfirmReason[] = [];
  if (total > HIGH_VALUE_THRESHOLD) reasons.push("HIGH_VALUE");
  if (!budget.within_budget) reasons.push("OVER_BUDGET");
  return reasons;
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function describeReconfirmation(
  total: number,
  budget: BudgetCheck,
  reasons: readonly ReconfirmReason[],
): string {
  const parts: string[] = [];
  if (reasons.includes("HIGH_VALUE")) parts.push(`it is above ${rupees(HIGH_VALUE_THRESHOLD)}`);
  if (reasons.includes("OVER_BUDGET") && budget.limit != null) {
    parts.push(`it is ${rupees(budget.over_by)} over the ${rupees(budget.limit)} budget`);
  }
  return `This order totals ${rupees(total)}: ${parts.join(" and ")}.`;
}
