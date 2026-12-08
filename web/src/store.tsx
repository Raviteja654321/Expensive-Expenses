import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppData, Category, LogEntry, Transaction, TxnSource } from "../../shared/types";
import { appendLog, emptyData, ingestMessages, migrate, readInboxFromUrl, splitInbox, staleCount, type IngestEntry, type IngestResult } from "./lib/actions";
import { clearData, loadData, requestPersistence, saveData } from "./db";

interface Store {
  ready: boolean;
  data: AppData;
  currency: string;
  categories: Category[];
  pending: Transaction[];
  /** Apply a pure update (from lib/actions). Throws on validation errors so callers can show them. */
  apply: (fn: (d: AppData) => AppData) => void;
  ingest: (entries: IngestEntry[], source: TxnSource) => IngestResult[];
  /** Messages that arrived through the link (from the iPhone Shortcut) on this page load. */
  arrived: Arrival | null;
  clearArrived: () => void;
  replaceAll: (d: AppData) => void;
  eraseAll: () => Promise<void>;
  persisted: boolean | null;
  toast: (msg: string, ms?: number) => void;
}

export interface Arrival {
  results: IngestResult[];
  /** Messages that were already handed over in an earlier run (the inbox file wasn't emptied). */
  stale: number;
}

const Ctx = createContext<Store | null>(null);
export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ee-sync") : null;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData>(emptyData);
  const [ready, setReady] = useState(false);
  const [arrived, setArrived] = useState<Arrival | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const ref = useRef<AppData>(data);
  const toastTimer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const saving = useRef(false);

  /**
   * Writes the latest data right away. Saves never overlap: a change made while one is in flight is
   * written straight after it, so closing Safari just after a tap doesn't lose that tap.
   */
  const flush = useCallback(async (): Promise<void> => {
    if (!dirty.current || saving.current) return;
    saving.current = true;
    dirty.current = false;
    try {
      await saveData(ref.current);
      channel?.postMessage("saved");
    } finally {
      saving.current = false;
      if (dirty.current) void flush();
    }
  }, []);

  const commit = useCallback(
    (next: AppData) => {
      ref.current = next;
      setData(next);
      dirty.current = true;
      void flush();
    },
    [flush],
  );

  const apply = useCallback((fn: (d: AppData) => AppData) => commit(fn(ref.current)), [commit]);

  const ingest = useCallback(
    (entries: IngestEntry[], source: TxnSource) => {
      const r = ingestMessages(ref.current, entries, source);
      if (r.data !== ref.current) commit(r.data);
      return r.results;
    },
    [commit],
  );

  /** Imports what an iPhone Shortcut put in the link, and notes the hand-off itself in the diagnostics log. */
  const handoff = useCallback(
    (inbox: string, link: string): Arrival => {
      const m = /(inbox64|add64|inbox|add)=([^&]*)/.exec(link);
      const kind = m?.[1] ?? "link";
      const rawLen = m?.[2]?.length ?? 0;
      const entries = splitInbox(inbox);
      const now = new Date();
      const stale = staleCount(ref.current, entries);
      const note =
        inbox === "" && rawLen > 8
          ? { outcome: "error" as const, reason: "couldn't read the link: in the Shortcut, set Base64 Encode → Line Breaks to None", text: `#${kind}= with ${rawLen} characters` }
          : { outcome: "handoff" as const, text: `Shortcut opened the app (#${kind}=) with ${entries.length} message${entries.length === 1 ? "" : "s"}` };
      const notes: Omit<LogEntry, "id">[] = [{ at: now.toISOString(), source: "link", ...note }];
      if (stale >= 3 && stale * 2 >= entries.length) {
        notes.push({
          at: now.toISOString(),
          source: "link",
          outcome: "error",
          reason: "the inbox file isn't being emptied",
          text: `${stale} of ${entries.length} messages were already sent in an earlier run. In "Review Expenses", the last step must empty the file (Save File with Overwrite on, or Delete File with Confirm off).`,
        });
      }
      commit(appendLog(ref.current, notes, now));
      return { results: ingest(entries, "shortcut"), stale };
    },
    [ingest, commit],
  );

  const reloadFromDisk = useCallback(async () => {
    if (dirty.current || saving.current) return;
    const raw = await loadData();
    const d = raw ? migrate(raw) : null;
    if (d) {
      ref.current = d;
      setData(d);
    }
  }, []);

  // First load + import whatever the iPhone Shortcut put in the link.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const raw = (await loadData()) ?? emptyData();
      const stored = migrate(raw);
      if (cancelled) return;
      ref.current = stored;
      setData(stored);
      // Save upgrades straight away (e.g. card tags found in older SMS).
      if (stored !== raw && stored.profile) {
        dirty.current = true;
        void flush();
      }
      const inbox = readInboxFromUrl(location.hash, location.search);
      if (inbox !== null) {
        const link = location.hash || location.search; // read before the address is cleaned up
        history.replaceState(null, "", location.pathname);
        if (stored.profile) {
          setArrived(handoff(inbox, link));
          await flush();
        } else {
          // Not set up yet: keep the messages until onboarding finishes.
          sessionStorage.setItem("ee-pending-inbox", inbox);
        }
      }
      setReady(true);
      if (stored.profile) setPersisted(await requestPersistence());
    })();
    return () => {
      cancelled = true;
    };
  }, [handoff, flush]);

  // After onboarding, import messages that arrived before setup.
  useEffect(() => {
    if (!ready || !data.profile) return;
    const held = sessionStorage.getItem("ee-pending-inbox");
    if (held) {
      sessionStorage.removeItem("ee-pending-inbox");
      setArrived(handoff(held, "#held"));
      void requestPersistence().then(setPersisted);
    }
  }, [ready, data.profile, handoff]);

  // A Shortcut can also open the page while it's already open: then only the hash changes.
  useEffect(() => {
    if (!ready) return;
    const onHash = () => {
      const inbox = readInboxFromUrl(location.hash, location.search);
      if (inbox === null) return;
      const link = location.hash;
      history.replaceState(null, "", location.pathname);
      if (!ref.current.profile) {
        sessionStorage.setItem("ee-pending-inbox", inbox);
        return;
      }
      setArrived(handoff(inbox, link));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [ready, handoff]);

  // Keep several open tabs (Safari opens one per Shortcut run) in sync.
  useEffect(() => {
    const onMsg = () => void reloadFromDisk();
    channel?.addEventListener("message", onMsg);
    const onVis = () => {
      if (document.visibilityState === "visible") void reloadFromDisk();
      else void flush();
    };
    const onHide = () => void flush();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onHide);
    return () => {
      channel?.removeEventListener("message", onMsg);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onHide);
    };
  }, [reloadFromDisk, flush]);

  // Theme
  useEffect(() => {
    const t = data.profile?.theme ?? "auto";
    if (t === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
  }, [data.profile?.theme]);

  const toast = useCallback((msg: string, ms = 2800) => {
    setToastMsg(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), ms);
  }, []);

  const replaceAll = useCallback((d: AppData) => commit(migrate(d)), [commit]);
  const clearArrived = useCallback(() => setArrived(null), []);
  const eraseAll = useCallback(async () => {
    dirty.current = false;
    await clearData();
    ref.current = emptyData();
    setData(ref.current);
    channel?.postMessage("saved");
  }, []);

  const categories = useMemo(() => [...data.categories].sort((a, b) => a.sort - b.sort), [data.categories]);
  const pending = useMemo(
    () => data.transactions.filter((t) => t.status === "pending").sort((a, b) => a.received_at.localeCompare(b.received_at)),
    [data.transactions],
  );

  const value: Store = {
    ready,
    data,
    currency: data.profile?.currency ?? "INR",
    categories,
    pending,
    apply,
    ingest,
    arrived,
    clearArrived,
    replaceAll,
    eraseAll,
    persisted,
    toast,
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}
    </Ctx.Provider>
  );
}
