import { describe, expect, it } from "vitest";
import { addCardPayment, addManual, createProfile, emptyData, ingestMessages, migrate, reviewTxn, settleFriend, toggleFriendSettled } from "../web/src/lib/actions";
import { cardCycles, tallies } from "../web/src/lib/cards";
import { friendBalances, totalOwed } from "../web/src/lib/stats";

const NOW = new Date(2026, 11, 6, 20, 0); // 6 Dec 2026, 8pm
const fresh = () => createProfile(emptyData(), { name: "Ravi", currency: "INR" }, NOW);
const sms = (amt: string, shop: string, when: string) =>
  `Spent Rs.${amt} On HDFC Bank Card 2942 At ${shop} On ${when}.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808`;
const at = (d: number, h: number, mo = 11) => new Date(2026, mo, d, h, 0).toISOString();

describe("cards", () => {
  it("tags HDFC card spends automatically and records the bill payment instead of an expense", () => {
    const r = ingestMessages(
      fresh(),
      [
        { text: sms("892", "..NAGARJUNA ANDHRA_", "2026-12-05:15:37:57"), at: at(5, 15) },
        { text: "Sent Rs.250.00 From HDFC Bank A/C *1234 To SWIGGY On 05/12/26 Ref 1", at: at(5, 16) },
        { text: "DEAR HDFCBANK CARDMEMBER, PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 6-12-2026.YOUR AVAILABLE LIMIT IS RS. 541000.00", at: at(6, 12) },
      ],
      "shortcut",
      NOW,
    );
    expect(r.results.map((x) => x.status)).toEqual(["queued", "queued", "card-payment"]);
    expect(r.data.cards).toEqual([{ key: "HDFC 2942", bank: "HDFC", last4: "2942", name: "HDFC Bank Card ••2942" }]);
    const [card, upi] = r.data.transactions;
    expect([card.card, card.merchant]).toEqual(["HDFC 2942", "Nagarjuna Andhra"]);
    expect(upi.card).toBeNull(); // a UPI payment from the account is not a card spend
    expect(r.data.transactions).toHaveLength(2); // the payment is not an expense
    expect(r.data.card_payments!.map((p) => [p.card, p.amount])).toEqual([["HDFC 2942", 48150.54]]);
    // the same payment SMS again isn't recorded twice
    const again = ingestMessages(r.data, [{ text: r.data.card_payments![0].raw }], "shortcut", NOW);
    expect(again.results[0].status).toBe("duplicate");
    expect(again.data.card_payments).toHaveLength(1);
  });

  it("totals the cycle since the last payment, your share, and tallies past payments", () => {
    let d = fresh();
    d = ingestMessages(
      d,
      [
        { text: sms("1000", "AMAZON", "2026-11-10:10:00:00"), at: at(10, 10, 10) },
        { text: sms("500", "ZOMATO", "2026-11-20:20:00:00"), at: at(20, 20, 10) },
        { text: "DEAR HDFCBANK CARDMEMBER, PAYMENT OF Rs. 1500.00 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 1-12-2026.", at: at(1, 12) },
        { text: sms("899", "PANTALOONS FASHION", "2026-12-05:20:38:35"), at: at(5, 20) },
        { text: sms("642.84", "ZOMATO CYBS", "2026-12-05:21:37:12"), at: at(5, 21) },
      ],
      "shortcut",
      NOW,
    ).data;
    // Zomato split three ways: my share 214.28
    const zomato = d.transactions.find((t) => t.merchant === "Zomato Cybs")!;
    d = reviewTxn(d, zomato.id, { kind: "split", category_id: null, my_share: 214.28, split_with: "Amitha, Pallavi" }, NOW);
    const { current, past } = cardCycles(d, "HDFC 2942");
    expect([current.total, current.myShare, current.friendsPart, current.pending]).toEqual([1541.84, 1113.28, 428.56, 1]);
    expect(current.from!.amount).toBe(1500);
    expect(current.spends.map((t) => t.merchant)).toEqual(["Zomato Cybs", "Pantaloons Fashion"]);
    expect(past).toHaveLength(1);
    expect([past[0].total, past[0].diff, tallies(past[0])]).toEqual([1500, 0, true]);
    // a manual payment closes the current cycle
    d = addCardPayment(d, { card: "HDFC 2942", amount: 1500, paid_at: at(6, 19) }, NOW);
    const after = cardCycles(d, "HDFC 2942");
    expect(after.current.total).toBe(0);
    expect([after.past[0].total, after.past[0].diff, tallies(after.past[0])]).toEqual([1541.84, -41.84, false]);
  });

  it("quick add can be put on a card", () => {
    let d = ingestMessages(fresh(), [{ text: sms("10", "X", "2026-12-01:10:00:00") }], "shortcut", NOW).data;
    const r = addManual(d, { amount: 300, merchant: "Petrol", card: "HDFC 2942" }, NOW);
    expect(r.txn.card).toBe("HDFC 2942");
    d = r.data;
    expect(cardCycles(d, "HDFC 2942").current.total).toBe(310);
  });
});

describe("editing the date", () => {
  it("changes when an expense happened, and refuses future or invalid dates", () => {
    let d = ingestMessages(fresh(), [{ text: "Rs 90 debited to CAFE" }], "manual", NOW).data;
    const id = d.transactions[0].id;
    d = reviewTxn(d, id, { kind: "personal", category_id: null, received_at: new Date(2026, 10, 30, 9, 15).toISOString() }, NOW);
    expect(new Date(d.transactions[0].received_at).getDate()).toBe(30);
    expect(() => reviewTxn(d, id, { kind: "personal", category_id: null, received_at: "nope" }, NOW)).toThrow(/date/);
    expect(() => reviewTxn(d, id, { kind: "personal", category_id: null, received_at: new Date(2027, 0, 30).toISOString() }, NOW)).toThrow(/future/);
  });
});

describe("per-friend settlement", () => {
  const split = () => {
    let d = ingestMessages(fresh(), [{ text: "Rs 300 debited to DINNER" }], "manual", NOW).data;
    d = reviewTxn(d, d.transactions[0].id, { kind: "split", category_id: null, my_share: 100, split_with: "Amitha, Pallavi" }, NOW);
    return d;
  };
  it("one friend paying doesn't settle the others", () => {
    let d = split();
    const id = d.transactions[0].id;
    d = toggleFriendSettled(d, id, "Amitha");
    expect([d.transactions[0].settled_by, d.transactions[0].settled]).toEqual([["amitha"], false]);
    expect(friendBalances(d.transactions).map((f) => f.name)).toEqual(["Pallavi"]);
    expect(totalOwed(d.transactions)).toBe(100);
    d = toggleFriendSettled(d, id, "pallavi");
    expect(d.transactions[0].settled).toBe(true);
    d = toggleFriendSettled(d, id, "Amitha"); // undo
    expect([d.transactions[0].settled_by, d.transactions[0].settled]).toEqual([["pallavi"], false]);
  });
  it("removing a friend from the split drops their settled mark", () => {
    let d = settleFriend(split(), "Amitha");
    const id = d.transactions[0].id;
    d = reviewTxn(d, id, { kind: "split", category_id: null, my_share: 150, split_with: "Pallavi" }, NOW);
    expect(d.transactions[0].settled_by).toEqual([]);
  });
  it("upgrades old data where the whole split was marked settled", () => {
    const d = split();
    const old = { ...d, transactions: d.transactions.map((t) => ({ ...t, settled: true, settled_by: undefined })) };
    expect(migrate(old).transactions[0].settled_by).toEqual(["amitha", "pallavi"]);
  });
});

describe("diagnostics log", () => {
  it("logs every bank message with what happened to it; OTPs only as a count", () => {
    const r = ingestMessages(
      fresh(),
      [
        { text: "Rs 90 debited to CAFE" },
        { text: "123456 is your OTP for txn of Rs 500 at AMAZON" },
        { text: "Rs 90 debited to CAFE" },
      ],
      "shortcut",
      NOW,
    );
    expect(r.data.log!.map((l) => [l.outcome, l.reason ?? ""])).toEqual([
      ["queued", ""],
      ["duplicate", "already added"],
      ["ignored", "not spends, text not kept"],
    ]);
    expect(r.data.log!.at(-1)!.text).toBe("Skipped 1 OTP");
    expect(r.data.log![0]).toMatchObject({ source: "shortcut", amount: 90, merchant: "Cafe", text: "Rs 90 debited to CAFE" });
  });
});

import { setCard } from "../web/src/lib/actions";

describe("recovering missed card SMS", () => {
  it("only the missing ones are added when the same texts come in again, even with different spacing", () => {
    // Already in the app via the Shortcut: Pantaloons, Zomato, Swiggy
    let d = ingestMessages(
      fresh(),
      [
        { text: sms("899", "PANTALOONS FASHION", "2026-12-05:20:38:35"), at: at(5, 20) },
        { text: sms("642.84", "ZOMATO CYBS", "2026-12-05:21:37:12"), at: at(5, 21) },
        { text: sms("238", "Swiggy Instamart", "2026-12-05:21:43:20"), at: at(5, 21) },
      ],
      "shortcut",
      NOW,
    ).data;
    // Recovery: all six from the screenshots, retyped (extra spaces) + the bill payment twice
    const retyped = (t: string) => t.replace("Not You?", " Not  You? ").replace(" At ", "  At ");
    const pay = "DEAR HDFCBANK CARDMEMBER, PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 6-12-2026.YOUR AVAILABLE LIMIT IS RS. 541000.00";
    const r = ingestMessages(
      d,
      [
        { text: retyped(sms("892", "..NAGARJUNA ANDHRA_", "2026-12-05:15:37:57")) },
        { text: retyped(sms("400", "..FOR SREE VENKATE_", "2026-12-05:16:19:19")) },
        { text: retyped(sms("6200", "..JEWEL_", "2026-12-05:19:30:42")) },
        { text: retyped(sms("899", "PANTALOONS FASHION", "2026-12-05:20:38:35")) },
        { text: retyped(sms("642.84", "ZOMATO CYBS", "2026-12-05:21:37:12")) },
        { text: retyped(sms("238", "Swiggy Instamart", "2026-12-05:21:43:20")) },
        { text: pay },
        { text: pay.replace("DEAR", "Dear") },
      ],
      "manual",
      NOW,
    );
    expect(r.results.map((x) => x.status)).toEqual(["queued", "queued", "queued", "duplicate", "duplicate", "duplicate", "card-payment", "duplicate"]);
    expect(r.results[3].reason).toBe("same card spend already added");
    d = r.data;
    expect(d.transactions.filter((t) => t.card === "HDFC 2942")).toHaveLength(6);
    // the recovered ones are dated from the SMS itself
    const jewel = d.transactions.find((t) => t.merchant === "Jewel")!;
    expect([new Date(jewel.received_at).getDate(), new Date(jewel.received_at).getHours()]).toEqual([5, 19]);
  });
});

describe("making the bill payment tally", () => {
  it("adding earlier, untagged expenses to the card closes the gap", () => {
    let d = fresh();
    // Imported earlier (e.g. from Notion), no card info
    d = ingestMessages(d, [
      { text: "Rs 40000 debited to FURNITURE ref 1", at: at(15, 12, 10) },
      { text: "Rs 6150.54 debited to LEHENGA ref 2", at: at(20, 12, 10) },
    ], "import", NOW).data;
    d = ingestMessages(d, [
      { text: sms("2000", "AMAZON", "2026-12-02:10:00:00"), at: at(2, 10) },
      { text: "DEAR HDFCBANK CARDMEMBER, PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 6-12-2026.", at: at(6, 12) },
    ], "shortcut", NOW).data;
    let last = cardCycles(d, "HDFC 2942").past[0];
    expect([last.total, last.diff, tallies(last)]).toEqual([2000, 46150.54, false]);
    const older = d.transactions.filter((t) => !t.card).map((t) => t.id);
    d = setCard(d, older, "HDFC 2942");
    last = cardCycles(d, "HDFC 2942").past[0];
    expect([last.total, last.diff, tallies(last)]).toEqual([48150.54, 0, true]);
    expect(() => setCard(d, older, "NOPE 0000")).toThrow();
  });
});

import { backfillCards } from "../web/src/lib/actions";

describe("card spends added before card tracking existed", () => {
  it("are tagged on upgrade and the card appears; imports, quick adds and 'not a card' choices are left alone", () => {
    let d = ingestMessages(
      fresh(),
      [
        { text: sms("899", "PANTALOONS FASHION", "2026-12-05:20:38:35"), at: at(5, 20) },
        { text: sms("642.84", "ZOMATO CYBS", "2026-12-05:21:37:12"), at: at(5, 21) },
        { text: "Sent Rs.250.00 From HDFC Bank A/C *1234 To SWIGGY On 05/12/26 Ref 1", at: at(5, 16) },
        { text: sms("238", "Swiggy Instamart", "2026-12-05:21:43:20"), at: at(5, 21) },
      ],
      "shortcut",
      NOW,
    ).data;
    d = addManual(d, { amount: 100, merchant: "Credit card fee 2500", at: at(4, 10) }, NOW).data;
    // Simulate data saved by earlier versions: no cards; Zomato was reviewed in a version that saved
    // card: null by default; Swiggy Instamart was explicitly set to "not a card spend"
    const old = {
      ...d,
      cards: undefined,
      transactions: d.transactions.map(({ card: _c, ...t }, i) => (i === 1 ? { ...t, card: null } : i === 3 ? { ...t, card: null, card_set_by_user: true } : t)),
    };
    const up = migrate(old);
    expect(up.cards).toEqual([{ key: "HDFC 2942", bank: "HDFC", last4: "2942", name: "HDFC Bank Card ••2942" }]);
    expect(up.transactions.map((t) => [t.merchant, t.card])).toEqual([
      ["Pantaloons Fashion", "HDFC 2942"],
      ["Zomato Cybs", "HDFC 2942"],
      ["Swiggy", undefined], // UPI from the account: no card in the SMS
      ["Swiggy Instamart", null], // you said "not a card spend"
      ["Credit card fee 2500", undefined], // quick add: untouched
    ]);
    expect(cardCycles(up, "HDFC 2942").current.total).toBe(1541.84);
    // running it again changes nothing
    expect(backfillCards(up).tagged).toBe(0);
    expect(migrate(up)).toBe(up);
  });
});

describe("choosing the card yourself", () => {
  it("saving a review without touching the card keeps automatic tagging possible; changing it is remembered", () => {
    let d = ingestMessages(fresh(), [{ text: sms("899", "PANTALOONS FASHION", "2026-12-05:20:38:35"), at: at(5, 20) }], "shortcut", NOW).data;
    const id = d.transactions[0].id;
    // untouched card → stays on the card, not marked as your choice
    d = reviewTxn(d, id, { kind: "personal", category_id: null }, NOW);
    expect([d.transactions[0].card, d.transactions[0].card_set_by_user]).toEqual(["HDFC 2942", undefined]);
    // you take it off the card → remembered, and the upgrade won't put it back
    d = reviewTxn(d, id, { kind: "personal", category_id: null, card: null }, NOW);
    expect([d.transactions[0].card, d.transactions[0].card_set_by_user]).toEqual([null, true]);
    expect(migrate(d).transactions[0].card).toBeNull();
  });
});
