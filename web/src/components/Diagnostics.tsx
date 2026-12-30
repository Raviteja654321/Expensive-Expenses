import { useMemo, useState } from "react";
import type { LogEntry, LogOutcome } from "../../../shared/types";
import { useStore } from "../store";
import { addFromLog, captureCheck, messageHash, ValidationError } from "../lib/actions";

const LABEL: Record<LogOutcome, string> = {
  queued: "Added for review",
  duplicate: "Already had it",
  ignored: "Skipped",
  "card-payment": "Card payment",
  handoff: "Shortcut opened app",
  error: "Problem",
};

const stamp = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function line(e: LogEntry): string {
  const bits = [`[${stamp(e.at)}]`, e.source, "·", LABEL[e.outcome].toUpperCase()];
  if (e.amount != null) bits.push("·", `₹${e.amount}`);
  if (e.merchant) bits.push("·", e.merchant);
  if (e.card) bits.push("·", `card ${e.card}`);
  if (e.reason) bits.push(`(${e.reason})`);
  return `${bits.join(" ")}\n  ${e.text.replace(/\s+/g, " ")}`;
}

/** Everything the app received and what it did with it, kept on this device for 120 days. */
export function Diagnostics() {
  const { data, apply, toast } = useStore();
  const [filter, setFilter] = useState<"all" | "skipped" | "links">("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(25);
  const [open, setOpen] = useState<string | null>(null);
  const log = useMemo(() => [...(data.log ?? [])].reverse(), [data.log]);

  const items = log.filter((e) => {
    if (filter === "skipped" && !["ignored", "duplicate", "error"].includes(e.outcome)) return false;
    if (filter === "links" && !["handoff", "error"].includes(e.outcome)) return false;
    const s = q.trim().toLowerCase();
    return !s || e.text.toLowerCase().includes(s) || (e.merchant ?? "").toLowerCase().includes(s) || String(e.amount ?? "").includes(s);
  });
  const since = Date.now() - 30 * 86_400_000;
  const recent = log.filter((e) => Date.parse(e.at) >= since);
  const count = (o: LogOutcome) => recent.filter((e) => e.outcome === o).length;
  const capture = useMemo(() => captureCheck(data), [data]);
  const added = useMemo(() => new Set(data.transactions.map((t) => t.hash)), [data.transactions]);
  // A skipped message with an amount can be turned into an expense by hand (for a bank format the app misreads).
  const canAdd = (e: LogEntry) =>
    e.outcome === "ignored" && e.source !== "link" && !e.skipped && e.amount != null && !added.has(messageHash(e.text));

  function addAsExpense(e: LogEntry) {
    try {
      apply((d) => addFromLog(d, e.id).data);
      toast("Added. It's waiting for review", 3500);
    } catch (err) {
      toast(err instanceof ValidationError ? err.message : "Couldn't add that.");
    }
  }

  async function share() {
    const name = data.profile?.name || "user";
    const header = [
      "Expensive Expenses: diagnostics report",
      `Name: ${name}`,
      `Created: ${new Date().toLocaleString()}`,
      `App build: ${__BUILD__}`,
      `Device: ${navigator.userAgent}`,
      `Expenses: ${data.transactions.length} (${data.transactions.filter((t) => t.status === "pending").length} waiting for review) · Cards: ${(data.cards ?? []).map((c) => c.key).join(", ") || "none"}`,
      `Log entries: ${log.length} (newest first)`,
      "",
    ].join("\n");
    const text = header + log.map(line).join("\n");
    const file = new File([text], `expenses-diagnostics-${name.replace(/\W+/g, "-").toLowerCase()}-${new Date().toISOString().slice(0, 10)}.txt`, { type: "text/plain" });
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: "Diagnostics report" });
      else {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    } catch {
      /* share sheet dismissed */
    }
  }

  return (
    <div className="stack">
      <div className={`callout capture ${capture.verdict}`} role="status">
        {capture.verdict === "every" ? (
          <>
            <strong>✓ Your iPhone passes on every message.</strong> {capture.chats} personal message{capture.chats === 1 ? "" : "s"} reached the app in the
            last {capture.days} days and {capture.chats === 1 ? "was" : "were"} skipped, so no spend is held back by a keyword.
          </>
        ) : capture.verdict === "some" ? (
          <>
            <strong>Your iPhone may be holding messages back.</strong> In {capture.runs} Shortcut run{capture.runs === 1 ? "" : "s"} over the last {capture.days} days,
            no personal messages arrived, so the automation probably only passes on messages with a word like "spent". In Shortcuts → Automation, leave
            "Message Contains" empty (or use one automation each for Rs, INR and ₹) and delete the other keyword automations.
          </>
        ) : (
          <>
            <strong>No Shortcut runs in the last {capture.days} days.</strong> Run "Review Expenses" from your home screen to bring in new messages.
          </>
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Every bank message the app receives is noted here with what happened to it, including skipped ones and why. Chats, OTPs and ads are
        only counted, and their text isn't kept. It all stays on this phone. If an expense didn't pop up: <strong>not listed</strong> means the
        iPhone never passed it on (check the Shortcut); <strong>listed as skipped</strong> shows the reason.
      </p>
      <div className="diag-stats">
        <span><b>{count("queued")}</b> added</span>
        <span><b>{count("ignored")}</b> skipped</span>
        <span><b>{count("duplicate")}</b> repeats</span>
        <span><b>{count("card-payment")}</b> card payments</span>
        <span><b>{count("handoff")}</b> Shortcut runs</span>
        {count("error") > 0 && <span className="bad"><b>{count("error")}</b> problems</span>}
        <span className="muted">· last 30 days</span>
      </div>
      <div className="chips">
        {(["all", "skipped", "links"] as const).map((f) => (
          <button key={f} className="chip sm" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "all" ? "Everything" : f === "skipped" ? "Skipped & problems" : "Shortcut runs"}
          </button>
        ))}
      </div>
      <input className="input" type="search" placeholder="Search a merchant, amount or text" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the log" />
      {items.length === 0 ? (
        <p className="small muted center">Nothing logged yet.</p>
      ) : (
        <ul className="diag-list">
          {items.slice(0, shown).map((e) => (
            <li key={e.id}>
              <button onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                <span className={`diag-badge ${e.outcome}`}>{LABEL[e.outcome]}</span>
                <span className="grow">
                  <span className="diag-main">
                    {e.amount != null ? `₹${e.amount.toLocaleString("en-IN")} ` : ""}
                    {e.merchant ?? (e.outcome === "card-payment" ? "Bill payment" : e.outcome === "handoff" || e.outcome === "error" ? e.text : e.text.slice(0, 40))}
                  </span>
                  <span className="diag-sub">
                    {stamp(e.at)} · {e.source}
                    {e.card ? ` · ${e.card}` : ""}
                    {e.reason ? ` · ${e.reason}` : ""}
                  </span>
                </span>
              </button>
              {open === e.id && (
                <div className="diag-open">
                  <pre className="diag-text">{e.text}</pre>
                  {canAdd(e) && (
                    <button className="btn sm" onClick={() => addAsExpense(e)}>＋ Add as expense</button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {items.length > shown && (
        <button className="linkbtn small" onClick={() => setShown(shown + 50)}>Show more ({items.length - shown} left)</button>
      )}
      <div className="row wrap">
        <button className="btn primary" onClick={() => void share()} disabled={!log.length}>📤 Share report</button>
        <button
          className="btn"
          disabled={!log.length}
          onClick={() => {
            if (!confirm("Clear the diagnostics log?")) return;
            apply((d) => ({ ...d, log: [] }));
            toast("Log cleared");
          }}
        >
          Clear log
        </button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        The report includes your bank messages, so only send it to someone you trust. App build {__BUILD__}.
      </p>
    </div>
  );
}
