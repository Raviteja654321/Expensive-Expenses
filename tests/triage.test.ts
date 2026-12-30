import { describe, expect, it } from "vitest";
import { looksLikeBankMessage, parseSms } from "../shared/parser";
import {
  addFromLog, appendLog, arrivalSummary, captureCheck, createProfile, emptyData, ingestMessages, maskCodes, MAX_PER_RUN, messageHash,
  quietSummary, staleCount, ValidationError, type IngestEntry,
} from "../web/src/lib/actions";

const NOW = new Date(2026, 11, 8, 20, 0); // 8 Dec 2026, 8pm local
const fresh = () => createProfile(emptyData(), { name: "Ravi", currency: "INR" }, NOW);
const cardSms = (amt: number, shop: string, mins: number) =>
  `Spent Rs.${amt} On HDFC Bank Card 2942 At ${shop} On 2026-12-0${1 + (mins % 7)}:1${mins % 10}:${String(mins % 60).padStart(2, "0")}:00.Not You? Call 18002586161`;

describe("reading every message: what counts as a spend", () => {
  const spends = [
    "Spent Rs.384 On HDFC Bank Card 2942 At ZEPTO MARKETPLACE PRIV On 2026-11-28:16:03:57.Not You? Call 18002586161",
    "Dear UPI user A/C X1234 debited by 75.0 on date 24Nov26 trf to RAPIDO Refno 432112345678. -SBI",
    "INR 2000.00 debited\nA/c no. XX1234\n24-11-26, 18:30:12\nUPI/P2M/432112345678/PVR INOX LTD\nAxis Bank",
    "Sent Rs.250.00 From HDFC Bank A/C *1234 To SWIGGY On 24/11/26 Ref 432112345678",
    "Sent Rs.250.00 to rahul@okaxis on 24-11-26. Ref 1",
    "Alert: You've spent INR 1,250.00 on your AMEX card ** 41004 at AMAZON on 03 December 2026",
    "Rs.120.00 has been debited from account **1234 to VPA shop@ybl CHAI POINT on 05-12-26",
  ];
  it.each(spends)("keeps bank spends: %s", (sms) => {
    expect(parseSms(sms).isTransaction).toBe(true);
  });

  const chats: [string, string][] = [
    ["Paid Rs 300 for dinner, your share is 150", "looks like a chat message, not a bank alert"],
    ["I spent ₹2000 on shoes lol", "looks like a chat message, not a bank alert"],
    ["Send me Rs 500 when you can, email me at friend@mail.com", "looks like a chat message, not a bank alert"],
    ["Flat 50% off! Shop now and get Rs 500 cashback of upto Rs 200 on HDFC cards. T&C apply", "looks like an offer or ad, not a payment"],
    ["Pre-approved loan of Rs 5,00,000 on your ICICI Bank credit card. Apply now", "looks like an offer or ad, not a payment"],
  ];
  it.each(chats)("skips chats and ads: %s", (sms, reason) => {
    const p = parseSms(sms);
    expect(p.isTransaction).toBe(false);
    expect(p.reason).toBe(reason);
  });

  it("a real debit isn't mistaken for an ad because it mentions an offer", () => {
    expect(parseSms("Rs.499 debited from A/c XX1234 for NETFLIX. Get 10% off your next bill, T&C apply").isTransaction).toBe(true);
  });

  it("tells bank alerts from chats", () => {
    expect(looksLikeBankMessage("Sent to rahul@okaxis")).toBe(true); // UPI ID
    expect(looksLikeBankMessage("mail me at rahul@gmail.com")).toBe(false); // email address
    expect(looksLikeBankMessage("Card XX2942")).toBe(true);
    expect(looksLikeBankMessage("see you at 7")).toBe(false);
  });
});

describe("ingesting every message privately", () => {
  const inbox: IngestEntry[] = [
    { text: "Hey, are we still on for tonight?" },
    { text: "123456 is your OTP for txn of Rs 500 at AMAZON on HDFC Bank card 2942. Do not share." },
    { text: "Your verification code is 8842" },
    { text: "Flat 50% off on pizzas! Order now, Rs 99 only. T&C apply" },
    { text: "Rs 5,000 credited to A/c XX1234 by NEFT from EMPLOYER" },
    { text: cardSms(384, "ZEPTO", 3) },
    { text: "ok" },
  ];

  it("keeps spends, and skips chats, OTPs and ads without saving their text", () => {
    const r = ingestMessages(fresh(), inbox, "shortcut", NOW);
    expect(r.results.map((x) => x.status)).toEqual(["ignored", "ignored", "ignored", "ignored", "ignored", "queued", "ignored"]);
    expect(r.results.map((x) => x.quiet ?? null)).toEqual(["personal", "otp", "otp", "promo", null, null, "personal"]);
    const logText = (r.data.log ?? []).map((e) => e.text).join("\n");
    expect(logText).not.toContain("tonight");
    expect(logText).not.toContain("123456");
    expect(logText).not.toContain("8842");
    expect(logText).not.toContain("pizzas");
    // Bank messages that aren't spends stay in the log, so you can check why they were skipped.
    expect(logText).toContain("credited to A/c");
    expect(r.data.log!.at(-1)!.text).toBe("Skipped 2 personal messages, 2 OTPs, 1 offer/ad");
    expect(r.data.transactions).toHaveLength(1);
  });

  it("hides one-time codes in what it shows", () => {
    const r = ingestMessages(fresh(), [inbox[1]], "shortcut", NOW);
    expect(r.results[0].text).not.toContain("123456");
    expect(maskCodes("OTP 482913, card 2942")).toBe("OTP ••••••, card ••••");
  });

  it("summarises a hand-off", () => {
    const r = ingestMessages(fresh(), inbox, "shortcut", NOW);
    expect(arrivalSummary(r.results)).toBe("1 new · 2 personal messages, 2 OTPs, 1 offer/ad skipped · 1 other message skipped (not a spend)");
    expect(arrivalSummary([])).toBe("nothing new");
    expect(quietSummary({ otp: 1 })).toBe("1 OTP");
  });
});

describe("big inbox files", () => {
  it("reads past 500 messages, so new ones at the end of a full file still arrive", () => {
    const old = Array.from({ length: 600 }, (_, i) => ({ text: `Message number ${i} from a friend` }));
    const fresh1 = [{ text: cardSms(111, "PANTALOONS", 1) }, { text: cardSms(222, "NAGARJUNA ANDHRA", 2) }];
    const r = ingestMessages(fresh(), [...old, ...fresh1], "shortcut", NOW);
    expect(r.data.transactions.map((t) => t.merchant)).toEqual(["Pantaloons", "Nagarjuna Andhra"]);
  });

  it(`reads the newest ${MAX_PER_RUN} when there are more, and says so`, () => {
    const many = Array.from({ length: MAX_PER_RUN + 10 }, (_, i) => ({ text: `chat ${i}` }));
    many.push({ text: cardSms(333, "CAFE", 4) });
    const r = ingestMessages(fresh(), many, "shortcut", NOW);
    expect(r.results).toHaveLength(MAX_PER_RUN);
    expect(r.data.transactions).toHaveLength(1);
    expect(r.data.log!.some((e) => e.outcome === "error" && e.text.includes(`read the newest ${MAX_PER_RUN}`))).toBe(true);
  });
});

describe("spotting an inbox file that isn't emptied", () => {
  const lastRun = new Date(2026, 11, 8, 9, 0);
  const withRun = () => appendLog(fresh(), [{ at: lastRun.toISOString(), source: "link", outcome: "handoff", text: "Shortcut opened the app" }], NOW);

  it("counts messages that arrived before the last run", () => {
    const entries = [
      { text: "a", at: new Date(2026, 11, 7, 10, 0).toISOString() },
      { text: "b", at: new Date(2026, 11, 8, 8, 0).toISOString() },
      { text: "c", at: new Date(2026, 11, 8, 12, 0).toISOString() },
      { text: "d" }, // no time: can't tell
    ];
    expect(staleCount(withRun(), entries)).toBe(2);
  });

  it("is zero on the first run", () => {
    expect(staleCount(fresh(), [{ text: "a", at: new Date(2020, 0, 1).toISOString() }])).toBe(0);
  });
});

describe("checking that the iPhone passes on every message", () => {
  const run = (d: ReturnType<typeof fresh>, at: Date) =>
    appendLog(d, [{ at: at.toISOString(), source: "link", outcome: "handoff", text: "Shortcut opened the app (#inbox64=)" }], at);

  it("says so when there are no Shortcut runs", () => {
    expect(captureCheck(fresh(), NOW).verdict).toBe("none");
  });

  it("spots a keyword filter: runs, but no chat ever arrives", () => {
    let d = run(fresh(), new Date(2026, 11, 7, 9, 0));
    d = ingestMessages(d, [{ text: cardSms(384, "ZEPTO", 3) }], "shortcut", NOW).data;
    expect(captureCheck(d, NOW)).toMatchObject({ verdict: "some", runs: 1, chats: 0 });
  });

  it("confirms every message arrives once chats are being skipped", () => {
    let d = run(fresh(), new Date(2026, 11, 7, 9, 0));
    d = ingestMessages(d, [{ text: "See you at 8?" }, { text: "ok" }, { text: cardSms(120, "CHAI POINT", 5) }], "shortcut", NOW).data;
    const summary = d.log!.find((e) => e.skipped);
    expect(summary?.skipped).toEqual({ personal: 2 });
    expect(captureCheck(d, NOW)).toMatchObject({ verdict: "every", runs: 1, chats: 2 });
  });

  it("only looks at the last two weeks", () => {
    let d = run(fresh(), new Date(2026, 10, 1, 9, 0));
    d = ingestMessages(d, [{ text: "See you at 8?" }], "shortcut", new Date(2026, 10, 1, 9, 1)).data;
    expect(captureCheck(d, NOW).verdict).toBe("none");
  });
});

describe("adding a skipped message from the log", () => {
  // A made-up format the parser can't read as a spend (no bank words), but it has an amount.
  const odd = "Rs 640.00 towards ZOMATO. Thank you";
  const skippedLog = () => {
    const d = appendLog(fresh(), [{ at: NOW.toISOString(), source: "shortcut", outcome: "ignored", reason: "not a spend", text: odd, amount: 640 }], NOW);
    return { d, id: d.log![d.log!.length - 1].id };
  };

  it("creates an expense waiting for review", () => {
    const { d, id } = skippedLog();
    const r = addFromLog(d, id, NOW);
    expect(r.txn).toMatchObject({ amount: 640, merchant: "Zomato", status: "pending", hash: messageHash(odd) });
    expect(r.data.log!.at(-1)).toMatchObject({ outcome: "queued", reason: "added by you from the log" });
  });

  it("tags the card when the message names one", () => {
    const text = "Rs.899 at PANTALOONS on HDFC Bank Card 2942 noted";
    const d = appendLog(fresh(), [{ at: NOW.toISOString(), source: "shortcut", outcome: "ignored", reason: "x", text, amount: 899 }], NOW);
    const r = addFromLog(d, d.log![0].id, NOW);
    expect(r.txn.card).toBe("HDFC 2942");
    expect(r.data.cards?.map((c) => c.key)).toEqual(["HDFC 2942"]);
  });

  it("won't add it twice, or a message without an amount", () => {
    const { d, id } = skippedLog();
    const once = addFromLog(d, id, NOW).data;
    expect(() => addFromLog(once, id, NOW)).toThrow(ValidationError);
    expect(() => addFromLog(once, id, NOW)).toThrow("already in your expenses");
    const d2 = appendLog(fresh(), [{ at: NOW.toISOString(), source: "shortcut", outcome: "ignored", reason: "x", text: "no money here" }], NOW);
    expect(() => addFromLog(d2, d2.log![0].id, NOW)).toThrow("no amount");
  });

  it("refuses summary lines and Shortcut runs", () => {
    let d = ingestMessages(fresh(), [{ text: "See you at 8?" }], "shortcut", NOW).data;
    d = appendLog(d, [{ at: NOW.toISOString(), source: "link", outcome: "handoff", text: "Shortcut opened the app" }], NOW);
    for (const e of d.log!) expect(() => addFromLog(d, e.id, NOW)).toThrow(ValidationError);
  });
});

it("a chat-like message with an amount is logged (so it can be added), not just counted", () => {
  const r = ingestMessages(fresh(), [{ text: "Rs 640.00 towards ZOMATO. Thank you" }], "shortcut", NOW);
  expect(r.data.log!.at(-1)).toMatchObject({ outcome: "ignored", amount: 640, text: "Rs 640.00 towards ZOMATO. Thank you" });
});
