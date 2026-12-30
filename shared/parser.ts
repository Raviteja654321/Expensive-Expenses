import type { Direction } from "./types";

export interface CardRef {
  bank: string | null;
  last4: string;
}

export interface ParsedSms {
  /** The card a spend was made with, when the SMS names one (credit cards only). */
  card?: CardRef | null;
  /** false when the message is clearly not a spend (OTP, credit, reminder, no amount). */
  isTransaction: boolean;
  /** Why the message was skipped, when isTransaction is false. */
  reason?: string;
  amount: number | null;
  currency: string | null;
  merchant: string | null;
  direction: Direction;
}

const DEBIT_RE =
  /\b(debited|debit(?:ed)? (?:of|for|by|with)|spent|sent|paid|charged|withdrawn|withdrawal|purchase[d]?|deducted|transaction of|txn of|txn (?:rs\.?|inr)|made a|charge of|used (?:for|at))\b/i;
// Past-tense words that only appear once money has actually left the account.
const STRONG_DEBIT_RE = /\b(debited|spent|sent|paid|charged|withdrawn|deducted)\b/i;
const CREDIT_RE = /\b(credited|received|deposited|refund(?:ed)?|reversed|reversal|cashback)\b/i;
const OTP_RE = /\b(otp|one[\s-]?time[\s-]?pass(?:word|code)?|verification code|security code)\b/i;
const REMINDER_RE =
  /\b(will be (?:debited|charged|deducted|auto[\s-]?debited)|is due|due (?:on|by|date)|requested (?:money|rs|inr|₹)|has requested|payment request|collect request|mandate (?:created|registered))\b/i;

// Service announcements ("will stop UPI SMS alerts up to Rs.500", "limit will change to ...").
const NOTICE_RE = /\b(will (?:stop|start|discontinue|change|be (?:changed|revised|updated))|alerts? (?:up ?to|below|above|for amounts?)|update (?:your )?email|terms and conditions)\b/i;

// Signs that a text comes from a bank, card or payment app rather than a person.
const BANK_SIGNAL_RE =
  /\b(a\/c|acct|account|card|upi|vpa|imps|neft|rtgs|nach|txn|transaction|debited|credited|withdrawn|avl|avbl|bal|balance|bank|wallet|utr|ref(?:erence)?\.?\s*(?:no|id|num(?:ber)?)\b|hdfc|icici|sbi|axis|kotak|amex|american express|hsbc|citi|idfc|rbl|indusind|yes bank|federal|baroda|pnb|canara|idbi|iob|uco|dbs|bandhan|equitas|ujjivan|au bank|onecard|slice|jupiter|fi money|paytm|phonepe|gpay|google pay|amazon ?pay|mobikwik|freecharge|bhim|cred|simpl|lazypay)\b/i;
const MASKED_NUMBER_RE = /(?:[x*•]{2,}\s?\d{3,6}\b|\bending\s+(?:in\s+|with\s+)?\d{3,6}\b)/i;
// A UPI ID ("rahul@okaxis"; an email address has a dot after the @) or a reference number ("Ref 4521").
const UPI_OR_REF_RE = /(?:[\w.\-]{2,}@[a-z]{2,}\b(?![.\w])|\bref\.?\s*(?:no\.?|#|:)?\s*\d)/i;
// Ads and offers quote amounts, but no money moved.
const PROMO_RE =
  /\b(offers?|discount|coupon|promo(?:code)?|cashback of|flat\s+\d+\s?%|\d+\s?%\s*off|win|winners?|apply now|pre-?approved|eligible|loan offer|instant (?:loan|credit)|limit (?:upgrade|enhancement|increase)|shop now|buy now|hurry|valid (?:till|until|up ?to)|t&c|click here|download (?:the )?app)\b/i;

/** True when a message reads like an alert from a bank, card or payment app (not a chat from a person). */
export function looksLikeBankMessage(text: string): boolean {
  return BANK_SIGNAL_RE.test(text) || MASKED_NUMBER_RE.test(text) || UPI_OR_REF_RE.test(text);
}

// Currency token, not glued to a preceding letter (so "hrs"/"Mrs" never count).
const CUR = String.raw`(?<![a-z0-9])(₹|rs\.?|inr|usd|us\$|\$|eur|€|£|gbp|aed|sgd|cad|aud)`;
// 1,23,456.00 | 1,234.56 | 1234 | 12.5
const AMT = String.raw`([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)`;
const CUR_AMT_RE = new RegExp(`${CUR}\\s*:?\\s*${AMT}`, "gi"); // "Rs 250", "Rs.250", "Rs:560"
const BALANCE_BEFORE_RE = /(bal|balance|limit|avl|avbl|available|outstanding|total due|min(?:imum)? due)[^a-z0-9]{0,4}(?:is|of|:)?[^a-z0-9]{0,3}$/i;
const VERB_AMT_RE = new RegExp(
  String.raw`\b(?:debited|spent|paid|sent|charged|withdrawn|deducted)\s+(?:by|for|with|of)?\s*(?:an?\s+amount\s+of\s+)?${AMT}\b`,
  "i",
);

function currencyCode(token: string): string {
  const t = token.toLowerCase().replace(/\.$/, "");
  if (t === "₹" || t === "rs" || t === "inr") return "INR";
  if (t === "$" || t === "usd" || t === "us$") return "USD";
  if (t === "€" || t === "eur") return "EUR";
  if (t === "£" || t === "gbp") return "GBP";
  return t.toUpperCase();
}

function toNumber(s: string): number {
  return Number(s.replace(/,/g, ""));
}

export function extractAmount(text: string): { amount: number; currency: string | null } | null {
  for (const m of text.matchAll(CUR_AMT_RE)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (BALANCE_BEFORE_RE.test(before)) continue;
    const n = toNumber(m[2]);
    if (!Number.isFinite(n) || n <= 0) continue;
    return { amount: n, currency: currencyCode(m[1]) };
  }
  const v = VERB_AMT_RE.exec(text);
  if (v) {
    const n = toNumber(v[1]);
    if (Number.isFinite(n) && n > 0) return { amount: n, currency: null };
  }
  return null;
}

// Ordered from most specific to most generic. Group 1 is the merchant.
const MERCHANT_PATTERNS: RegExp[] = [
  /UPI\/P2[MA]\/\d+\/([^\n\/]+?)(?:\/|\n|$)/gi, // Axis: UPI/P2M/4321/PVR INOX LTD
  /\b(?:pos|ecom)[\/\-]\s*([a-z][^\/\n.]*?)\s*(?:\/|\.\s|\.$|\n|$)/gi, // Canara: "for POS/DMART AVENUE/MUMBAI"
  /\bto\s+vpa\s+\S+@\S+\s+(?!on\b)(.+?)\s+on\s/gi, // HDFC UPI email: "to VPA x@ybl SHOP NAME on 28-11-26"
  /\binfo\s*[:\-]\s*(?:upi[\/\-])?(?:p2[ma][\/\-]\d+[\/\-])?([^\n]+?)(?:\.\s|\.$|\s+avl\b|\s+avbl\b|\s*\n|$)/gi,
  /\btransaction with\s+(.+?)\s+on\s/gi, // Chase
  /\bon\s+\d{1,2}[-\/ ]?[a-z]{3}[-\/ ]?\d{2,4}\s+(?:on|at)\s+(.+?)(?:\.\s|\.$|\s+avl\b|\n|$)/gi, // ICICI card
  /\bcard\s+(?:no\.?\s*)?[x*]*\d{3,4}\s+(?:on|at)\s+(?!\d)(.+?)(?:\.\s|\.$|\s+avl\b|\s+on\b|\s+by\s+upi\b|\n|$)/gi, // "...Card XX1234 on MERCHANT."
  /\d{1,2}:\d{2}(?::\d{2})?\s+IST\s+([A-Za-z][^\n]*?)\s+avl\b/gi, // Axis card: "15-12-26 18:30:12 IST AMAZON Avl Limit"
  /;\s*(.+?)\s+credited\b/gi, // ICICI UPI: "; UBER INDIA credited"
  /\btrf to\s+(.+?)\s+(?:ref(?:no)?\b|on\b|upi\b)/gi, // SBI
  /\bat\s+(.+?)(?:\s+on\s|\s+on$|\s+was\b|\s+using\b|\s+via\b|\s+by\s+upi\b|\s+for\b|\.\s|\.$|,|\n|$)/gi,
  /\bto\s+(?:vpa\s+)?(.+?)(?:\s+on\b|\s+ref\b|\s+upi\b|\s+via\b|\s+using\b|\s+from\b|\s*\(|\.\s|\.$|,|\n|$)/gi,
  /\btowards\s+(.+?)(?:\.\s|\.$|\s+avl\b|\s+on\b|,|\n|$)/gi,
  /\bfor\s+([A-Za-z][^\n.,]*?)\s+(?:via|using)\b/gi, // e-mandate: "charged Rs.649 for NETFLIX via E-Mandate"
];

const BAD_START_RE =
  /^(your|the|a\/c|ac\b|acct|account|card|bank|you\b|rs\b|inr\b|by\b|ref\b|block|dispute|customer|cust|beneficiary|self\b|sms\b|call\b|https?:)/i;

const KEEP_UPPER = new Set(["ltd", "pvt", "llp", "inc", "co"]);
const ACRONYMS = new Set(["atm", "upi", "emi", "irctc", "lic"]);

function titleCase(s: string): string {
  if (/[a-z]/.test(s)) return s; // already mixed case: keep as written
  return s
    .split(/(\s+)/)
    .map((w) => {
      const lw = w.toLowerCase();
      if (KEEP_UPPER.has(lw.replace(/\.$/, ""))) return lw.charAt(0).toUpperCase() + lw.slice(1);
      if (ACRONYMS.has(lw)) return w.toUpperCase();
      // Short words without vowels are usually acronyms (KFC, PVR, BMS).
      if (w.length <= 3 && !/[aeiou]/i.test(w)) return w;
      return lw.charAt(0).toUpperCase() + lw.slice(1);
    })
    .join("");
}

export function cleanMerchant(raw: string): string | null {
  let s = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(vpa|upi|m\/s\.?)[\s:\-\/]+/i, "")
    .replace(/^(upi|imps|neft|pos|ecom)[\-\/]/i, "")
    // A reference number in front of the name: "634512345678/SWIGGY" → "SWIGGY"
    .replace(/^\d{6,}[\-\/]\s*/, "")
    .replace(/[\s.,;:\-*]+$/, "")
    // Card terminals pad names with dots/underscores: "..NAGARJUNA ANDHRA_" → "NAGARJUNA ANDHRA"
    .replace(/^[^a-z0-9]+/i, "")
    .replace(/[^a-z0-9)'’]+$/i, "")
    .replace(/_+/g, " ")
    .trim();
  if (s.includes("@")) {
    // UPI handle like rahul.k@okaxis → "Rahul K"; long machine handles stay as-is.
    const local = s.split("@")[0];
    const letters = local.replace(/[^a-z]/gi, "");
    if (letters.length >= 3 && local.length <= 20 && letters.length >= local.length * 0.6) {
      s = local
        .replace(/[._\-]+/g, " ")
        .replace(/\d+/g, " ")
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }
  if (s.length < 2) return null;
  if (!/[a-z]/i.test(s)) return null;
  if (/^\d[\d\s:.\-\/]*(am|pm)?$/i.test(s)) return null;
  if (/^\d{1,2}[:.]\d{2}/.test(s)) return null; // a time, e.g. "6:30 PM"
  if (BAD_START_RE.test(s)) return null;
  if (s.length > 60) s = s.slice(0, 60).trim();
  return titleCase(s);
}

export function extractMerchant(text: string): string | null {
  for (const re of MERCHANT_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const cleaned = cleanMerchant(m[1] ?? "");
      if (cleaned) return cleaned;
    }
  }
  return null;
}

export function detectDirection(text: string): Direction {
  if (DEBIT_RE.test(text)) return "debit";
  if (CREDIT_RE.test(text)) return "credit";
  return "unknown";
}

export function parseSms(input: string): ParsedSms {
  const text = (input ?? "").replace(/\r\n?/g, "\n").trim();
  const direction = detectDirection(text);
  const base = { amount: null, currency: null, merchant: null, direction } as ParsedSms;

  if (!text) return { ...base, isTransaction: false, reason: "empty message" };
  if (OTP_RE.test(text) && !STRONG_DEBIT_RE.test(text)) {
    return { ...base, isTransaction: false, reason: "looks like an OTP" };
  }
  if (NOTICE_RE.test(text) && direction !== "debit") {
    return { ...base, isTransaction: false, reason: "looks like a notice from the bank, not a payment" };
  }
  if (REMINDER_RE.test(text)) {
    return { ...base, isTransaction: false, reason: "looks like a reminder or request, not a payment" };
  }

  const amt = extractAmount(text);
  if (!amt) return { ...base, isTransaction: false, reason: "no amount found" };
  const strong = STRONG_DEBIT_RE.test(text);
  if (!strong && PROMO_RE.test(text)) {
    return { ...base, amount: amt.amount, currency: amt.currency, isTransaction: false, reason: "looks like an offer or ad, not a payment" };
  }
  if (!looksLikeBankMessage(text)) {
    return { ...base, amount: amt.amount, currency: amt.currency, isTransaction: false, reason: "looks like a chat message, not a bank alert" };
  }

  const merchant = extractMerchant(text);
  const result: ParsedSms = {
    // "Thank you for using your Kotak Credit Card XX9999 for Rs. 2500" has no debit word but is still a card spend.
    card: direction !== "credit" ? extractCard(text) : null,
    isTransaction: direction !== "credit",
    amount: amt.amount,
    currency: amt.currency,
    merchant,
    direction,
  };
  if (direction === "credit") result.reason = "money received, not spent";
  return result;
}

/**
 * Split pasted text that may contain several messages.
 * Messages are separated by one or more blank lines.
 */
export function splitMessages(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface SmsDate {
  y: number;
  m: number; // 1-12
  d: number;
  hh: number | null;
  mm: number | null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?`;
const ISO_DATE_RE = /\b(20\d{2})-(\d{1,2})-(\d{1,2})(?:[ T:,]+(\d{1,2}):(\d{2})(?::\d{2})?)?/;
const MON_D_Y_RE = new RegExp(String.raw`\b${MON}\s+(\d{1,2}),?\s+(20\d{2})\b`, "i");
const D_MON_Y_RE = new RegExp(String.raw`\b(\d{1,2})[-\s]?${MON}(?:[-\s,]?(\d{4}|\d{2}))?(?![a-z0-9])`, "i");
const NUMERIC_RE = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})\b/;
const TIME_RE = /\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/i;

const year = (s: string | undefined, fallback: number) => (!s ? fallback : s.length === 2 ? 2000 + Number(s) : Number(s));
const monthIndex = (s: string) => MONTHS.indexOf(s.toLowerCase().slice(0, 3)) + 1;

function timeAfter(text: string, from: number): { hh: number; mm: number } | null {
  const t = TIME_RE.exec(text.slice(from, from + 40));
  if (!t) return null;
  let hh = Number(t[1]);
  const mm = Number(t[2]);
  const ap = t[3]?.toLowerCase();
  if (ap === "pm" && hh < 12) hh += 12;
  if (ap === "am" && hh === 12) hh = 0;
  return hh < 24 && mm < 60 ? { hh, mm } : null;
}

/**
 * Finds the transaction date printed in a bank SMS, if any.
 * Numeric dates are read day-first (Indian banks) unless the amount is in USD.
 */
export function extractDate(text: string, currency: string | null, thisYear = new Date().getFullYear()): SmsDate | null {
  const ok = (y: number, m: number, d: number) => y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31;
  const build = (y: number, m: number, d: number, at: number, own?: { hh: number; mm: number } | null): SmsDate | null => {
    if (!ok(y, m, d)) return null;
    const t = own ?? timeAfter(text, at);
    return { y, m, d, hh: t?.hh ?? null, mm: t?.mm ?? null };
  };

  let r = ISO_DATE_RE.exec(text);
  if (r) {
    const own = r[4] != null ? { hh: Number(r[4]), mm: Number(r[5]) } : null;
    const res = build(Number(r[1]), Number(r[2]), Number(r[3]), r.index + r[0].length, own);
    if (res) return res;
  }
  r = MON_D_Y_RE.exec(text);
  if (r) {
    const res = build(Number(r[3]), monthIndex(r[1]), Number(r[2]), r.index + r[0].length);
    if (res) return res;
  }
  r = D_MON_Y_RE.exec(text);
  if (r) {
    const res = build(year(r[3], thisYear), monthIndex(r[2]), Number(r[1]), r.index + r[0].length);
    if (res) return res;
  }
  r = NUMERIC_RE.exec(text);
  if (r) {
    const a = Number(r[1]);
    const b = Number(r[2]);
    const [d, m] = currency === "USD" ? [b, a] : [a, b];
    const res = build(year(r[3], thisYear), m, d, r.index + r[0].length);
    if (res) return res;
  }
  return null;
}

// ---------- cards ----------

const BANK_RE =
  /\b(HDFC|ICICI|SBI|AXIS|KOTAK|AMEX|AMERICAN EXPRESS|HSBC|CITI|IDFC|YES|RBL|INDUSIND|BOB|STANDARD CHARTERED|ONECARD|FEDERAL|AU)(?=\s*bank|\b)/i;

/** "HDFC Bank Card 2942", "Card XX1234", "card ending in 1004", "CREDIT CARD ENDING WITH 2942". Debit cards are skipped. */
export function extractCard(text: string): CardRef | null {
  if (/\bdebit\s+card\b/i.test(text)) return null;
  const m = /\bcard\b[^0-9\n]{0,22}?[x*]*(\d{4})\b/i.exec(text);
  if (!m) return null;
  const b = BANK_RE.exec(text);
  let bank = b ? b[1].toUpperCase() : null;
  if (bank === "AMERICAN EXPRESS") bank = "AMEX";
  return { bank, last4: m[1] };
}

export const cardKey = (c: CardRef) => (c.bank ? `${c.bank} ${c.last4}` : `Card ${c.last4}`);

export interface ParsedCardPayment {
  amount: number;
  card: CardRef;
  date: SmsDate | null;
}

/** A credit-card bill payment: "PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942 ON 6-12-2026". */
export function parseCardPayment(input: string): ParsedCardPayment | null {
  const text = (input ?? "").replace(/\s+/g, " ").trim();
  if (!/credit\s*card|cardmember/i.test(text)) return null;
  if (
    !/\bpayment\b.{0,40}?\breceived\b|\breceived\b.{0,20}?\bpayment\b|\bthank you for (?:your |the )?payment\b|\bpayment\b.{0,30}?\b(?:credited|successful)\b/i.test(text)
  ) {
    return null;
  }
  if (/\b(will be|is due|due (?:on|by|date)|minimum (?:amount )?due|total (?:amount )?due)\b/i.test(text)) return null;
  const amt = extractAmount(text);
  const card = extractCard(text);
  if (!amt || !card) return null;
  return { amount: amt.amount, card, date: extractDate(text, amt.currency) };
}
