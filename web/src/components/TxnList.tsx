import { useMemo, useState } from "react";
import type { Transaction } from "../../../shared/types";
import { dayLabel, money } from "../lib/format";
import { catsOf } from "../lib/cats";
import { useStore } from "../store";
import { Modal } from "./Modal";
import { ReviewForm } from "./ReviewForm";

/** Expenses grouped by day; tap one to edit it. */
/** One pill per friend on a split: green once they've paid you back, dark until then. */
export function FriendPills({ t }: { t: Transaction }) {
  const names = (t.split_with ?? "").split(",").map((n) => n.trim()).filter(Boolean);
  const list = names.length ? names : ["Friends"];
  const paid = new Set(t.settled_by ?? (t.settled ? list.map((n) => n.toLowerCase()) : []));
  return (
    <span className="friend-pills">
      {list.map((n) => {
        const ok = paid.has(n.toLowerCase());
        return (
          <span key={n} className={`friend-pill ${ok ? "paid" : "unpaid"}`} title={ok ? `${n} paid you back` : `${n} hasn't paid yet`}>
            {ok ? "✓ " : ""}
            {n}
          </span>
        );
      })}
    </span>
  );
}

/**
 * Expenses grouped by day; tap one to edit it.
 * `compact`: one short list (date on each row), used inside dropdowns.
 */
export function TxnList({ items, empty, compact = false }: { items: Transaction[]; empty?: React.ReactNode; compact?: boolean }) {
  const { categories, toast } = useStore();
  const [editing, setEditing] = useState<Transaction | null>(null);
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const groups = useMemo(() => {
    const out: { day: string; items: Transaction[] }[] = [];
    for (const t of items) {
      const day = new Date(t.received_at).toDateString();
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(t);
      else out.push({ day, items: [t] });
    }
    return out;
  }, [items]);

  if (!items.length) return <>{empty ?? null}</>;

  const editor = editing && (
    <Modal title="Edit expense" onClose={() => setEditing(null)}>
      <ReviewForm
        key={editing.id}
        txn={editing}
        mode="edit"
        onSaved={() => {
          setEditing(null);
          toast("Saved");
        }}
        onReopened={() => {
          setEditing(null);
          toast("Moved back to review");
        }}
        onDeleted={() => {
          setEditing(null);
          toast("Deleted");
        }}
      />
    </Modal>
  );

  if (compact) {
    return (
      <>
        <ul className="mini-txns">
          {items.map((t) => (
            <li key={t.id}>
              <button onClick={() => setEditing(t)}>
                <span className="mt-date">{new Date(t.received_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
                <span className="mt-name">
                  {t.merchant}
                  {t.card && <span className="pill card">💳</span>}
                  {t.kind === "split" && <FriendPills t={t} />}
                </span>
                <span className="mt-amt tnum">{money(t.my_share ?? t.amount, t.currency)}</span>
              </button>
            </li>
          ))}
        </ul>
        {editor}
      </>
    );
  }

  return (
    <>
      {groups.map((g) => (
        <section key={g.day}>
          <div className="day-head">{dayLabel(g.items[0].received_at)}</div>
          <div className="txn-list">
            {g.items.map((t) => {
              const cs = catsOf(t).map((id) => catById.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
              const c = cs[0];
              return (
                <button key={t.id} className="txn-row" onClick={() => setEditing(t)}>
                  <span className="avatar" style={{ background: c ? `color-mix(in srgb, var(--c-${c.color}) 18%, var(--surface))` : undefined }} aria-hidden>
                    {c?.emoji ?? "🧾"}
                  </span>
                  <span className="grow">
                    <div className="title">{t.merchant}</div>
                    <div className="sub">
                      {cs.length ? cs.map((x) => x.name).join(" + ") : "Uncategorized"}
                      {t.card && <span className="pill card">💳 {t.card.replace(/^.* /, "••")}</span>}
                      {!t.card && t.paid_with && <span className="pill card">{t.paid_with}</span>}
                      {t.kind === "split" && <FriendPills t={t} />}
                    </div>
                  </span>
                  <span className="amt tnum">
                    {money(t.my_share ?? t.amount, t.currency)}
                    {t.kind === "split" && <small>of {money(t.amount, t.currency)}</small>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {editor}
    </>
  );
}
