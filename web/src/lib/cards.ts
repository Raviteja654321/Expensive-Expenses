import type { AppData, CardPayment, Transaction } from "../../../shared/types";
import { round2 } from "./format";

export interface CardCycle {
  /** Payment that opened this cycle (exclusive), or null = since tracking began. */
  from: CardPayment | null;
  /** Payment that closed it, or null = the current, open cycle. */
  payment: CardPayment | null;
  /** Newest first. */
  spends: Transaction[];
  /** What the bank charges: full amounts. */
  total: number;
  /** Your part: your share for reviewed splits, the full amount otherwise. */
  myShare: number;
  /** Friends' part of reviewed splits (theirs to pay you back). */
  friendsPart: number;
  /** Spends still waiting for review. */
  pending: number;
  /** For closed cycles: amount paid minus what was tracked. */
  diff: number | null;
}

export function cardSpends(data: AppData, card: string): Transaction[] {
  return data.transactions.filter((t) => t.card === card && t.status !== "ignored");
}

function summarize(spends: Transaction[], from: CardPayment | null, payment: CardPayment | null): CardCycle {
  const total = round2(spends.reduce((s, t) => s + t.amount, 0));
  const myShare = round2(spends.reduce((s, t) => s + (t.status === "done" ? (t.my_share ?? t.amount) : t.amount), 0));
  return {
    from,
    payment,
    spends: [...spends].sort((a, b) => b.received_at.localeCompare(a.received_at)),
    total,
    myShare,
    friendsPart: round2(total - myShare),
    pending: spends.filter((t) => t.status === "pending").length,
    diff: payment ? round2(payment.amount - total) : null,
  };
}

/**
 * Billing cycles as you think of them: from one bill payment to the next.
 * `current` is everything since the last payment, i.e. roughly what you'll pay next.
 */
export function cardCycles(data: AppData, card: string): { current: CardCycle; past: CardCycle[] } {
  const spends = cardSpends(data, card).sort((a, b) => a.received_at.localeCompare(b.received_at));
  const payments = (data.card_payments ?? []).filter((p) => p.card === card).sort((a, b) => a.paid_at.localeCompare(b.paid_at));
  const past: CardCycle[] = [];
  let prev: CardPayment | null = null;
  for (const p of payments) {
    const lo = prev?.paid_at ?? "";
    past.push(summarize(spends.filter((t) => t.received_at > lo && t.received_at <= p.paid_at), prev, p));
    prev = p;
  }
  const lo = prev?.paid_at ?? "";
  return { current: summarize(spends.filter((t) => t.received_at > lo), prev, null), past: past.reverse() };
}

/** "Tallies" when what you paid is within ₹1 of what the app tracked for that period. */
export const tallies = (c: CardCycle) => c.diff != null && Math.abs(c.diff) < 1;
