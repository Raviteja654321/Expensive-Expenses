import { describe, expect, it } from "vitest";
import type { Transaction } from "../shared/types";
import { amountsOf, amountTest, friendShare, matchesSearch, normalizeQuery } from "../web/src/lib/search";

const base = (over: Partial<Transaction>): Transaction => ({
  id: over.merchant ?? "x", hash: "h", raw: "", received_at: "2026-12-20T10:00:00.000Z", amount: 100, currency: "INR",
  merchant: "Swiggy", direction: "debit", status: "done", kind: "personal", category_id: "food", my_share: null,
  split_with: null, note: null, source: "shortcut", created_at: "", reviewed_at: "", settled: false, ...over,
});
const cats = new Map([["food", "food"], ["travel", "travel"]]);
const find = (list: Transaction[], q: string) => list.filter((t) => matchesSearch(t, q, cats)).map((t) => t.merchant);

// A ₹900 dinner split three ways (₹300 each), a ₹250 personal Swiggy order, a ₹2,500 cab split with one friend.
const dinner = base({ merchant: "Truffles", amount: 900, kind: "split", my_share: 300, split_with: "Rahul, Priya" });
const swiggy = base({ merchant: "Swiggy", amount: 250 });
const cab = base({ merchant: "Uber", amount: 2500, kind: "split", my_share: 1000, split_with: "Rahul", category_id: "travel", card: "HDFC 2942" });
const odd = base({ merchant: "Zepto", amount: 1249.5 });
const all = [dinner, swiggy, cab, odd];

describe("searching by amount", () => {
  it("finds the total, your share and a friend's share", () => {
    expect(find(all, "900")).toEqual(["Truffles"]);
    expect(find(all, "300")).toEqual(["Truffles"]); // your share and each friend's
    expect(find(all, "1500")).toEqual(["Uber"]); // what Rahul owes on the cab
  });

  it("narrows as you type: a number finds amounts that start with it", () => {
    expect(find(all, "25")).toEqual(["Swiggy", "Uber"]);
    expect(find(all, "250")).toEqual(["Swiggy", "Uber"]);
    expect(find(all, "2500")).toEqual(["Uber"]);
  });

  it("understands rupee signs, commas, decimals and Rs", () => {
    expect(find(all, "₹250")).toEqual(["Swiggy", "Uber"]);
    expect(find(all, "Rs. 2,500")).toEqual(["Uber"]);
    expect(find(all, "1,249.50")).toEqual(["Zepto"]);
    expect(find(all, "1249.5")).toEqual(["Zepto"]);
    expect(find(all, "250/-")).toEqual(["Swiggy", "Uber"]);
    expect(find(all, "rs")).toHaveLength(4); // still typing
  });

  it("finds ranges", () => {
    expect(find(all, ">1000")).toEqual(["Uber", "Zepto"]);
    expect(find(all, "> 1000")).toEqual(["Uber", "Zepto"]);
    expect(find(all, "<260")).toEqual(["Swiggy"]);
    expect(find(all, "200-400")).toEqual(["Truffles", "Swiggy"]);
    expect(find(all, "200 to 400")).toEqual(["Truffles", "Swiggy"]);
  });

  it("combines words with names: every word has to match", () => {
    expect(find(all, "rahul 300")).toEqual(["Truffles"]);
    expect(find(all, "rahul >1000")).toEqual(["Uber"]);
    expect(find(all, "priya 1500")).toEqual([]);
    expect(find(all, "swiggy")).toEqual(["Swiggy"]);
    expect(find(all, "travel")).toEqual(["Uber"]);
  });

  it("a number can still be part of a name or a card", () => {
    expect(find(all, "2942")).toEqual(["Uber"]);
    expect(find([base({ merchant: "7 Eleven", amount: 60 })], "7")).toEqual(["7 Eleven"]);
  });
});

describe("search helpers", () => {
  it("normalizes money", () => {
    expect(normalizeQuery("₹1,23,456 to 2,00,000")).toBe("123456-200000");
    expect(normalizeQuery("Rahul  >= 500")).toBe("rahul  >=500");
  });
  it("only numbers are amount tests", () => {
    expect(amountTest("swiggy")).toBeNull();
    expect(amountTest("<=100")!(100)).toBe(true);
    expect(amountTest("400-200")!(300)).toBe(true);
  });
  it("splits the friends' part evenly, like the Friends tab", () => {
    expect(friendShare(dinner)).toBe(300);
    expect(friendShare(swiggy)).toBeNull();
    expect(amountsOf(cab)).toEqual([2500, 1000, 1500]);
    expect(friendShare(base({ amount: 100, kind: "split", my_share: 33.33, split_with: "A, B" }))).toBe(33.33);
  });
});
