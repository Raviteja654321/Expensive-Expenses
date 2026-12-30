import { describe, expect, it } from "vitest";
import { parseSms, splitMessages } from "../shared/parser";
import { suggestCategoryName, merchantKey } from "../shared/categorize";

const cases: { name: string; sms: string; amount: number; currency: string | null; merchant: string | null }[] = [
  {
    name: "HDFC UPI (multi-line)",
    sms: "Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo SWIGGY\nOn 24/11/26\nRef 432112345678\nNot You?\nCall 18002586161/SMS BLOCK UPI to 7308080808",
    amount: 250, currency: "INR", merchant: "Swiggy",
  },
  {
    name: "HDFC credit card",
    sms: "Spent Rs.1,299.00 On HDFC Bank Card 1234 At AMAZON PAY INDIA On 2026-11-24:18:30:12.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 1234 to 7308080808",
    amount: 1299, currency: "INR", merchant: "Amazon Pay India",
  },
  {
    name: "ICICI credit card (balance after amount)",
    sms: "INR 450.00 spent using ICICI Bank Card XX1234 on 24-Nov-26 on ZOMATO LTD. Avl Limit: INR 1,23,456.00. If not you, call 1800 2662/SMS BLOCK 1234 to 9215676766",
    amount: 450, currency: "INR", merchant: "Zomato Ltd",
  },
  {
    name: "ICICI credit card without a date",
    sms: "INR 1,200.00 spent using ICICI Bank Card XX1234 on PVR INOX LTD. Avl Limit: INR 1,23,456.00. Ref 123456789012",
    amount: 1200, currency: "INR", merchant: "PVR Inox Ltd",
  },
  {
    name: "HDFC credit card (Nov 2026 format)",
    sms: "Spent Rs.384 On HDFC Bank Card 2942 At ZEPTO MARKETPLACE PRIV On 2026-11-28:16:03:57.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808",
    amount: 384, currency: "INR", merchant: "Zepto Marketplace Priv",
  },
  {
    name: "HDFC UPI alert email (merchant name after the VPA)",
    sms: "Dear Customer, Rs.20.00 has been debited from account **1234 to VPA paytmqr281005050101xyz@paytm CHAI POINT on 28-11-26. Your UPI transaction reference number is 432112345678. If you did not authorize this transaction, please report it immediately by calling 18002586161.",
    amount: 20, currency: "INR", merchant: "Chai Point",
  },
  {
    name: "HDFC UPI alert email (no name after the VPA)",
    sms: "Dear Customer, Rs.150.00 has been debited from account **1234 to VPA rahul.k@okaxis on 28-11-26. Your UPI transaction reference number is 432112345679.",
    amount: 150, currency: "INR", merchant: "Rahul K",
  },
  {
    name: "ICICI UPI",
    sms: "ICICI Bank Acct XX123 debited for Rs 120.00 on 24-Nov-26; UBER INDIA credited. UPI:432112345678. Call 18002662 for dispute. SMS BLOCK 123 to 9215676766",
    amount: 120, currency: "INR", merchant: "Uber India",
  },
  {
    name: "SBI UPI (no currency symbol)",
    sms: "Dear UPI user A/C X1234 debited by 75.0 on date 24Nov26 trf to RAPIDO Refno 432112345678. If not u? call 1800111109. -SBI",
    amount: 75, currency: null, merchant: "Rapido",
  },
  {
    name: "Axis UPI",
    sms: "INR 2000.00 debited\nA/c no. XX1234\n24-11-26, 18:30:12\nUPI/P2M/432112345678/PVR INOX LTD\nNot you? SMS BLOCKUPI Cust ID to 919951860002\nAxis Bank",
    amount: 2000, currency: "INR", merchant: "PVR Inox Ltd",
  },
  {
    name: "Kotak UPI to a person",
    sms: "Sent Rs.500.00 from Kotak Bank AC X1234 to rahul.k@okaxis on 24-11-26.UPI Ref 432112345678. Not you, https://kotak.com/fraud",
    amount: 500, currency: "INR", merchant: "Rahul K",
  },
  {
    name: "Generic 'towards'",
    sms: "Rs 340 debited from A/c XX1234 on 24-11-2026 towards BIGBASKET. Avl Bal Rs 10,000",
    amount: 340, currency: "INR", merchant: "Bigbasket",
  },
  {
    name: "Info: field",
    sms: "Your A/c XX1234 is debited with INR 150.00 on 24-11-26. Info: UPI-ZEPTO MARKETPLACE. Avl Bal INR 5000",
    amount: 150, currency: "INR", merchant: "Zepto Marketplace",
  },
  {
    name: "Balance mentioned first",
    sms: "Avl Bal Rs 9,850.00 after Rs 150.00 debited from A/c XX1234 to BLINKIT on 24-11-26",
    amount: 150, currency: "INR", merchant: "Blinkit",
  },
  {
    name: "Chase",
    sms: "Chase: You made a $45.67 transaction with STARBUCKS STORE 123 on Nov 24, 2026 at 6:30 PM ET.",
    amount: 45.67, currency: "USD", merchant: "Starbucks Store 123",
  },
  {
    name: "Bank of America",
    sms: "Bank of America: A $12.50 purchase at TRADER JOE'S was made on your card ending in 1234.",
    amount: 12.5, currency: "USD", merchant: "Trader Joe's",
  },
  {
    name: "Amex",
    sms: "American Express: A charge of $89.00 at UBER EATS was made on your Card ending in 1234.",
    amount: 89, currency: "USD", merchant: "Uber Eats",
  },
  {
    name: "₹ symbol",
    sms: "₹1,250 paid to Netflix via UPI from your account ending 4321.",
    amount: 1250, currency: "INR", merchant: "Netflix",
  },
];

describe("parseSms — spends", () => {
  for (const c of cases) {
    it(c.name, () => {
      const p = parseSms(c.sms);
      expect(p.isTransaction).toBe(true);
      expect(p.direction).toBe("debit");
      expect(p.amount).toBe(c.amount);
      expect(p.currency).toBe(c.currency);
      expect(p.merchant).toBe(c.merchant);
    });
  }
});

describe("parseSms — things that are not spends", () => {
  it("ignores the HDFC card OTP that comes before the spend SMS", () => {
    const p = parseSms("OTP is 305276 for txn of INR 384.00 at ZEPTO MARKE on HDFC Bank card ending 2942. Valid till  04:06. Do not share OTP for security reasons");
    expect(p.isTransaction).toBe(false);
  });
  it("ignores HDFC's notice about stopping small UPI SMS", () => {
    expect(parseSms("Update! From 1 Jan 2027, HDFC Bank will stop UPI SMS alerts up to Rs.500. All UPI email alerts continue. Update email: https://1.hdfc.bank.in/HDFCBK/a/aQcuG").isTransaction).toBe(false);
  });
  it("ignores OTPs", () => {
    const p = parseSms("123456 is your OTP for txn of Rs 500.00 at AMAZON. Valid for 10 mins. Do not share.");
    expect(p.isTransaction).toBe(false);
    expect(p.reason).toMatch(/OTP/);
  });
  it("keeps a debit alert that merely warns about OTPs", () => {
    const p = parseSms("Rs 99 debited from A/c XX1234 to SPOTIFY on 24-11-26. Never share your OTP with anyone.");
    expect(p.isTransaction).toBe(true);
    expect(p.merchant).toBe("Spotify");
  });
  it("ignores credits", () => {
    const p = parseSms("Rs 5000.00 credited to your A/c XX1234 by NEFT from ACME CORP. Avl Bal Rs 15000");
    expect(p.isTransaction).toBe(false);
    expect(p.direction).toBe("credit");
  });
  it("ignores reminders", () => {
    const p = parseSms("Rs 199 will be debited on 01-Dec-26 for your Netflix subscription.");
    expect(p.isTransaction).toBe(false);
  });
  it("ignores UPI collect requests", () => {
    const p = parseSms("rahul@okaxis has requested money from you. Amount Rs 300.00. Pay via your UPI app.");
    expect(p.isTransaction).toBe(false);
  });
  it("ignores chit-chat without an amount", () => {
    expect(parseSms("See you at 7 for dinner?").isTransaction).toBe(false);
  });
  it("does not treat 'Mrs' or 'hrs' as rupees", () => {
    expect(parseSms("Meeting in 2 hrs 30 mins, Mrs 5 will join").isTransaction).toBe(false);
  });
});

describe("splitMessages", () => {
  it("splits on blank lines and keeps multi-line messages together", () => {
    const out = splitMessages("Sent Rs.1\nTo A\n\n\nSpent Rs.2 at B\n  \nINR 3 debited");
    expect(out).toEqual(["Sent Rs.1\nTo A", "Spent Rs.2 at B", "INR 3 debited"]);
  });
});

describe("suggestCategoryName", () => {
  it.each([
    ["Swiggy", "Food"],
    ["Uber Eats", "Food"],
    ["Uber India", "Transport"],
    ["Amazon Pay India", "Shopping"],
    ["Netflix", "Entertainment"],
    ["PVR Inox Ltd", "Entertainment"],
    ["Bigbasket", "Groceries"],
    ["Makemytrip", "Travel"],
    ["Coca Cola Store", null],
    ["Rahul K", null],
  ])("%s → %s", (merchant, expected) => {
    expect(suggestCategoryName(merchant)).toBe(expected);
  });
  it("merchantKey ignores store numbers and punctuation", () => {
    expect(merchantKey("STARBUCKS STORE 123")).toBe(merchantKey("Starbucks Store #456"));
  });
});

import { extractDate } from "../shared/parser";

describe("extractDate", () => {
  it.each([
    ["Spent Rs.1,299.00 On HDFC Bank Card 1234 At AMAZON On 2026-11-24:18:30:12.Not You?", "INR", { y: 2026, m: 11, d: 24, hh: 18, mm: 30 }],
    ["INR 450.00 spent using ICICI Bank Card XX1234 on 24-Nov-26 on ZOMATO LTD.", "INR", { y: 2026, m: 11, d: 24, hh: null, mm: null }],
    ["A/C X1234 debited by 75.0 on date 24Nov26 trf to RAPIDO Refno 4321", null, { y: 2026, m: 11, d: 24, hh: null, mm: null }],
    ["INR 2000.00 debited\nA/c no. XX1234\n24-11-26, 18:30:12\nUPI/P2M/4321/PVR", "INR", { y: 2026, m: 11, d: 24, hh: 18, mm: 30 }],
    ["Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo SWIGGY\nOn 03/11/26\nRef 4321", "INR", { y: 2026, m: 11, d: 3, hh: null, mm: null }],
    ["Chase: You made a $45.67 transaction with STARBUCKS on Nov 24, 2026 at 6:30 PM ET.", "USD", { y: 2026, m: 11, d: 24, hh: 18, mm: 30 }],
    ["Card ending 1234 charged $12.00 on 11/03/2026 at TARGET", "USD", { y: 2026, m: 11, d: 3, hh: null, mm: null }],
  ])("%s", (sms, cur, expected) => {
    expect(extractDate(sms, cur, 2026)).toEqual(expected);
  });
  it("returns null when there is no date", () => {
    expect(extractDate("Rs 99 debited to SPOTIFY. Call 18002586161", "INR", 2026)).toBeNull();
  });
});

import { cardKey, extractCard, parseCardPayment } from "../shared/parser";

// The exact HDFC messages from the screenshots (Dec 2026).
const HDFC_CARD = [
  ["Spent Rs.892 On HDFC Bank Card 2942 At ..NAGARJUNA ANDHRA_ On 2026-12-05:15:37:57.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 892, "Nagarjuna Andhra"],
  ["Spent Rs.400 On HDFC Bank Card 2942 At ..FOR SREE VENKATE_ On 2026-12-05:16:19:19.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 400, "For Sree Venkate"],
  ["Spent Rs.6200 On HDFC Bank Card 2942 At ..JEWEL_ On 2026-12-05:19:30:42.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 6200, "Jewel"],
  ["Spent Rs.899 On HDFC Bank Card 2942 At PANTALOONS FASHION On 2026-12-05:20:38:35.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 899, "Pantaloons Fashion"],
  ["Spent Rs.642.84 On HDFC Bank Card 2942 At ZOMATO CYBS On 2026-12-05:21:37:12.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 642.84, "Zomato Cybs"],
  ["Spent Rs.238 On HDFC Bank Card 2942 At Swiggy Instamart On 2026-12-05:21:43:20.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2942 to 7308080808", 238, "Swiggy Instamart"],
] as const;

describe("HDFC credit card SMS (Dec 2026 screenshots)", () => {
  it.each(HDFC_CARD)("%s", (sms, amount, merchant) => {
    const p = parseSms(sms);
    expect(p.isTransaction).toBe(true);
    expect(p.amount).toBe(amount);
    expect(p.merchant).toBe(merchant);
    expect(p.card).toEqual({ bank: "HDFC", last4: "2942" });
  });

  it("reads the bill payment as a card payment, not an expense", () => {
    const sms = "DEAR HDFCBANK CARDMEMBER, PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 6-12-2026.YOUR AVAILABLE LIMIT IS RS. 541000.00";
    expect(parseSms(sms).isTransaction).toBe(false);
    const pay = parseCardPayment(sms)!;
    expect(pay.amount).toBe(48150.54);
    expect(cardKey(pay.card)).toBe("HDFC 2942");
    expect(pay.date).toEqual({ y: 2026, m: 12, d: 6, hh: null, mm: null });
  });

  it("does not treat spends, OTPs, due reminders or UPI debits as card payments", () => {
    expect(parseCardPayment(HDFC_CARD[0][0])).toBeNull();
    expect(parseCardPayment("OTP is 191747 for txn of INR 642.84 at ZOMATO CYBS on HDFC Bank card ending 2942. Valid till 09:39.")).toBeNull();
    expect(parseCardPayment("Your HDFC Bank Credit Card ending 2942 statement: Total due Rs.48150.54, minimum due Rs.2400, due by 25-12-2026")).toBeNull();
    expect(extractCard("Rs 340 debited from A/c XX1234 on 24-11-2026 towards BIGBASKET")).toBeNull();
    expect(extractCard("Rs 340 spent on HDFC Bank Debit Card XX5678 at BIGBASKET")).toBeNull();
  });

  it.each([
    ["INR 450.00 spent using ICICI Bank Card XX1234 on 24-Nov-26 on ZOMATO LTD.", "ICICI 1234"],
    ["American Express: A charge of $89.00 at UBER EATS was made on your Card ending in 1004.", "AMEX 1004"],
    ["Chase: You made a $6.45 transaction with STARBUCKS on card ending 4421", "Card 4421"],
  ])("finds the card in %s", (sms, key) => {
    expect(cardKey(extractCard(sms)!)).toBe(key);
  });
});

describe("more bank formats (none of them say 'spent')", () => {
  it.each([
    ["HDFC card over UPI", "Txn Rs.384.00 On HDFC Bank Card 2942 At ZEPTO MARKETPLACE by UPI 634512349999 On 15-12 Not You? Call 18002586161", 384, "Zepto Marketplace", "HDFC 2942"],
    ["UPI info with a reference number", "Your A/C XXXXX1234 is debited by INR 250.00 on 15/12/26 18:30. New Bal :INR 1000.00. Info: UPI/634512345678/SWIGGY", 250, "Swiggy", null],
    ["Axis card", "Spent INR 1249 Axis Bank Card no. XX1234 15-12-26 18:30:12 IST AMAZON Avl Limit: INR 98751", 1249, "Amazon", "AXIS 1234"],
    ["card e-mandate", "Your HDFC Bank Credit Card ending 2942 has been charged Rs.649.00 for NETFLIX via E-Mandate on 15-12-2026. Ref 634512345678", 649, "Netflix", "HDFC 2942"],
    ["Bank of Baroda Dr./Cr.", "Rs.180.00 Dr. from A/C XXXXXX1234 and Cr. to swiggy@axisbank. Ref:634512345678. AvlBal:Rs5000.00(2026:12:15 18:30:12). Not you? Call 18005700-BOB", 180, "Swiggy", null],
    ["OneCard", "Rs.450 spent at ZOMATO on your OneCard credit card ending XX1234. Avl limit Rs 50,000", 450, "Zomato", "ONECARD 1234"],
    ["Canara POS", "Rs 450.00 debited from A/c XX1234 on 15-DEC-26 for POS/DMART AVENUE/MUMBAI. Avl Bal Rs 8,000.00 -Canara Bank", 450, "Dmart Avenue", null],
    ["IndusInd 'Rs:'", "A/c *1234 Debited for Rs:560.00 on 15-12-2026 18:30:12 by Mob Bk ref no 634566667777 Avl Bal Rs:5,000.00. If not you, Call 1800-180-1235 -IndusInd Bank", 560, null, null],
    ["Kotak 'thank you for using'", "Thank you for using your Kotak Credit Card XX9999 for Rs. 2500 at RELIANCE DIGITAL on 15-Dec-2026", 2500, "Reliance Digital", "KOTAK 9999"],
    ["SBI ATM", "Rs.500.00 withdrawn from A/c XX5678 at ATM on 15-12-26. Avl Bal Rs 12,340.50 -SBI", 500, "ATM", null],
  ])("%s", (_name, sms, amount, merchant, card) => {
    const p = parseSms(sms);
    expect(p.isTransaction).toBe(true);
    expect(p.amount).toBe(amount);
    expect(p.merchant).toBe(merchant);
    expect(p.card ? cardKey(p.card) : null).toBe(card);
  });

  it("still treats chats that mention a bank-ish name as chats", () => {
    expect(parseSms("Hey Bob, I paid Rs 500 for the cab, send me your half").isTransaction).toBe(false);
    expect(parseSms("Get street cred, join our gym for just Rs 999/month! Offer valid till Sunday").isTransaction).toBe(false);
  });
});
