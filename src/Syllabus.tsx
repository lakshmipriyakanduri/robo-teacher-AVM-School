import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type ClassRow, type Subject, type Topic } from "./api";
import Extend from "./Extend";

const errMsg = (x: unknown) => (x instanceof ApiError ? x.message : "Network problem. Try again.");
const PICKS = ["📘", "🔢", "📖", "🔬", "🌍", "💻", "🎨", "🎵", "⚽", "🕊️", "🧪", "🗣️"];

function move<T extends { id: string }>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = list.slice();
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

export default function Syllabus({ onBack }: { onBack: () => void }) {
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [classId, setClassId] = useState("");
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [note, setNote] = useState("");
  const [dragSub, setDragSub] = useState<string | null>(null);
  const [overSub, setOverSub] = useState<string | null>(null);
  const [dragTop, setDragTop] = useState<string | null>(null);
  const [overTop, setOverTop] = useState<string | null>(null);
  const [extendId, setExtendId] = useState<string | null>(null);

  const load = useCallback(async (id = classId) => {
    if (!id) return;
    try { setSubjects((await api.syllabus(id)).subjects); setMsg(""); } catch (x) { setMsg(errMsg(x)); }
  }, [classId]);

  useEffect(() => {
    api.classes().then((r) => { setClasses(r.classes); setClassId(r.classes[0]?.id ?? ""); }).catch((x) => setMsg(errMsg(x)));
  }, []);
  useEffect(() => { setSubjects([]); setOpen(null); setNote(""); load(); }, [classId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Run a change; on any failure show the message and reload the truth from the server. */
  async function act(fn: () => Promise<unknown>) {
    try { await fn(); setMsg(""); } catch (x) { setMsg(errMsg(x)); }
    await load();
  }

  const reorderSubjects = (next: Subject[]) => { setSubjects(next); return act(() => api.reorderSubjects(classId, next.map((s) => s.id))); };
  const reorderTopics = (sid: string, topics: Topic[]) => {
    setSubjects((all) => all.map((s) => (s.id === sid ? { ...s, topics } : s)));
    return act(() => api.reorderTopics(sid, topics.map((t) => t.id)));
  };

  return (
    <div className="wrap">
      <div className="top">
        <h2>📚 Syllabus</h2>
        <button className="btn alt" onClick={onBack}>← Back</button>
      </div>
      <div className="err" role="alert">{msg}</div>
      {note && <p className="ok" role="status">{note}</p>}

      <div className="card">
        <label htmlFor="cls">Class</label>
        <select id="cls" value={classId} onChange={(e) => setClassId(e.target.value)}>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <AddSubject onAdd={(name, icon) => act(async () => { const r = await api.addSubject(classId, name, icon); setOpen(r.subject.id); })} />
      </div>

      <div className="card">
        {subjects.length === 0 && <p className="mut">No subjects in this class yet.</p>}
        {subjects.map((s, si) => (
          <div key={s.id} className={`sub${s.is_active ? "" : " hid"}${overSub === s.id && dragSub !== s.id ? " over" : ""}`}
            draggable={dragSub === s.id}
            onDragStart={() => setDragSub(s.id)}
            onDragOver={(e) => { if (dragSub) { e.preventDefault(); setOverSub(s.id); } }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragSub && dragSub !== s.id) reorderSubjects(move(subjects, subjects.findIndex((x) => x.id === dragSub), si));
              setDragSub(null); setOverSub(null);
            }}
            onDragEnd={() => { setDragSub(null); setOverSub(null); }}>
            <SubjectHeader s={s} isOpen={open === s.id}
              onGrab={() => setDragSub(s.id)} onRelease={() => setDragSub(null)}
              onToggleOpen={() => setOpen(open === s.id ? null : s.id)}
              onUp={() => reorderSubjects(move(subjects, si, si - 1))} onDown={() => reorderSubjects(move(subjects, si, si + 1))}
              onSave={(name, icon) => act(() => api.editSubject(s.id, { name, icon }))}
              onToggle={() => act(() => api.editSubject(s.id, { is_active: !s.is_active }))}
              onDelete={() => {
                if (confirm(`Delete “${s.name}” and its ${s.topics.length} topic(s)? An admin can restore it from the audit log.`)) act(() => api.deleteSubject(s.id));
              }} />
            {open === s.id && (
              <div>
                {s.topics.length === 0 && <p className="mut">No topics yet.</p>}
                {s.topics.map((t, ti) => (
                  <div key={t.id}>
                  <TopicRow t={t} extendOpen={extendId === t.id} onExtend={() => setExtendId(extendId === t.id ? null : t.id)} over={overTop === t.id && dragTop !== t.id}
                    onGrab={() => setDragTop(t.id)} onRelease={() => setDragTop(null)}
                    dragging={dragTop === t.id}
                    onDragOver={(e) => { if (dragTop) { e.preventDefault(); setOverTop(t.id); } }}
                    onDrop={() => {
                      if (dragTop && dragTop !== t.id) reorderTopics(s.id, move(s.topics, s.topics.findIndex((x) => x.id === dragTop), ti));
                      setDragTop(null); setOverTop(null);
                    }}
                    onDragEnd={() => { setDragTop(null); setOverTop(null); }}
                    onUp={() => reorderTopics(s.id, move(s.topics, ti, ti - 1))} onDown={() => reorderTopics(s.id, move(s.topics, ti, ti + 1))}
                    onSave={(title) => act(() => api.editTopic(t.id, { title }))}
                    onToggle={() => act(() => api.editTopic(t.id, { is_active: !t.is_active }))}
                    onDelete={() => { if (confirm(`Delete topic “${t.title}”?`)) act(() => api.deleteTopic(t.id)); }} />
                  {extendId === t.id && <Extend topicId={t.id} />}
                  </div>
                ))}
                <AddTopic onAdd={(title) => act(() => api.addTopic(s.id, title))} />
              </div>
            )}
          </div>
        ))}
      </div>

      {classId && classes.length > 1 && (
        <CopyPanel classes={classes} fromId={classId} onDone={(r, toName) => {
          setNote(`Copied ${r.subjects_copied} subject(s) and ${r.topics_copied} topic(s) to Class ${toName}.` +
            (r.subjects_skipped ? ` Skipped ${r.subjects_skipped} that already exist there.` : ""));
        }} onError={setMsg} />
      )}
    </div>
  );
}

function SubjectHeader(p: {
  s: Subject; isOpen: boolean; onGrab: () => void; onRelease: () => void; onToggleOpen: () => void;
  onUp: () => void; onDown: () => void; onSave: (name: string, icon: string) => void; onToggle: () => void; onDelete: () => void;
}) {
  const { s } = p;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(s.name);
  const [icon, setIcon] = useState(s.icon);
  if (editing)
    return (
      <form className="inl" onSubmit={(e) => { e.preventDefault(); p.onSave(name, icon); setEditing(false); }}>
        <input className="em" value={icon} onChange={(e) => setIcon(e.target.value)} aria-label="Emoji icon" />
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Subject name" />
        <button className="btn sm">Save</button>
        <button type="button" className="btn alt sm" onClick={() => { setEditing(false); setName(s.name); setIcon(s.icon); }}>Cancel</button>
      </form>
    );
  return (
    <div className="row">
      <div>
        <span className="grip" title="Drag to reorder" aria-hidden="true" onMouseDown={p.onGrab} onMouseUp={p.onRelease}>⠿</span>
        <b>{s.icon} {s.name}</b> <span className="tag">{s.topics.length} topics</span>
        {!s.is_active && <span className="tag off">hidden from students</span>}
      </div>
      <div>
        <button className="btn alt sm" onClick={p.onUp} aria-label="Move up">▲</button>
        <button className="btn alt sm" onClick={p.onDown} aria-label="Move down">▼</button>
        <button className="btn alt sm" onClick={p.onToggleOpen}>{p.isOpen ? "Hide topics" : "Topics"}</button>
        <button className="btn alt sm" onClick={() => setEditing(true)}>Rename</button>
        <button className="btn alt sm" onClick={p.onToggle}>{s.is_active ? "Hide" : "Show"}</button>
        <button className="btn danger sm" onClick={p.onDelete}>Delete</button>
      </div>
    </div>
  );
}

function TopicRow(p: {
  t: Topic; extendOpen: boolean; onExtend: () => void; over: boolean; dragging: boolean; onGrab: () => void; onRelease: () => void;
  onDragOver: (e: React.DragEvent) => void; onDrop: () => void; onDragEnd: () => void;
  onUp: () => void; onDown: () => void; onSave: (title: string) => void; onToggle: () => void; onDelete: () => void;
}) {
  const { t } = p;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(t.title);
  return (
    <div className={`topic${p.over ? " over" : ""}`} style={t.is_active ? undefined : { opacity: 0.65 }}
      draggable={p.dragging} onDragOver={p.onDragOver} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); p.onDrop(); }} onDragEnd={p.onDragEnd}
      onDragStart={(e) => e.stopPropagation()}>
      {editing ? (
        <form className="inl" style={{ width: "100%" }} onSubmit={(e) => { e.preventDefault(); p.onSave(title); setEditing(false); }}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} aria-label="Topic title" />
          <button className="btn sm">Save</button>
          <button type="button" className="btn alt sm" onClick={() => { setEditing(false); setTitle(t.title); }}>Cancel</button>
        </form>
      ) : (<>
        <span>
          <span className="grip" title="Drag to reorder" aria-hidden="true" onMouseDown={p.onGrab} onMouseUp={p.onRelease}>⠿</span>
          {t.title} {!t.is_active && <span className="tag off">hidden</span>}
        </span>
        <span>
          <button className="btn alt sm" onClick={p.onUp} aria-label="Move up">▲</button>
          <button className="btn alt sm" onClick={p.onDown} aria-label="Move down">▼</button>
          <button className="btn sm" onClick={p.onExtend}>{p.extendOpen ? "Close" : "✨ Extend"}</button>
          <button className="btn alt sm" onClick={() => setEditing(true)}>Rename</button>
          <button className="btn alt sm" onClick={p.onToggle}>{t.is_active ? "Hide" : "Show"}</button>
          <button className="btn danger sm" onClick={p.onDelete}>Delete</button>
        </span>
      </>)}
    </div>
  );
}

function AddSubject({ onAdd }: { onAdd: (name: string, icon: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("📘");
  const [showPicks, setShowPicks] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await onAdd(name, icon);
    setName("");
  }
  return (
    <form onSubmit={submit}>
      <label htmlFor="sn">Add a subject (for example Computer Science)</label>
      <div className="inl">
        <input className="em" value={icon} onChange={(e) => setIcon(e.target.value)} onFocus={() => setShowPicks(true)} aria-label="Emoji icon" />
        <input id="sn" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Subject name" />
        <button className="btn sm">＋ Add</button>
      </div>
      {showPicks && <div className="picks">{PICKS.map((e) => <button type="button" key={e} onClick={() => setIcon(e)}>{e}</button>)}</div>}
    </form>
  );
}

function AddTopic({ onAdd }: { onAdd: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState("");
  return (
    <form className="inl" style={{ marginTop: 8 }} onSubmit={async (e) => { e.preventDefault(); if (!title.trim()) return; await onAdd(title); setTitle(""); }}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="New topic title" aria-label="New topic title" />
      <button className="btn sm">＋ Add topic</button>
    </form>
  );
}

function CopyPanel(p: { classes: ClassRow[]; fromId: string; onDone: (r: import("./api").CopyResult, toName: string) => void; onError: (m: string) => void }) {
  const others = p.classes.filter((c) => c.id !== p.fromId);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const from = p.classes.find((c) => c.id === p.fromId);
  const target = others.find((c) => c.id === to);
  async function run() {
    if (!target || !confirm(`Copy all subjects and topics of Class ${from?.name} into Class ${target.name}? Subjects already there are left alone.`)) return;
    setBusy(true);
    try { p.onDone(await api.copySyllabus(p.fromId, target.id), target.name); } catch (x) { p.onError(errMsg(x)); }
    setBusy(false);
  }
  return (
    <div className="card">
      <b>Copy this syllabus to another class</b>
      <p className="mut">Copies subjects and topics (not teacher extensions).</p>
      <div className="inl">
        <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Copy into class">
          <option value="">Copy Class {from?.name} into…</option>
          {others.map((c) => <option key={c.id} value={c.id}>Class {c.name}</option>)}
        </select>
        <button className="btn" disabled={!to || busy} onClick={run}>{busy ? "Copying…" : "Copy"}</button>
      </div>
    </div>
  );
}
