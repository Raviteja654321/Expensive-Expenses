/**
 * Pure state transitions for the app's data. Everything here is synchronous and
 * DOM-free so it can be unit-tested; the React store just calls these.
 */
import { DEFAULT_CATEGORIES, merchantKey, suggestCategoryName } from "../../../shared/categorize";
import { extractDate, parseSms, splitMessages } from "../../../shared/parser";
import type { AppData, Category, ColorKey, Profile, ReviewInput, Transaction, TxnSource } from "../../../shared/types";
import { round2 } from "./format";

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
  status: "queued" | "duplicate" | "ignored";
  reason?: string;
  txn?: Transaction;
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

export function ingestMessages(
  data: AppData,
  entries: IngestEntry[],
  source: TxnSource,
  now = new Date(),
): { data: AppData; results: IngestResult[] } {
  const currency = data.profile?.currency ?? "INR";
  const hashes = new Set(data.transactions.map((t) => t.hash));
  const added: Transaction[] = [];
  const results: IngestResult[] = [];

  for (const entry of entries.slice(0, 500)) {
    const text = entry.text.trim();
    const preview = text.slice(0, 80);
    const parsed = parseSms(text);
    if (!parsed.isTransaction || parsed.amount == null) {
      results.push({ text: preview, status: "ignored", reason: parsed.reason ?? "not a spend" });
      continue;
    }
    const hash = hashText(text.replace(/\s+/g, " ").toLowerCase());
    if (hashes.has(hash)) {
      results.push({ text: preview, status: "duplicate", reason: "already added" });
      continue;
    }
    hashes.add(hash);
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
      created_at: now.toISOString(),
      reviewed_at: null,
      settled: false,
    };
    txn.dup_of = findDuplicate([...data.transactions, ...added], txn)?.id ?? null;
    added.push(txn);
    results.push({ text: preview, status: "queued", txn });
  }
  return { data: added.length ? { ...data, transactions: [...data.transactions, ...added] } : data, results };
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
  input: { amount: number; merchant: string; at?: string; via?: string | null },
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
    note: via ? `Paid with ${via}` : null,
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
  if (input.category_id && !data.categories.some((c) => c.id === input.category_id)) throw new ValidationError("That category no longer exists.");
  let myShare = amount;
  let splitWith: string | null = null;
  if (input.kind === "split") {
    myShare = Number(input.my_share);
    if (!Number.isFinite(myShare) || myShare < 0 || myShare > amount + 0.001) throw new ValidationError("Your share must be between 0 and the full amount.");
    splitWith = input.split_with?.trim().slice(0, 200) || null;
  }
  const merchant = input.merchant?.trim().slice(0, 80) || txn.merchant;
  let next = updateTxn(data, id, (t) => ({
    ...t,
    status: "done",
    kind: input.kind,
    category_id: input.category_id ?? null,
    amount: round2(amount),
    merchant,
    my_share: round2(myShare),
    split_with: splitWith,
    note: input.note === undefined ? t.note : input.note?.trim().slice(0, 300) || null,
    reviewed_at: now.toISOString(),
    settled: input.kind === "split" ? t.settled : false,
  }));
  const key = merchantKey(merchant);
  if (input.category_id && key) next = { ...next, rules: { ...next.rules, [key]: input.category_id } };
  return next;
}

export const ignoreTxn = (data: AppData, id: string, now = new Date()) =>
  updateTxn(data, id, (t) => ({ ...t, status: "ignored", reviewed_at: now.toISOString() }));

export const reopenTxn = (data: AppData, id: string) =>
  updateTxn(data, id, (t) => ({ ...t, status: "pending", kind: null, category_id: null, my_share: null, split_with: null, reviewed_at: null, settled: false }));

export const deleteTxn = (data: AppData, id: string): AppData => ({ ...data, transactions: data.transactions.filter((t) => t.id !== id) });

export function settleFriend(data: AppData, name: string, settled = true): AppData {
  const k = name.toLowerCase();
  return {
    ...data,
    transactions: data.transactions.map((t) =>
      t.kind === "split" && t.status === "done" && (t.split_with ?? "Friends").split(",").some((n) => n.trim().toLowerCase() === k)
        ? { ...t, settled }
        : t,
    ),
  };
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
    transactions: data.transactions.map((t) => (t.category_id === id ? { ...t, category_id: null } : t)),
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
  return {
    version: 1,
    profile: d.profile ?? null,
    categories: d.categories,
    transactions: d.transactions.map((t) => ({ ...t, settled: !!t.settled })),
    rules: d.rules ?? {},
    last_backup_at: d.last_backup_at ?? null,
  };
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
    .map((t) => ({ ...t, category_id: t.category_id ? (idMap.get(t.category_id) ?? null) : null }));
  const rules = { ...Object.fromEntries(Object.entries(backup.rules).map(([k, v]) => [k, idMap.get(v) ?? v])), ...current.rules };
  return {
    data: { ...current, profile: current.profile ?? backup.profile, categories, rules, transactions: [...current.transactions, ...incoming] },
    added: incoming.length,
  };
}
