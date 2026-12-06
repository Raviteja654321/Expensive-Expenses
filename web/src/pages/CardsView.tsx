import { useState } from "react";
import type { Card } from "../../../shared/types";
import { useStore } from "../store";
import { addCardPayment, deleteCardPayment, removeCard, setCard, ValidationError } from "../lib/actions";
import { cardCycles, tallies, type CardCycle } from "../lib/cards";
import { TxnList } from "../components/TxnList";
import { Modal } from "../components/Modal";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function TallyLine({ c, fmt }: { c: CardCycle; fmt: (n: number) => string }) {
  if (!c.payment || c.diff == null) return null;
  if (tallies(c)) return <span className="tally ok">✓ Tallies with what the app tracked</span>;
  const more = c.diff > 0;
  return (
    <span className="tally off">
      ⚠ Paid {fmt(Math.abs(c.diff))} {more ? "more" : "less"} than tracked
    </span>
  );
}

/** Pick earlier expenses (e.g. imported from Notion, or typed in) that were paid with this card, to reconcile a payment. */
function MatchPayment({ card, cycle, fmt, onClose }: { card: Card; cycle: CardCycle; fmt: (n: number) => string; onClose: () => void }) {
  const { data, apply, toast } = useStore();
  const pay = cycle.payment!;
  const to = pay.paid_at;
  const from = cycle.from?.paid_at ?? new Date(Date.parse(to) - 60 * 86_400_000).toISOString();
  const candidates = data.transactions
    .filter((t) => !t.card && t.status !== "ignored" && t.received_at > from && t.received_at <= to)
    .sort((a, b) => b.received_at.localeCompare(a.received_at));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const sel = candidates.filter((t) => picked.has(t.id)).reduce((s, t) => s + t.amount, 0);
  const total = Math.round((cycle.total + sel) * 100) / 100;
  const diff = Math.round((pay.amount - total) * 100) / 100;
  const ok = Math.abs(diff) < 1;
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <Modal title={`Match ${fmt(pay.amount)} paid on ${day(pay.paid_at)}`} onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>
        Tick the expenses between {day(from)} and {day(to)} that you paid with {card.name}, e.g. ones imported from Notion. They stay in their
        categories; they're just put on the card.
      </p>
      <div className={`match-sum ${ok ? "ok" : ""}`}>
        <span>Tracked {fmt(total)} of {fmt(pay.amount)}</span>
        <strong>{ok ? "✓ Tallies" : `${diff > 0 ? "" : "−"}${fmt(Math.abs(diff))} ${diff > 0 ? "to go" : "over"}`}</strong>
      </div>
      {candidates.length === 0 ? (
        <p className="small muted center">No other expenses in that period.</p>
      ) : (
        <ul className="match-list">
          {candidates.map((t) => (
            <li key={t.id}>
              <label>
                <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
                <span className="mt-date">{new Date(t.received_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
                <span className="mt-name">{t.merchant}</span>
                <span className="mt-amt tnum">{fmt(t.amount)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="sticky-actions">
        <button
          className="btn primary block"
          disabled={!picked.size}
          onClick={() => {
            apply((d) => setCard(d, [...picked], card.key));
            toast(`Added ${picked.size} expense${picked.size === 1 ? "" : "s"} to ${card.name}`);
            onClose();
          }}
        >
          Put {picked.size || ""} on this card
        </button>
      </div>
    </Modal>
  );
}

function CardPanel({ card, fmt }: { card: Card; fmt: (n: number) => string }) {
  const { data, currency, apply, toast } = useStore();
  const { current, past } = cardCycles(data, card.key);
  const [showSpends, setShowSpends] = useState(false);
  const [paying, setPaying] = useState(false);
  const [matching, setMatching] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const last = past[0];
  const firstSpend = [...data.transactions].filter((t) => t.card === card.key).sort((a, b) => a.received_at.localeCompare(b.received_at))[0];

  function record() {
    try {
      apply((d) => addCardPayment(d, { card: card.key, amount: Number(amount), paid_at: new Date(`${date}T12:00`).toISOString() }));
      setPaying(false);
      setAmount("");
      toast("Payment recorded");
    } catch (e) {
      toast(e instanceof ValidationError ? e.message : "Couldn't record that.");
    }
  }

  return (
    <div className="card card-panel">
      <div className="spread">
        <h2 style={{ margin: 0 }}>💳 {card.name}</h2>
        <span className="small muted">{currency}</span>
      </div>

      <div className="cycle">
        <span className="small muted">
          {current.from ? `Spent since your last payment (${day(current.from.paid_at)})` : firstSpend ? `Spent since ${day(firstSpend.received_at)} (no payment recorded yet)` : "No card spends yet"}
        </span>
        <div className="cycle-total">{fmt(current.total)}</div>
        <span className="small muted">
          Roughly your next bill · {current.spends.length} spend{current.spends.length === 1 ? "" : "s"}
          {current.pending ? ` · ${current.pending} waiting for review` : ""}
        </span>
      </div>

      <div className="kpi-row" style={{ margin: "12px 0" }}>
        <div className="kpi"><span>Your share</span><strong>{fmt(current.myShare)}</strong></div>
        <div className="kpi"><span>Friends' part</span><strong>{fmt(current.friendsPart)}</strong><small>from splits</small></div>
      </div>

      {current.spends.length > 0 && (
        <>
          <button className="linkbtn small" onClick={() => setShowSpends(!showSpends)} aria-expanded={showSpends}>
            {showSpends ? "Hide spends ▴" : `Show ${current.spends.length} spend${current.spends.length === 1 ? "" : "s"} ▾`}
          </button>
          {showSpends && (
            <div className="drop-body">
              <TxnList compact items={current.spends} />
            </div>
          )}
        </>
      )}

      <hr className="sep" />
      <h3 style={{ marginTop: 0 }}>Last payment</h3>
      {last?.payment ? (
        <div className="pay-row">
          <div className="spread">
            <span>
              <strong>{fmt(last.payment.amount)}</strong> <span className="muted small">on {day(last.payment.paid_at)}</span>
            </span>
          </div>
          <div className="small muted">
            Tracked for that period: {fmt(last.total)} ({last.spends.length} spend{last.spends.length === 1 ? "" : "s"}
            {last.from ? ` since ${day(last.from.paid_at)}` : ""})
          </div>
          <TallyLine c={last} fmt={fmt} />
          {!tallies(last) && last.diff! > 0 && (
            <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setMatching(true)}>
              🔎 Find the missing spends
            </button>
          )}
          {!tallies(last) && (
            <p className="small muted" style={{ margin: "6px 0 0" }}>
              {last.diff! > 0
                ? `Spends the app doesn't have (an SMS that never arrived, fees or interest)${!last.from && firstSpend ? `, or spends from before ${day(firstSpend.received_at)} when tracking started` : ""}.`
                : "A part payment, or spends that fall into the next statement."}
            </p>
          )}
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          No payment yet. When you pay the bill, the bank's “payment received” SMS is recorded here automatically, or record it yourself.
        </p>
      )}

      {past.length > 1 && (
        <details className="small" style={{ marginTop: 10 }}>
          <summary>Earlier payments ({past.length - 1})</summary>
          <ul className="pay-history">
            {past.slice(1).map((c) => (
              <li key={c.payment!.id}>
                <span>{day(c.payment!.paid_at)}</span>
                <span className="tnum">{fmt(c.payment!.amount)}</span>
                <span className={`tnum ${tallies(c) ? "ok" : "off"}`}>{tallies(c) ? "✓" : `${c.diff! > 0 ? "+" : "−"}${fmt(Math.abs(c.diff!))}`}</span>
                <button className="linkbtn small" onClick={() => confirm("Remove this payment?") && apply((d) => deleteCardPayment(d, c.payment!.id))}>Remove</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {matching && last?.payment && <MatchPayment card={card} cycle={last} fmt={fmt} onClose={() => setMatching(false)} />}

      <div style={{ marginTop: 12 }}>
        {paying ? (
          <div className="stack">
            <div className="row">
              <input className="input grow" inputMode="decimal" placeholder="Amount paid" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} aria-label="Amount paid" />
              <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Paid on" style={{ width: 150 }} />
            </div>
            <div className="row">
              <button className="btn sm primary" disabled={!Number(amount)} onClick={record}>Save payment</button>
              <button className="btn sm" onClick={() => setPaying(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="spread">
            <button className="btn sm" onClick={() => setPaying(true)}>＋ Record a payment</button>
            <button
              className="linkbtn small"
              style={{ color: "var(--danger)" }}
              onClick={() => {
                if (!confirm(`Remove ${card.name}? Its expenses stay, they just won't be on a card.`)) return;
                apply((d) => removeCard(d, card.key));
                toast(`Removed ${card.name}`);
              }}
            >
              Remove this card
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function CardsView({ fmt }: { fmt: (n: number) => string }) {
  const { data } = useStore();
  const cards = data.cards ?? [];
  if (!cards.length) {
    return (
      <div className="card empty">
        <div className="big">💳</div>
        <p>No card spends found in your expenses yet.</p>
        <p className="small">
          Card spends are picked up automatically from SMS like “Spent Rs.899 On HDFC Bank Card 2942 At …”, and bill payments from “PAYMENT OF Rs. …
          RECEIVED TOWARDS YOUR CREDIT CARD”. Card SMS you already had are picked up too.
        </p>
      </div>
    );
  }
  return (
    <>
      {cards.map((c) => (
        <CardPanel key={c.key} card={c} fmt={fmt} />
      ))}
      <p className="small muted center">Card spends still get a category and can be split like any other expense; the card is tracked alongside, not as a category.</p>
    </>
  );
}
