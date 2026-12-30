import type { Transaction } from "../../../shared/types";
import { catsOf } from "./cats";
import { round2 } from "./format";

/** What one friend owes on a split: the part that isn't yours, shared equally (as the Friends tab shows it). */
export function friendShare(t: Transaction): number | null {
  if (t.kind !== "split") return null;
  const names = (t.split_with ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const rest = t.amount - (t.my_share ?? 0);
  if (rest <= 0) return null;
  const exact = rest / Math.max(1, names.length);
  return t.my_share != null && Math.abs(t.my_share - exact) < 0.01 ? t.my_share : round2(exact);
}

/** The amounts an expense can be found by: the total, your share and each friend's share. */
export function amountsOf(t: Transaction): number[] {
  const out = [t.amount];
  if (t.my_share != null) out.push(t.my_share);
  const f = friendShare(t);
  if (f != null) out.push(f);
  return out;
}

const NUM = String.raw`\d+(?:\.\d+)?`;
const PLAIN_RE = new RegExp(`^${NUM}$`);
const COMPARE_RE = new RegExp(`^([<>]=?)(${NUM})$`);
const RANGE_RE = new RegExp(`^(${NUM})-(${NUM})$`);

/**
 * Turns one search word into an amount test, or null when it isn't an amount.
 * "250" finds amounts starting with 250 (250, 250.50, 2,500…) so results narrow as you type;
 * "250.50" finds exactly that; ">500", "<=100" and "100-500" find amounts in a range.
 */
export function amountTest(token: string): ((n: number) => boolean) | null {
  let m = COMPARE_RE.exec(token);
  if (m) {
    const v = Number(m[2]);
    const op = m[1];
    return (n) => (op === ">" ? n > v : op === ">=" ? n >= v : op === "<" ? n < v : n <= v);
  }
  m = RANGE_RE.exec(token);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
    return (n) => n >= a - 0.005 && n <= b + 0.005;
  }
  if (PLAIN_RE.test(token)) {
    if (token.includes(".")) {
      const v = Number(token);
      return (n) => Math.abs(n - v) < 0.005;
    }
    return (n) => String(Math.floor(round2(n))).startsWith(token);
  }
  return null;
}

/** Lower-cases a query and tidies the ways people write money: "₹1,249" "Rs. 250" "250/-" "> 500" "100 to 500". */
export function normalizeQuery(q: string): string {
  return q
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/(?:₹|\brs\.?|\binr)\s*(?=[\d.])/g, "")
    .replace(/(\d)\s*(?:\/-|rs\b|inr\b)/g, "$1")
    .replace(/([<>]=?)\s+(?=\d)/g, "$1")
    .replace(/(\d)\s*(?:-|–|to)\s*(?=\d)/g, "$1-")
    .trim();
}

/**
 * Activity search: every word must match. A word matches the merchant, note, friends, categories,
 * payment method or card, and a number also matches the amount, your share or a friend's share.
 */
export function matchesSearch(t: Transaction, query: string, catNames: Map<string, string>): boolean {
  // A currency word on its own ("rs" while you're still typing the amount) narrows nothing.
  const words = normalizeQuery(query).split(/\s+/).filter((w) => w && !/^(?:₹|rs\.?|inr)$/.test(w));
  if (!words.length) return true;
  const cats = catsOf(t);
  const hay = [
    t.merchant,
    t.note ?? "",
    t.split_with ?? "",
    cats.length ? cats.map((id) => catNames.get(id) ?? "").join(" ") : "uncategorized",
    t.paid_with ?? "",
    t.card ?? "",
  ]
    .join(" \u0000 ")
    .toLowerCase();
  const amounts = amountsOf(t);
  return words.every((w) => {
    const test = amountTest(w);
    if (test && amounts.some(test)) return true;
    // Operators and ranges only ever mean amounts; a plain number can also be in a name ("7 Eleven", card 2942).
    if (test && !PLAIN_RE.test(w)) return false;
    return hay.includes(w);
  });
}
