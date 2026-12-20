import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type ClassRow, type User } from "./api";
import { errMsg } from "./shared";

export default function Classes({ user, onBack }: { user: User; onBack: () => void }) {
  const admin = user.role === "admin";
  const [rows, setRows] = useState<ClassRow[]>([]);
  const [name, setName] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try { setRows((await api.classes()).classes); } catch (x) { setMsg(errMsg(x)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setMsg("");
    try { await fn(); await load(); return true; } catch (x) { setMsg(errMsg(x)); return false; }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (name.trim() && (await act(() => api.addClass(name)))) setName("");
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (editId && (await act(() => api.renameClass(editId, editName)))) setEditId(null);
  }
  const del = (c: ClassRow) => {
    if (!confirm(`Delete class “${c.name}”? An admin can restore it from the Activity screen.`)) return;
    return act(() => api.deleteClass(c.id));
  };

  return (
    <div className="wrap">
      <div className="top">
        <h2>🏫 Classes</h2>
        <button className="btn alt" onClick={onBack}>← Back</button>
      </div>
      <div className="err" role="alert">{msg}</div>

      {admin && (
        <form className="card inl" onSubmit={add}>
          <input placeholder="New class name, e.g. 11" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} aria-label="New class name" />
          <button className="btn">Add class</button>
        </form>
      )}

      <div className="card">
        {rows.map((c) => (
          <div className="row" key={c.id}>
            {editId === c.id ? (
              <form className="inl" onSubmit={save}>
                <input value={editName} maxLength={30} onChange={(e) => setEditName(e.target.value)} aria-label="Class name" autoFocus />
                <button className="btn sm">Save</button>
                <button type="button" className="btn alt sm" onClick={() => setEditId(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span>
                  <b>{c.name}</b>{" "}
                  <span className="tag">{c.students ?? 0} students</span>
                  <span className="tag">{c.subjects ?? 0} subjects</span>
                </span>
                {admin && (
                  <span>
                    <button className="btn alt sm" onClick={() => { setEditId(c.id); setEditName(c.name); }}>Rename</button>
                    <button className="btn danger sm" onClick={() => del(c)} disabled={(c.students ?? 0) > 0 || (c.subjects ?? 0) > 0}
                      title={(c.students ?? 0) + (c.subjects ?? 0) > 0 ? "Only empty classes can be deleted" : undefined}>Delete</button>
                  </span>
                )}
              </>
            )}
          </div>
        ))}
        {rows.length === 0 && <p className="mut">No classes.</p>}
      </div>
      {!admin && <p className="mut">Only an admin can add, rename or delete classes.</p>}
    </div>
  );
}
