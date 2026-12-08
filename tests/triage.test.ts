import { describe, expect, it } from "vitest";
import { looksLikeBankMessage, parseSms } from "../shared/parser";
import {
  appendLog, arrivalSummary, createProfile, emptyData, ingestMessages, maskCodes, MAX_PER_RUN, quietSummary, staleCount,
  type IngestEntry,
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
