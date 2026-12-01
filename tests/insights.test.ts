import { describe, expect, it } from "vitest";
import { createProfile, emptyData, ingestMessages, reviewTxn } from "../web/src/lib/actions";
import { buildInsights } from "../web/src/lib/insights";

const NOW = new Date(2026, 10, 25, 20, 0); // 25 Nov 2026, 8pm local
const fresh = () => createProfile(emptyData(), { name: "Ravi", currency: "INR" }, NOW);

describe("insights", () => {
  it("flags budgets, frequent merchants and money owed", () => {
    let d = fresh();
    const food = d.categories.find((c) => c.name === "Food")!;
    d = { ...d, categories: d.categories.map((c) => (c.id === food.id ? { ...c, budget: 1000 } : c)) };
    const msgs = Array.from({ length: 4 }, (_, i) => ({ text: `Rs 300 debited to SWIGGY ref ${i}`, at: new Date(2026, 10, 10 + i, 13).toISOString() }));
    d = ingestMessages(d, msgs, "manual", NOW).data;
    for (const t of d.transactions) d = reviewTxn(d, t.id, { kind: "split", category_id: food.id, my_share: 300 - (t === d.transactions[0] ? 100 : 0), split_with: "Rahul" }, NOW);
    const ids = buildInsights(d.transactions, d.categories, "INR", NOW).map((i) => i.id);
    expect(ids).toContain(`budget-${food.id}`); // 1100 of 1000
    expect(ids).toContain("merchant");
    expect(ids).toContain("owed");
  });
});

import { friendBalances, reminderText } from "../web/src/lib/stats";
import { money } from "../web/src/lib/format";

describe("friends: shares and reminder", () => {
  it("lists every shared expense with the friend's share, date and a total that adds up", () => {
    let d = fresh();
    const msgs = Array.from({ length: 12 }, (_, i) => ({ text: `Rs ${100 + i * 10} debited to SHOP${i}`, at: new Date(2026, 10, 1 + i, 13).toISOString() }));
    d = ingestMessages(d, msgs, "manual", NOW).data;
    for (const t of d.transactions) {
      // 3 people: me, Amitha, Pallavi → each friend owes a third
      d = reviewTxn(d, t.id, { kind: "split", category_id: null, my_share: Math.round((t.amount / 3) * 100) / 100, split_with: "Amitha, Pallavi" }, NOW);
    }
    const f = friendBalances(d.transactions).find((x) => x.name === "Amitha")!;
    expect(f.items).toHaveLength(12);
    expect(f.items[0].txn.merchant).toBe("Shop11"); // newest first in the app
    expect(f.items.every((i) => i.people === 3)).toBe(true);
    const text = reminderText(f, (n) => money(n, "INR"));
    const lines = text.split("\n").filter((l) => l.startsWith("• "));
    expect(lines).toHaveLength(12); // no limit
    expect(lines[0]).toBe("• 1 Nov · Shop0: ₹33.34 (your share of ₹100)"); // oldest first; ₹66.67 split two ways
    expect(text).toContain(`you owe me ${money(f.owed, "INR")} for 12 shared expenses`);
    expect(text.trim().endsWith(`Total: ${money(f.owed, "INR")}`)).toBe(true);
    const sumOfLines = Math.round(f.items.reduce((s, i) => s + i.share, 0) * 100) / 100;
    expect(f.owed).toBe(sumOfLines);
  });
});
