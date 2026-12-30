/**
 * Pure state transitions for the app's data. Everything here is synchronous and
 * DOM-free so it can be unit-tested; the React store just calls these.
 */
import { DEFAULT_CATEGORIES, merchantKey, suggestCategoryName } from "../../../shared/categorize";
import { cardKey, extractAmount, extractCard, extractDate, extractMerchant, looksLikeBankMessage, parseCardPayment, parseSms, splitMessages, type CardRef } from "../../../shared/parser";
import type { AppData, Card, CardPayment, Category, ColorKey, LogEntry, Profile, QuietKind, ReviewInput, Transaction, TxnSource } from "../../../shared/types";
import { round2 } from "./format";
import { catsOf, PAY_METHODS } from "./cats";

const g = globalThis as { crypto?: { randomUUID?: () => string } };
export const uid = () => g.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Small, fast, non-cryptographic hash (cyrb53) used only to spot duplicate SMS. */
export function hashText(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function emptyData(): AppData {
  return { version: 1, profile: null, categories: [], transactions: [], rules: {}, last_backup_at: null };
}

export function createProfile(data: AppData, p: { name: string; currency: string }, now = new Date()): AppData {
  const profile: Profile = { name: p.name.trim().slice(0, 40), currency: p.currency, theme: "auto", created_at: now.toISOString() };
  const categories: Category[] = data.categories.length
    ? data.categories
    : DEFAULT_CATEGORIES.map((c, i) => ({ id: uid(), name: c.name, emoji: c.emoji, color: c.color, budget: null, sort: i }));
  return { ...data, profile, categories };
}

// ---------- importing messages ----------

export interface IngestEntry {
  text: string;
  /** Exact arrival time, when the iPhone Shortcut supplied one (ISO 8601 with time zone). */
  at?: string | null;
}

export interface IngestResult {
  text: string;
  status: "queued" | "duplicate" | "ignored" | "card-payment";
  reason?: string;
  /** Skipped without keeping the text in the log: personal chats, OTPs, ads. */
  quiet?: QuietKind;
  txn?: Transaction;
  payment?: CardPayment;
}

export type { QuietKind };

/** Most messages one hand-off reads (the newest ones, if the inbox file has more). */
export const MAX_PER_RUN = 5000;

/**
 * With "read every message", most texts are chats, OTPs and ads. They're skipped
 * without keeping their text, and counted in one summary line instead.
 */
function quietKind(text: string, reason: string): QuietKind | null {
  if (reason === "looks like an OTP") return "otp";
  if (reason === "looks like an offer or ad, not a payment") return "promo";
  if (reason === "empty message") return "personal";
  if (reason === "no amount found" && !looksLikeBankMessage(text)) return "personal";
  return null;
}

const QUIET_LABEL: Record<QuietKind, [string, string]> = {
  personal: ["personal message", "personal messages"],
  otp: ["OTP", "OTPs"],
  promo: ["offer/ad", "offers/ads"],
};

/** "168 personal messages, 12 OTPs" */
export function quietSummary(counts: Partial<Record<QuietKind, number>>): string {
  return (Object.keys(QUIET_LABEL) as QuietKind[])
    .filter((k) => counts[k])
    .map((k) => `${counts[k]} ${QUIET_LABEL[k][counts[k] === 1 ? 0 : 1]}`)
    .join(", ");
}

/** "1 bill payment · 4 already added · 168 personal messages, 12 OTPs skipped" */
export function arrivalSummary(results: IngestResult[]): string {
  const count = (f: (r: IngestResult) => boolean) => results.filter(f).length;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const quiet: Partial<Record<QuietKind, number>> = {};
  for (const r of results) if (r.quiet) quiet[r.quiet] = (quiet[r.quiet] ?? 0) + 1;
  const parts: string[] = [];
  const queued = count((r) => r.status === "queued");
  const pays = count((r) => r.status === "card-payment");
  const dups = count((r) => r.status === "duplicate");
  const other = count((r) => r.status === "ignored" && !r.quiet);
  if (queued) parts.push(`${queued} new`);
  if (pays) parts.push(plural(pays, "bill payment", "bill payments"));
  if (dups) parts.push(`${dups} already added`);
  const q = quietSummary(quiet);
  if (q) parts.push(`${q} skipped`);
  if (other) parts.push(plural(other, "other message skipped (not a spend)", "other messages skipped (not spends)"));
  return parts.join(" · ") || "nothing new";
}

/** The duplicate check's fingerprint of a message: spacing and letter case don't matter. */
export const messageHash = (text: string) => hashText(text.trim().replace(/\s+/g, " ").toLowerCase());

export interface CaptureCheck {
  /** every: chats reach the app too, so the iPhone passes on every message. some: only messages with a keyword arrive. none: no Shortcut runs yet. */
  verdict: "every" | "some" | "none";
  /** Shortcut runs in the period. */
  runs: number;
  /** Personal messages (chats) that reached the app and were skipped. */
  chats: number;
  days: number;
}

/**
 * Is the iPhone automation passing on every message, or only ones with a keyword like "spent"?
 * When it passes on everything, chats from people reach the app too (and are skipped), so their
 * count shows up on the "Skipped …" lines. No chats in two weeks of runs means a keyword filter.
 */
export function captureCheck(data: AppData, now = new Date(), days = 14): CaptureCheck {
  const since = now.getTime() - days * 86_400_000;
  let runs = 0;
  let chats = 0;
  for (const e of data.log ?? []) {
    if (Date.parse(e.at) < since) continue;
    if (e.outcome === "handoff") runs++;
    chats += e.skipped?.personal ?? 0;
  }
  return { verdict: !runs ? "none" : chats ? "every" : "some", runs, chats, days };
}

/** Hides one-time codes in log text: "OTP 482913" → "OTP ••••••". */
export const maskCodes = (text: string) => text.replace(/\b\d{4,8}\b/g, (m) => "•".repeat(m.length));

/**
 * How many handed-over messages were already in an earlier hand-off: their arrival time is
 * before the last time the Shortcut opened the app. Many of these mean the inbox file
 * isn't being emptied at the end of "Review Expenses".
 */
export function staleCount(data: AppData, entries: IngestEntry[]): number {
  const last = [...(data.log ?? [])].reverse().find((e) => e.outcome === "handoff")?.at;
  if (!last) return 0;
  const cutoff = Date.parse(last) - 2 * 60_000;
  return entries.filter((e) => e.at && Date.parse(e.at) < cutoff).length;
}

// ---------- diagnostics log ----------

const LOG_MAX = 1000;
const LOG_DAYS = 120;

/** Adds entries to the on-device log, keeping the newest 1,000 from the last 120 days. */
export function appendLog(data: AppData, entries: Omit<LogEntry, "id">[], now = new Date()): AppData {
  if (!entries.length) return data;
  const cutoff = now.getTime() - LOG_DAYS * 86_400_000;
  const log = [...(data.log ?? []), ...entries.map((e) => ({ id: uid(), ...e, text: e.text.slice(0, 600) }))]
    .filter((e) => Date.parse(e.at) >= cutoff)
    .slice(-LOG_MAX);
  return { ...data, log };
}

// ---------- cards ----------

/** Registers a card the first time it's seen in an SMS. */
export function ensureCard(data: AppData, ref: CardRef): { data: AppData; key: string } {
  const key = cardKey(ref);
  if ((data.cards ?? []).some((c) => c.key === key)) return { data, key };
  const card: Card = { key, bank: ref.bank, last4: ref.last4, name: `${ref.bank ? `${ref.bank} Bank ` : ""}Card ••${ref.last4}` };
  return { data: { ...data, cards: [...(data.cards ?? []), card] }, key };
}

export function addCardPayment(data: AppData, input: { card: string; amount: number; paid_at?: string; raw?: string; source?: TxnSource }, now = new Date()): AppData {
  const amount = round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError("Enter the amount you paid.");
  if (!(data.cards ?? []).some((c) => c.key === input.card)) throw new ValidationError("Unknown card.");
  const paid_at = input.paid_at && !Number.isNaN(Date.parse(input.paid_at)) ? new Date(input.paid_at).toISOString() : now.toISOString();
  const p: CardPayment = { id: uid(), hash: `pay:${uid()}`, card: input.card, amount, paid_at, raw: input.raw ?? "Added by you", source: input.source ?? "manual" };
  return { ...data, card_payments: [...(data.card_payments ?? []), p] };
}

export const deleteCardPayment = (data: AppData, id: string): AppData => ({ ...data, card_payments: (data.card_payments ?? []).filter((p) => p.id !== id) });

/** Removes a card, its payments, and the card tag from its expenses (they stay as normal expenses). */
export function removeCard(data: AppData, key: string): AppData {
  return {
    ...data,
    cards: (data.cards ?? []).filter((c) => c.key !== key),
    card_payments: (data.card_payments ?? []).filter((p) => p.card !== key),
    transactions: data.transactions.map((t) => (t.card === key ? { ...t, card: null, card_set_by_user: true } : t)),
  };
}

/** Puts expenses on a card (or takes them off with null), e.g. older spends imported without card info. */
export function setCard(data: AppData, ids: string[], card: string | null): AppData {
  if (card && !(data.cards ?? []).some((c) => c.key === card)) throw new ValidationError("Unknown card.");
  const set = new Set(ids);
  return { ...data, transactions: data.transactions.map((t) => (set.has(t.id) ? { ...t, card, card_set_by_user: true } : t)) };
}

const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\s*/;

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// Shortcuts' default "Current Date" text, e.g. "1 Dec 2026 at 2:32 PM", "01-Dec-2026 at 2:32 pm",
// "Dec 1, 2026 at 2:32 PM" or "1 December 2026 at 14:32".
const LOCAL_PREFIX_RE =
  /^(?:(\d{1,2})[\s-]([a-z]{3,9})\.?[\s-](\d{4})|([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4}))(?:,?\s+(?:at\s+)?(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\s*([ap])?\.?\s*m?\.?)?(?=\s|$)\s*/i;

/** Reads a leading Shortcuts-style local date (default format) as an ISO timestamp. */
function localPrefix(chunk: string): { at: string; rest: string } | null {
  const m = LOCAL_PREFIX_RE.exec(chunk);
  if (!m) return null;
  const day = Number(m[1] ?? m[5]);
  const month = MONTH_NAMES.indexOf((m[2] ?? m[4]).slice(0, 3).toLowerCase());
  const year = Number(m[3] ?? m[6]);
  if (month < 0 || day < 1 || day > 31) return null;
  let hh = m[7] != null ? Number(m[7]) : 12;
  const mm = m[8] != null ? Number(m[8]) : 0;
  const ap = m[9]?.toLowerCase();
  if (ap === "p" && hh < 12) hh += 12;
  if (ap === "a" && hh === 12) hh = 0;
  if (hh > 23 || mm > 59) return null;
  return { at: new Date(year, month, day, hh, mm).toISOString(), rest: chunk.slice(m[0].length) };
}

/**
 * Splits the text an iPhone Shortcut hands over. Entries are separated by lines
 * starting with "###", optionally followed by a timestamp: ISO 8601, or Shortcuts'
 * default date text. The message can be on the same line or the next one.
 * Without any "###", messages are separated by blank lines (handy for pasting).
 */
export function splitInbox(text: string): IngestEntry[] {
  const clean = text.replace(/\r\n?/g, "\n");
  if (!/^\s*###/m.test(clean)) return splitMessages(clean).map((t) => ({ text: t }));
  return clean
    .split(/^\s*###[ \t]*/m)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk): IngestEntry => {
      const m = ISO_PREFIX_RE.exec(chunk);
      if (m) return { text: chunk.slice(m[0].length).trim(), at: m[1] };
      const local = localPrefix(chunk);
      return local ? { text: local.rest.trim(), at: local.at } : { text: chunk };
    })
    .filter((e) => e.text);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Decodes Base64 (standard or URL-safe, any line breaks or stray spaces)
 * into a UTF-8 string, without relying on browser APIs.
 */
export function decodeBase64Utf8(input: string): string {
  const clean = input
    .replace(/%0[AD]|%20|\s/gi, "")
    .replace(/%2B/gi, "+")
    .replace(/%2F/gi, "/")
    .replace(/%3D/gi, "=")
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  let hex = "";
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new ValidationError("Not valid Base64.");
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      hex += "%" + ((value >> bits) & 0xff).toString(16).padStart(2, "0");
    }
  }
  return decodeURIComponent(hex);
}

/**
 * Reads the messages an iPhone Shortcut put in the link:
 * `#inbox64=` / `#add64=` (Base64, recommended) or `#inbox=` / `#add=` (URL-encoded),
 * also accepted as query parameters.
 */
export function readInboxFromUrl(hash: string, search = ""): string | null {
  const grab = (s: string) => {
    const m = /(?:^|[#?&])(inbox64|add64|inbox|add)=([\s\S]*)/.exec(s);
    if (!m) return null;
    let raw = m[2];
    const amp = raw.search(/&(?:inbox64|add64|inbox|add)=/);
    if (amp >= 0) raw = raw.slice(0, amp);
    if (m[1].endsWith("64")) {
      try {
        return decodeBase64Utf8(raw);
      } catch {
        return "";
      }
    }
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  };
  return grab(hash) ?? grab(search);
}

function receivedAt(entry: IngestEntry, text: string, currency: string | null, now: Date): string {
  if (entry.at) {
    const t = Date.parse(entry.at);
    if (!Number.isNaN(t) && t <= now.getTime() + 5 * 60_000) return new Date(t).toISOString();
  }
  const d = extractDate(text, currency, now.getFullYear());
  if (d) {
    const sameDay = d.y === now.getFullYear() && d.m === now.getMonth() + 1 && d.d === now.getDate();
    if (!(sameDay && d.hh == null)) {
      const local = new Date(d.y, d.m - 1, d.d, d.hh ?? 12, d.mm ?? 0);
      const age = now.getTime() - local.getTime();
      if (age >= -5 * 60_000 && age < 400 * 86_400_000) return local.toISOString();
    }
  }
  return now.toISOString();
}

/**
 * Card SMS print the exact time of the spend ("On 2026-12-05:20:38:35"), so card + amount + that minute
 * identifies a spend even if the same SMS arrives again with different spacing or a pasted copy.
 */
function cardFingerprint(text: string): string | null {
  const p = parseSms(text);
  if (!p.card || p.amount == null) return null;
  const d = extractDate(text, p.currency);
  if (!d || d.hh == null) return null;
  return `${cardKey(p.card)}|${round2(p.amount)}|${d.y}-${d.m}-${d.d} ${d.hh}:${d.mm}`;
}

function paymentFingerprint(card: string, amount: number, paidAt: string): string {
  const d = new Date(paidAt);
  return `${card}|${round2(amount)}|${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function ingestMessages(
  data: AppData,
  entries: IngestEntry[],
  source: TxnSource,
  now = new Date(),
): { data: AppData; results: IngestResult[] } {
  const currency = data.profile?.currency ?? "INR";
  const hashes = new Set([...data.transactions.map((t) => t.hash), ...(data.card_payments ?? []).map((p) => p.hash)]);
  const prints = new Set(data.transactions.filter((t) => t.card && t.raw).map((t) => cardFingerprint(t.raw)).filter((x): x is string => !!x));
  const payPrints = new Set((data.card_payments ?? []).map((p) => paymentFingerprint(p.card, p.amount, p.paid_at)));
  let next = data;
  const added: Transaction[] = [];
  const results: IngestResult[] = [];
  const log: Omit<LogEntry, "id">[] = [];
  const at = now.toISOString();

  const quiet: Partial<Record<QuietKind, number>> = {};
  let batch = entries;
  if (entries.length > MAX_PER_RUN) {
    // The inbox file is appended to, so the newest messages are at the end.
    batch = entries.slice(-MAX_PER_RUN);
    log.push({
      at,
      source,
      outcome: "error",
      reason: "too many messages in one go",
      text: `The inbox had ${entries.length} messages; read the newest ${MAX_PER_RUN}. Empty the inbox file after each run.`,
    });
  }

  for (const entry of batch) {
    const text = entry.text.trim();
    const preview = text.slice(0, 80);
    const hash = messageHash(text);

    // Credit-card bill payments are tracked on the card, not as expenses.
    const pay = parseCardPayment(text);
    if (pay) {
      if (hashes.has(hash)) {
        results.push({ text: preview, status: "duplicate", reason: "card payment already recorded" });
        log.push({ at, source, outcome: "duplicate", reason: "card payment already recorded", text, amount: pay.amount, card: cardKey(pay.card) });
        continue;
      }
      const r0 = cardKey(pay.card);
      const paid_at = receivedAt(entry, text, null, now);
      const pp = paymentFingerprint(r0, pay.amount, paid_at);
      if (payPrints.has(pp)) {
        results.push({ text: preview, status: "duplicate", reason: "card payment already recorded" });
        log.push({ at, source, outcome: "duplicate", reason: "card payment already recorded", text, amount: pay.amount, card: r0 });
        continue;
      }
      hashes.add(hash);
      payPrints.add(pp);
      const r = ensureCard(next, pay.card);
      next = r.data;
      const payment: CardPayment = { id: uid(), hash, card: r.key, amount: round2(pay.amount), paid_at, raw: text, source };
      next = { ...next, card_payments: [...(next.card_payments ?? []), payment] };
      results.push({ text: preview, status: "card-payment", payment });
      log.push({ at, source, outcome: "card-payment", text, amount: payment.amount, card: r.key });
      continue;
    }

    const parsed = parseSms(text);
    if (!parsed.isTransaction || parsed.amount == null) {
      const reason = parsed.reason ?? "not a spend";
      const q = quietKind(text, reason);
      if (q) {
        quiet[q] = (quiet[q] ?? 0) + 1;
        results.push({ text: q === "otp" ? maskCodes(preview) : preview, status: "ignored", reason, quiet: q });
        continue;
      }
      results.push({ text: preview, status: "ignored", reason });
      log.push({ at, source, outcome: "ignored", reason, text, amount: parsed.amount, merchant: parsed.merchant });
      continue;
    }
    const fp = parsed.card ? cardFingerprint(text) : null;
    if (hashes.has(hash) || (fp && prints.has(fp))) {
      const reason = hashes.has(hash) ? "already added" : "same card spend already added";
      results.push({ text: preview, status: "duplicate", reason });
      log.push({ at, source, outcome: "duplicate", reason, text, amount: parsed.amount, merchant: parsed.merchant, card: parsed.card ? cardKey(parsed.card) : null });
      continue;
    }
    hashes.add(hash);
    if (fp) prints.add(fp);
    let card: string | null = null;
    // Sample messages are for trying the app: they never create a card.
    if (parsed.card && source !== "sample") {
      const r = ensureCard(next, parsed.card);
      next = r.data;
      card = r.key;
    }
    const txn: Transaction = {
      id: uid(),
      hash,
      raw: text,
      received_at: receivedAt(entry, text, parsed.currency, now),
      amount: round2(parsed.amount),
      currency: parsed.currency ?? currency,
      merchant: parsed.merchant ?? "Unknown merchant",
      direction: parsed.direction,
      status: "pending",
      kind: null,
      category_id: null,
      my_share: null,
      split_with: null,
      note: null,
      source,
      created_at: at,
      reviewed_at: null,
      settled: false,
      card,
    };
    txn.dup_of = findDuplicate([...data.transactions, ...added], txn)?.id ?? null;
    added.push(txn);
    results.push({ text: preview, status: "queued", txn });
    log.push({ at, source, outcome: "queued", text, amount: txn.amount, merchant: txn.merchant, card });
  }
  const skipped = quietSummary(quiet);
  if (skipped) log.push({ at, source, outcome: "ignored", reason: "not spends, text not kept", text: `Skipped ${skipped}`, skipped: quiet });
  if (added.length) next = { ...next, transactions: [...next.transactions, ...added] };
  return { data: appendLog(next, log, now), results };
}

/**
 * Turns a message the app skipped (it's in the diagnostics log) into an expense waiting for review,
 * for the rare bank format the app misreads.
 */
export function addFromLog(data: AppData, logId: string, now = new Date()): { data: AppData; txn: Transaction } {
  const entry = (data.log ?? []).find((e) => e.id === logId);
  if (!entry || entry.source === "link" || entry.skipped) throw new ValidationError("That log entry isn't a message.");
  const text = entry.text.trim();
  const amt = extractAmount(text);
  if (!amt) throw new ValidationError("There's no amount in this message. Use ＋ Add instead.");
  const hash = messageHash(text);
  if (data.transactions.some((t) => t.hash === hash)) throw new ValidationError("This message is already in your expenses.");
  let next = data;
  let card: string | null = null;
  const ref = extractCard(text);
  if (ref) {
    const r = ensureCard(next, ref);
    next = r.data;
    card = r.key;
  }
  const currency = amt.currency ?? data.profile?.currency ?? "INR";
  const txn: Transaction = {
    id: uid(),
    hash,
    raw: text,
    received_at: receivedAt({ text, at: entry.at }, text, amt.currency, now),
    amount: round2(amt.amount),
    currency,
    merchant: entry.merchant || extractMerchant(text) || "Unknown merchant",
    direction: "debit",
    status: "pending",
    kind: null,
    category_id: null,
    my_share: null,
    split_with: null,
    note: null,
    source: entry.source,
    created_at: now.toISOString(),
    reviewed_at: null,
    settled: false,
    card,
  };
  txn.dup_of = findDuplicate(data.transactions, txn)?.id ?? null;
  next = { ...next, transactions: [...next.transactions, txn] };
  next = appendLog(next, [{ at: now.toISOString(), source: entry.source, outcome: "queued", reason: "added by you from the log", text, amount: txn.amount, merchant: txn.merchant, card }], now);
  return { data: next, txn };
}

// ---------- quick add & duplicates ----------

const DUP_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * A quick add (typed in after paying with GPay/PhonePe) and a bank SMS for the
 * same payment look alike: same amount, within a few hours, one of each kind.
 * Two SMS with the same amount are NOT treated as duplicates (two ₹20 chais are real).
 */
export function findDuplicate(all: Transaction[], txn: Transaction): Transaction | null {
  const at = Date.parse(txn.received_at);
  const quick = txn.source === "quick";
  let best: Transaction | null = null;
  let bestGap = Infinity;
  for (const t of all) {
    if (t.id === txn.id || t.status === "ignored" || (t.source === "quick") === quick) continue;
    if (Math.abs(t.amount - txn.amount) > 0.009) continue;
    const gap = Math.abs(Date.parse(t.received_at) - at);
    if (gap <= DUP_WINDOW_MS && gap < bestGap) {
      best = t;
      bestGap = gap;
    }
  }
  return best;
}

export function addManual(
  data: AppData,
  input: { amount: number; merchant: string; at?: string; via?: string | null; card?: string | null },
  now = new Date(),
): { data: AppData; txn: Transaction } {
  const amount = round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError("Enter an amount more than zero.");
  const merchant = input.merchant.trim().slice(0, 80) || "Payment";
  const at = input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at).toISOString() : now.toISOString();
  const via = input.via?.trim() || null;
  const txn: Transaction = {
    id: uid(),
    hash: `quick:${uid()}`,
    raw: `Added by you${via ? ` · paid with ${via}` : ""}`,
    received_at: at,
    amount,
    currency: data.profile?.currency ?? "INR",
    merchant,
    direction: "debit",
    status: "pending",
    kind: null,
    category_id: null,
    my_share: null,
    split_with: null,
    note: null,
    card: input.card && (data.cards ?? []).some((c) => c.key === input.card) ? input.card : null,
    paid_with: input.card ? null : (PAY_METHODS as readonly string[]).includes(via ?? "") ? via : null,
    source: "quick",
    created_at: now.toISOString(),
    reviewed_at: null,
    settled: false,
  };
  txn.dup_of = findDuplicate(data.transactions, txn)?.id ?? null;
  return { data: { ...data, transactions: [...data.transactions, txn] }, txn };
}

/** "Yes, it's the same payment": drop this one, keep the other. */
export const markDuplicate = (data: AppData, id: string, now = new Date()) =>
  updateTxn(data, id, (t) => ({ ...t, status: "ignored", reviewed_at: now.toISOString(), note: "Duplicate of another entry" }));

/** "No, they're different payments". */
export const clearDuplicate = (data: AppData, id: string) => updateTxn(data, id, (t) => ({ ...t, dup_of: null }));

// ---------- reviewing ----------

export function suggestCategory(data: AppData, merchant: string): string | null {
  const key = merchantKey(merchant);
  const ruled = key ? data.rules[key] : undefined;
  if (ruled && data.categories.some((c) => c.id === ruled)) return ruled;
  const name = suggestCategoryName(merchant);
  return name ? (data.categories.find((c) => c.name.toLowerCase() === name.toLowerCase())?.id ?? null) : null;
}

export class ValidationError extends Error {}

function updateTxn(data: AppData, id: string, fn: (t: Transaction) => Transaction): AppData {
  let found = false;
  const transactions = data.transactions.map((t) => {
    if (t.id !== id) return t;
    found = true;
    return fn(t);
  });
  if (!found) throw new ValidationError("That transaction no longer exists.");
  return { ...data, transactions };
}

export function reviewTxn(data: AppData, id: string, input: ReviewInput, now = new Date()): AppData {
  const txn = data.transactions.find((t) => t.id === id);
  if (!txn) throw new ValidationError("That transaction no longer exists.");
  const amount = input.amount != null ? Number(input.amount) : txn.amount;
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError("The amount must be more than zero.");
  const catIds = [...new Set(input.category_ids ?? (input.category_id ? [input.category_id] : []))];
  if (catIds.some((id) => !data.categories.some((c) => c.id === id))) throw new ValidationError("That category no longer exists.");
  let myShare = amount;
  let splitWith: string | null = null;
  if (input.kind === "split") {
    myShare = Number(input.my_share);
    if (!Number.isFinite(myShare) || myShare < 0 || myShare > amount + 0.001) throw new ValidationError("Your share must be between 0 and the full amount.");
    splitWith = input.split_with?.trim().slice(0, 200) || null;
  }
  const merchant = input.merchant?.trim().slice(0, 80) || txn.merchant;
  let received_at = txn.received_at;
  if (input.received_at !== undefined) {
    const t = Date.parse(input.received_at);
    if (Number.isNaN(t)) throw new ValidationError("That date isn't valid.");
    if (t > now.getTime() + 24 * 3_600_000) throw new ValidationError("The date can't be in the future.");
    received_at = new Date(t).toISOString();
  }
  if (input.card && !(data.cards ?? []).some((c) => c.key === input.card)) throw new ValidationError("Unknown card.");
  let next = updateTxn(data, id, (t) => {
    const names = input.kind === "split" ? splitNames(splitWith) : [];
    const settled_by = (t.settled_by ?? []).filter((n) => names.includes(n));
    return {
      ...t,
      status: "done",
      kind: input.kind,
      category_id: catIds[0] ?? null,
      category_ids: catIds,
      amount: round2(amount),
      merchant,
      received_at,
      my_share: round2(myShare),
      split_with: splitWith,
      note: input.note === undefined ? t.note : input.note?.trim().slice(0, 300) || null,
      reviewed_at: now.toISOString(),
      ...(input.card !== undefined && input.card !== (t.card ?? null) ? { card: input.card, card_set_by_user: true } : {}),
      ...(input.paid_with !== undefined ? { paid_with: input.paid_with } : {}),
      settled_by,
      settled: names.length > 0 && names.every((n) => settled_by.includes(n)),
    };
  });
  const key = merchantKey(merchant);
  if (catIds[0] && key) next = { ...next, rules: { ...next.rules, [key]: catIds[0] } };
  return next;
}

export const ignoreTxn = (data: AppData, id: string, now = new Date()) =>
  updateTxn(data, id, (t) => ({ ...t, status: "ignored", reviewed_at: now.toISOString() }));

export const reopenTxn = (data: AppData, id: string) =>
  updateTxn(data, id, (t) => ({ ...t, status: "pending", kind: null, category_id: null, my_share: null, split_with: null, reviewed_at: null, settled: false, settled_by: [] }));

export const deleteTxn = (data: AppData, id: string): AppData => ({ ...data, transactions: data.transactions.filter((t) => t.id !== id) });

/** Lower-cased friend names on a split ("Friends" when no names were given). */
export function splitNames(splitWith: string | null | undefined): string[] {
  const names = (splitWith ?? "").split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
  return names.length ? names : ["friends"];
}

function withSettled(t: Transaction, settled_by: string[]): Transaction {
  const names = splitNames(t.split_with);
  const clean = [...new Set(settled_by.filter((n) => names.includes(n)))];
  return { ...t, settled_by: clean, settled: names.every((n) => clean.includes(n)) };
}

/** Marks one friend as paid back (or not) on every split they're part of. Others on those splits are unaffected. */
export function settleFriend(data: AppData, name: string, settled = true): AppData {
  const k = name.trim().toLowerCase();
  return {
    ...data,
    transactions: data.transactions.map((t) => {
      if (t.kind !== "split" || t.status !== "done" || !splitNames(t.split_with).includes(k)) return t;
      const cur = t.settled_by ?? [];
      return withSettled(t, settled ? [...cur, k] : cur.filter((n) => n !== k));
    }),
  };
}

/** Toggles one friend's "paid back" state on one split. */
export function toggleFriendSettled(data: AppData, id: string, name: string): AppData {
  const k = name.trim().toLowerCase();
  return updateTxn(data, id, (t) => {
    if (t.kind !== "split") throw new ValidationError("This isn't a split.");
    const cur = t.settled_by ?? [];
    return withSettled(t, cur.includes(k) ? cur.filter((n) => n !== k) : [...cur, k]);
  });
}

/**
 * Tags bank-SMS expenses that have no card yet (e.g. added before card tracking existed, or
 * reviewed in a version that saved "no card" by default) with the card named in their SMS,
 * registering the card. Imported rows, quick adds and anything where you set the card
 * yourself are left alone.
 */
export function backfillCards(data: AppData): { data: AppData; tagged: number } {
  let next = data;
  let tagged = 0;
  const transactions = data.transactions.map((t) => {
    if (t.card || t.card_set_by_user || !["shortcut", "manual"].includes(t.source) || !t.raw) return t;
    const p = parseSms(t.raw);
    if (!p.card) return t;
    const r = ensureCard(next, p.card);
    next = r.data;
    tagged++;
    return { ...t, card: r.key };
  });
  const changed = transactions.some((t, i) => t !== data.transactions[i]);
  return { data: changed ? { ...next, transactions } : next, tagged };
}

/** Brings older saved data up to date: per-friend settlement, and card tags for older card SMS. */
export function migrate(data: AppData): AppData {
  let changed = false;
  const transactions = data.transactions.map((t) => {
    if (t.kind === "split" && t.settled_by === undefined) {
      changed = true;
      return { ...t, settled_by: t.settled ? splitNames(t.split_with) : [] };
    }
    return t;
  });
  let next = changed ? { ...data, transactions } : data;

  // Cards that only ever came from sample messages (e.g. "ICICI Bank Card XX1234") aren't real: remove them.
  for (const c of next.cards ?? []) {
    const tagged = next.transactions.filter((t) => t.card === c.key);
    const hasPayments = (next.card_payments ?? []).some((p) => p.card === c.key);
    if (!hasPayments && tagged.length > 0 && tagged.every((t) => t.source === "sample")) {
      next = {
        ...next,
        cards: (next.cards ?? []).filter((x) => x.key !== c.key),
        transactions: next.transactions.map((t) => (t.card === c.key ? { ...t, card: null } : t)),
      };
    }
  }

  // Quick adds from before "paid with" existed kept it only in the note ("Paid with PhonePe").
  if (next.transactions.some((t) => t.paid_with === undefined && t.source === "quick" && /^Paid with /.test(t.note ?? ""))) {
    next = {
      ...next,
      transactions: next.transactions.map((t) => {
        if (t.paid_with !== undefined || t.source !== "quick") return t;
        const m = /^Paid with (\S+)$/.exec(t.note ?? "");
        // that note was written automatically, so it moves into the field
        return m && (PAY_METHODS as readonly string[]).includes(m[1]) ? { ...t, paid_with: m[1], note: null } : t;
      }),
    };
  }
  return backfillCards(next).data;
}

// ---------- categories ----------

export function addCategory(data: AppData, c: { name: string; emoji?: string; color?: ColorKey; budget?: number | null }): { data: AppData; category: Category } {
  const name = c.name.trim().slice(0, 40);
  if (!name) throw new ValidationError("Give the category a name.");
  if (data.categories.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new ValidationError(`“${name}” already exists.`);
  const used = new Set(data.categories.map((x) => x.color));
  const color = c.color ?? (["blue", "orange", "aqua", "yellow", "magenta", "green", "violet", "red", "brown", "cyan", "lime", "indigo"] as ColorKey[]).find((k) => !used.has(k)) ?? "gray";
  const category: Category = {
    id: uid(),
    name,
    emoji: c.emoji?.trim().slice(0, 8) || "🏷️",
    color,
    budget: c.budget ?? null,
    sort: Math.max(-1, ...data.categories.map((x) => x.sort)) + 1,
  };
  return { data: { ...data, categories: [...data.categories, category] }, category };
}

export function updateCategory(data: AppData, id: string, patch: Partial<Omit<Category, "id" | "sort">>): AppData {
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 40);
    if (!name) throw new ValidationError("Name can't be empty.");
    if (data.categories.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new ValidationError(`“${name}” already exists.`);
    patch = { ...patch, name };
  }
  if (patch.budget !== undefined && patch.budget !== null && (!Number.isFinite(patch.budget) || patch.budget < 0)) {
    throw new ValidationError("Budget must be a positive number.");
  }
  return { ...data, categories: data.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

export function deleteCategory(data: AppData, id: string): AppData {
  const rules = Object.fromEntries(Object.entries(data.rules).filter(([, v]) => v !== id));
  return {
    ...data,
    rules,
    categories: data.categories.filter((c) => c.id !== id),
    transactions: data.transactions.map((t) => {
      const ids = catsOf(t);
      if (!ids.includes(id)) return t;
      const rest = ids.filter((x) => x !== id);
      return { ...t, category_ids: rest, category_id: rest[0] ?? null };
    }),
  };
}

export function reorderCategories(data: AppData, ids: string[]): AppData {
  const pos = new Map(ids.map((id, i) => [id, i]));
  return { ...data, categories: data.categories.map((c) => ({ ...c, sort: pos.get(c.id) ?? c.sort })).sort((a, b) => a.sort - b.sort) };
}

// ---------- backup ----------

export function validateBackup(raw: unknown): AppData {
  const d = raw as Partial<AppData> | null;
  if (!d || typeof d !== "object" || d.version !== 1 || !Array.isArray(d.transactions) || !Array.isArray(d.categories)) {
    throw new ValidationError("That file isn't an Expensive Expenses backup.");
  }
  return migrate({
    version: 1,
    profile: d.profile ?? null,
    categories: d.categories,
    transactions: d.transactions.map((t) => ({ ...t, settled: !!t.settled })),
    rules: d.rules ?? {},
    last_backup_at: d.last_backup_at ?? null,
    cards: Array.isArray(d.cards) ? d.cards : [],
    card_payments: Array.isArray(d.card_payments) ? d.card_payments : [],
    log: Array.isArray(d.log) ? d.log : [],
  });
}

/** Adds what's in the backup that isn't here yet (matched by message), keeping your current data. */
export function mergeBackup(current: AppData, backup: AppData): { data: AppData; added: number } {
  const catByName = new Map(current.categories.map((c) => [c.name.toLowerCase(), c]));
  const categories = [...current.categories];
  const idMap = new Map<string, string>();
  for (const c of backup.categories) {
    const existing = catByName.get(c.name.toLowerCase());
    if (existing) idMap.set(c.id, existing.id);
    else {
      const copy = { ...c, sort: categories.length };
      categories.push(copy);
      catByName.set(c.name.toLowerCase(), copy);
      idMap.set(c.id, c.id);
    }
  }
  const hashes = new Set(current.transactions.map((t) => t.hash));
  const incoming = backup.transactions
    .filter((t) => !hashes.has(t.hash))
    .map((t) => {
      const ids = catsOf(t).map((id) => idMap.get(id)).filter((x): x is string => !!x);
      return { ...t, category_id: ids[0] ?? null, category_ids: ids };
    });
  const rules = { ...Object.fromEntries(Object.entries(backup.rules).map(([k, v]) => [k, idMap.get(v) ?? v])), ...current.rules };
  const cardKeys = new Set((current.cards ?? []).map((c) => c.key));
  const payHashes = new Set((current.card_payments ?? []).map((p) => p.hash));
  return {
    data: {
      ...current,
      profile: current.profile ?? backup.profile,
      categories,
      rules,
      transactions: [...current.transactions, ...incoming],
      cards: [...(current.cards ?? []), ...(backup.cards ?? []).filter((c) => !cardKeys.has(c.key))],
      card_payments: [...(current.card_payments ?? []), ...(backup.card_payments ?? []).filter((p) => !payHashes.has(p.hash))],
    },
    added: incoming.length,
  };
}
