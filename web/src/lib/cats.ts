import type { Transaction } from "../../../shared/types";

/** All categories of an expense, main one first (older data only has category_id). */
export function catsOf(t: Transaction): string[] {
  if (t.category_ids && t.category_ids.length) return t.category_ids;
  return t.category_id ? [t.category_id] : [];
}

/** Payment methods you can pick (cards are listed separately). */
export const PAY_METHODS = ["GPay", "PhonePe", "Paytm", "Cash", "Friends", "Splitwise"] as const;
