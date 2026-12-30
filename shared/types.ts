export type Direction = "debit" | "credit" | "unknown";
export type TxnStatus = "pending" | "done" | "ignored";
export type TxnKind = "personal" | "split";
export type TxnSource = "shortcut" | "manual" | "quick" | "sample" | "import";

/**
 * Category colours (see styles.css: --c-<key>). The first eight are the
 * colour-blind-checked palette in its validated order; the next four give
 * more categories their own colour (every chart also labels them by name).
 */
export const COLOR_KEYS = ["blue", "orange", "aqua", "yellow", "magenta", "green", "violet", "red", "brown", "cyan", "lime", "indigo", "gray"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

export interface Category {
  id: string;
  name: string;
  emoji: string;
  color: ColorKey;
  /** Monthly budget in the main currency, or null for none. */
  budget: number | null;
  sort: number;
}

export interface Transaction {
  id: string;
  hash: string;
  raw: string;
  received_at: string; // ISO timestamp
  amount: number;
  currency: string;
  merchant: string;
  direction: Direction;
  status: TxnStatus;
  kind: TxnKind | null;
  category_id: string | null;
  my_share: number | null;
  split_with: string | null;
  note: string | null;
  source: TxnSource;
  created_at: string;
  reviewed_at: string | null;
  /** For splits: true once every friend on it has paid you back (kept in sync with settled_by). */
  settled: boolean;
  /** For splits: lower-cased names of the friends who have paid you back. */
  settled_by?: string[];
  /** Card this was paid with, e.g. "HDFC 2942" (detected from the SMS, or chosen by you). */
  card?: string | null;
  /** True once you've set the card yourself; automatic tagging then leaves it alone. */
  card_set_by_user?: boolean;
  /** How it was paid when not a card: "GPay", "PhonePe", "Paytm", "Cash", "Friends", "Splitwise"… */
  paid_with?: string | null;
  /** All categories (first = main one, kept in category_id). The amount is shared equally between them in totals. */
  category_ids?: string[];
  /** Set when this looks like the same payment as another transaction (e.g. a quick add and its later bank SMS). */
  dup_of?: string | null;
}

export interface Profile {
  name: string;
  currency: string;
  theme: "auto" | "light" | "dark";
  created_at: string;
}

export interface Card {
  /** Stable key, e.g. "HDFC 2942". */
  key: string;
  bank: string | null;
  last4: string;
  name: string;
}

/** A credit-card bill payment ("PAYMENT OF Rs. 48150.54 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2942"). */
export interface CardPayment {
  id: string;
  hash: string;
  card: string;
  amount: number;
  paid_at: string; // ISO
  raw: string;
  source: TxnSource;
}

export type LogOutcome = "queued" | "duplicate" | "ignored" | "card-payment" | "handoff" | "error";

/** One line of the on-device diagnostics log: what arrived and what the app did with it. */
export interface LogEntry {
  id: string;
  at: string; // when the app received it
  source: TxnSource | "link";
  outcome: LogOutcome;
  reason?: string;
  text: string; // the message (first 600 characters), or a note for hand-offs
  amount?: number | null;
  merchant?: string | null;
  card?: string | null;
  /** On the "Skipped …" summary line: how many chats, OTPs and ads were skipped (their text isn't kept). */
  skipped?: Partial<Record<QuietKind, number>>;
}

/** Messages skipped without keeping their text: chats from people, one-time codes, ads. */
export type QuietKind = "personal" | "otp" | "promo";

export interface AppData {
  version: 1;
  profile: Profile | null;
  categories: Category[];
  transactions: Transaction[];
  /** merchantKey → category id, learned from your choices. */
  rules: Record<string, string>;
  last_backup_at: string | null;
  cards?: Card[];
  card_payments?: CardPayment[];
  log?: LogEntry[];
}

export interface ReviewInput {
  kind: TxnKind;
  category_id?: string | null;
  amount?: number;
  merchant?: string;
  my_share?: number | null;
  split_with?: string | null;
  note?: string | null;
  /** New date/time (ISO), when you change it. */
  received_at?: string;
  /** Card it was paid with; null = not a card spend; undefined = keep as is. */
  card?: string | null;
  /** Several categories (first = main). When given, it overrides category_id. */
  category_ids?: string[];
  /** Payment method; undefined = keep as is. */
  paid_with?: string | null;
}
