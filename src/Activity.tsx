import { useCallback, useEffect, useState } from "react";
import { api, type ActivityFilter, type ActivityItem, type User } from "./api";
import { errMsg } from "./shared";

const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: "changes", label: "Changes" },
  { id: "deleted", label: "Deleted items" },
  { id: "logins", label: "Logins" },
  { id: "students", label: "Student progress" },
  { id: "moderation", label: "Moderation" },
];

const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function Activity({ user, onBack }: { user: User; onBack: () => void }) {
  const [filter, setFilter] = useState<ActivityFilter>("changes");
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (f: ActivityFilter) => {
    setBusy(true);
    try { const r = await api.activity(f); setItems(r.items); setNext(r.next); setMsg(""); }
    catch (x) { setMsg(errMsg(x)); }
    setBusy(false);
  }, []);
  useEffect(() => { setOk(""); load(filter); }, [filter, load]);

  async function more() {
    if (next === null) return;
    setBusy(true);
    try { const r = await api.activity(filter, next); setItems((a) => [...a, ...r.items]); setNext(r.next); }
    catch (x) { setMsg(errMsg(x)); }
    setBusy(false);
  }

  async function restore(it: ActivityItem) {
    if (!confirm(`Restore this?\n\n${it.what}: ${it.detail}`)) return;
    setOk(""); setMsg("");
    try {
      await api.restoreActivity(it.id);
      setItems((a) => a.map((x) => (x.id === it.id ? { ...x, restorable: false, restored: true } : x)));
      setOk("Restored.");
    } catch (x) { setMsg(errMsg(x)); }
  }

  return (
    <div className="wrap">
      <div className="top">
        <h2>🕘 Activity</h2>
        <button className="btn alt" onClick={onBack}>← Back</button>
      </div>
      <p className="mut">{user.role === "admin" ? "Everything staff and students did." : "Only things you did."} Deleted items can be restored once.</p>

      <div className="langs" role="group" aria-label="Filter">
        {FILTERS.map((f) => (
          <button key={f.id} className={`btn alt sm${filter === f.id ? " on" : ""}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
      </div>

      <div className="err" role="alert">{msg}</div>
      {ok && <p role="status"><b>{ok}</b></p>}

      <div className="card">
        {items.length === 0 && !busy && <p className="mut">Nothing here yet.</p>}
        {items.map((it) => (
          <div className="row" key={it.id}>
            <span>
              <b>{it.what}</b>{it.detail ? `: ${it.detail}` : ""}
              <br /><span className="mut">{it.who} · {when(it.at)}</span>
            </span>
            {it.restorable && <button className="btn sm" onClick={() => restore(it)}>↩ Restore</button>}
            {it.restored && <span className="tag">Restored</span>}
          </div>
        ))}
        {busy && <p className="mut">Loading…</p>}
        {next !== null && !busy && <button className="btn alt sm" onClick={more}>Show older</button>}
      </div>
    </div>
  );
}
