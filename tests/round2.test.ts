import { describe, expect, it } from "vitest";
import { addManual, createProfile, deleteCategory, emptyData, ingestMessages, migrate, removeCard, reviewTxn } from "../web/src/lib/actions";
import { byCategory, inCategory } from "../web/src/lib/stats";
import { categoryBuckets } from "../web/src/lib/range";
import { cardCycles } from "../web/src/lib/cards";
import { sampleInbox } from "../web/src/lib/samples";
import { splitInbox } from "../web/src/lib/actions";

const NOW = new Date(2026, 11, 6, 20, 0);
const fresh = () => createProfile(emptyData(), { name: "Ravi", currency: "INR" }, NOW);
const cat = (d: ReturnType<typeof fresh>, name: string) => d.categories.find((c) => c.name === name)!.id;

describe("several categories on one expense", () => {
  it("are saved in order, the first is the main one, and totals share the amount equally", () => {
    let d = ingestMessages(fresh(), [{ text: "Rs 900 debited to GOA SHACK", at: new Date(2026, 11, 5, 21).toISOString() }], "manual", NOW).data;
    const food = cat(d, "Food");
    const weekend = cat(d, "Weekend");
    const travel = cat(d, "Travel");
    // split: my share 300, in three categories
    d = reviewTxn(d, d.transactions[0].id, { kind: "split", category_ids: [weekend, food, travel], my_share: 300, split_with: "Amitha, Pallavi" }, NOW);
    const t = d.transactions[0];
    expect([t.category_id, t.category_ids]).toEqual([weekend, [weekend, food, travel]]);
    const totals = byCategory(d.transactions, d.categories).map((c) => [c.category!.name, c.total, c.count]);
    expect(totals.sort()).toEqual([["Food", 100, 1], ["Travel", 100, 1], ["Weekend", 100, 1]]);
    const byId = new Map(d.categories.map((c) => [c.id, c]));
    expect([inCategory(t, food, byId), inCategory(t, cat(d, "Bills"), byId), inCategory(t, "none", byId)]).toEqual([true, false, false]);
    const day = categoryBuckets(d.transactions, d.categories, { preset: "custom", from: "2026-12-05", to: "2026-12-05" })[0];
    expect(day.total).toBe(300);
    expect(day.segments.map((s) => s.value)).toEqual([100, 100, 100]);
    // the merchant is learned with the main category
    expect(d.rules["goa shack"]).toBe(weekend);
  });

  it("deleting one of the categories keeps the others", () => {
    let d = ingestMessages(fresh(), [{ text: "Rs 900 debited to GOA SHACK" }], "manual", NOW).data;
    const food = cat(d, "Food");
    const weekend = cat(d, "Weekend");
    d = reviewTxn(d, d.transactions[0].id, { kind: "personal", category_ids: [weekend, food] }, NOW);
    d = deleteCategory(d, weekend);
    expect([d.transactions[0].category_id, d.transactions[0].category_ids]).toEqual([food, [food]]);
  });

  it("old single-category expenses keep working", () => {
    let d = ingestMessages(fresh(), [{ text: "Rs 90 debited to CAFE" }], "manual", NOW).data;
    d = reviewTxn(d, d.transactions[0].id, { kind: "personal", category_id: cat(d, "Food") }, NOW);
    expect(d.transactions[0].category_ids).toEqual([cat(d, "Food")]);
    const old = { ...d, transactions: d.transactions.map(({ category_ids: _x, ...t }) => t) };
    expect(byCategory(old.transactions, old.categories).map((c) => [c.category!.name, c.total])).toEqual([["Food", 90]]);
  });
});

describe("paid with", () => {
  it("quick add stores GPay / PhonePe / Friends / Splitwise; editing changes it; old notes are upgraded", () => {
    let d = fresh();
    for (const via of ["GPay", "PhonePe", "Friends", "Splitwise"]) d = addManual(d, { amount: 100, merchant: via, via }, NOW).data;
    expect(d.transactions.map((t) => t.paid_with)).toEqual(["GPay", "PhonePe", "Friends", "Splitwise"]);
    const id = d.transactions[0].id;
    d = reviewTxn(d, id, { kind: "personal", category_id: null, paid_with: "Cash" }, NOW);
    expect(d.transactions[0].paid_with).toBe("Cash");
    // How earlier versions stored it: only a note "Paid with …", no field
    const old = { ...d, transactions: d.transactions.map(({ paid_with: p, ...t }) => ({ ...t, note: `Paid with ${p}` })) };
    const up = migrate(old).transactions;
    expect(up.map((t) => [t.paid_with, t.note])).toEqual([["Cash", null], ["PhonePe", null], ["Friends", null], ["Splitwise", null]]);
  });
});

describe("cards: samples and removing", () => {
  const card = (amt: string, shop: string, when: string) =>
    `Spent Rs.${amt} On HDFC Bank Card 2942 At ${shop} On ${when}.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808`;

  it("sample messages never create a card", () => {
    const d = ingestMessages(fresh(), splitInbox(sampleInbox("INR", NOW)), "sample", NOW).data;
    expect(d.cards ?? []).toEqual([]);
    expect(d.transactions.every((t) => !t.card)).toBe(true);
  });

  it("a card that only came from a sample (the ICICI ••1234 one) is removed on upgrade; real cards stay", () => {
    let d = ingestMessages(fresh(), [{ text: card("899", "PANTALOONS FASHION", "2026-12-05:20:38:35") }], "shortcut", NOW).data;
    d = ingestMessages(d, splitInbox(sampleInbox("INR", NOW)), "sample", NOW).data;
    // What an earlier version did: tag the ICICI sample with a card
    const icici = d.transactions.find((t) => t.raw.includes("ICICI"))!;
    const old = {
      ...d,
      cards: [...(d.cards ?? []), { key: "ICICI 1234", bank: "ICICI", last4: "1234", name: "ICICI Bank Card ••1234" }],
      transactions: d.transactions.map((t) => (t.id === icici.id ? { ...t, card: "ICICI 1234", status: "ignored" as const } : t)),
    };
    const up = migrate(old);
    expect((up.cards ?? []).map((c) => c.key)).toEqual(["HDFC 2942"]);
    expect(up.transactions.find((t) => t.id === icici.id)!.card).toBeNull();
    expect(migrate(up)).toBe(up);
  });

  it("removing a card keeps its expenses but takes them off the card, and it doesn't come back", () => {
    let d = ingestMessages(fresh(), [{ text: card("899", "PANTALOONS FASHION", "2026-12-05:20:38:35") }], "shortcut", NOW).data;
    d = removeCard(d, "HDFC 2942");
    expect(d.cards).toEqual([]);
    expect(d.transactions).toHaveLength(1);
    expect([d.transactions[0].card, d.transactions[0].card_set_by_user]).toEqual([null, true]);
    expect(migrate(d).cards).toEqual([]); // the automatic tagging doesn't re-add it
    expect(cardCycles(migrate(d), "HDFC 2942").current.total).toBe(0);
  });
});
