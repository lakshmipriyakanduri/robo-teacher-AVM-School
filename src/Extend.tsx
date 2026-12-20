import { useCallback, useEffect, useState, type FormEvent } from "react";
import { LessonPanel } from "./Lesson";
import { api, ApiError, type ExtKind, type ExtLang, type ExtList, type ExtPreview, type Extension } from "./api";

const errMsg = (x: unknown) => (x instanceof ApiError ? x.message : "Network problem. Try again.");
const KIND: Record<ExtKind, string> = { note: "📝 Teacher note", example: "🌾 Local example", reference_text: "📄 Reference text", file: "📎 File" };
const LANG: Record<ExtLang, string> = { all: "All languages", en: "English", te: "Telugu", hi: "Hindi" };
const HINT: Record<Exclude<ExtKind, "file">, string> = {
  note: "Extra points or a focus area, for example: “Stress the difference between numerator and denominator.”",
  example: "A local example, for example: “Share a paddy harvest equally among 4 farmers in Telangana.”",
  reference_text: "Paste text from a book or worksheet. It is used as background material only.",
};

export default function Extend({ topicId }: { topicId: string }) {
  const [data, setData] = useState<ExtList | null>(null);
  const [msg, setMsg] = useState("");
  const [note, setNote] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api.extensions(topicId)); setMsg(""); } catch (x) { setMsg(errMsg(x)); }
  }, [topicId]);
  useEffect(() => { load(); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    try { await fn(); setMsg(""); } catch (x) { setMsg(errMsg(x)); }
    await load();
  }

  return (
    <div className="ext">
      <b>✨ Extend this topic</b>
      <p className="mut">
        Anything added here is given to the AI teacher when it writes the lesson. Saving a change clears the old lesson so it is rewritten.
        {data && <> Used {data.totalChars.toLocaleString()} of {data.limits.total.toLocaleString()} characters.</>}
      </p>
      <div className="err" role="alert">{msg}</div>
      {note && <p className="ok" role="status">{note}</p>}

      {data?.extensions.length === 0 && <p className="mut">Nothing added yet.</p>}
      {data?.extensions.map((e) => <Item key={e.id} e={e}
        onSave={(content, language) => act(() => api.editExtension(e.id, { content, language }))}
        onDelete={() => { if (confirm("Delete this extension?")) act(() => api.deleteExtension(e.id)); }} />)}

      <AddText onAdd={(kind, content, language) => act(async () => { await api.addExtension({ topic_id: topicId, kind, content, language }); setNote(""); })} />
      <Upload onUpload={(file, language) => act(async () => {
        const r = await api.uploadExtension(topicId, language, file);
        setNote(r.truncated ? "File added. It was long, so only the first part was kept." : "File added. Check the extracted text below.");
      })} />

      <button className="btn alt" onClick={() => setShowPreview(!showPreview)}>{showPreview ? "Close preview" : "👁 Preview as student"}</button>
      {showPreview && <Preview topicId={topicId} key={data?.totalChars} />}
    </div>
  );
}

function Item({ e, onSave, onDelete }: { e: Extension; onSave: (content: string, language: ExtLang) => void; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(e.content);
  const [lang, setLang] = useState<ExtLang>(e.language);
  return (
    <div className="item">
      <span className="tag">{KIND[e.kind]}</span><span className="tag">{LANG[e.language]}</span>
      {e.source_name && <span className="mut"> {e.source_name}</span>}
      {e.created_by_name && <span className="mut"> · by {e.created_by_name}</span>}
      {editing ? (
        <form onSubmit={(ev) => { ev.preventDefault(); onSave(text, lang); setEditing(false); }}>
          <textarea value={text} onChange={(ev) => setText(ev.target.value)} aria-label="Extension text" />
          <select value={lang} onChange={(ev) => setLang(ev.target.value as ExtLang)} aria-label="Language">
            {(Object.keys(LANG) as ExtLang[]).map((l) => <option key={l} value={l}>{LANG[l]}</option>)}
          </select>
          <button className="btn sm">Save</button>
          <button type="button" className="btn alt sm" onClick={() => { setEditing(false); setText(e.content); setLang(e.language); }}>Cancel</button>
        </form>
      ) : (<>
        <pre>{e.content.length > 400 ? e.content.slice(0, 400) + "…" : e.content}</pre>
        {e.content.length > 400 && <span className="mut">{e.content.length.toLocaleString()} characters. </span>}
        <button className="btn alt sm" onClick={() => setEditing(true)}>Edit</button>
        <button className="btn danger sm" onClick={onDelete}>Delete</button>
      </>)}
    </div>
  );
}

function AddText({ onAdd }: { onAdd: (kind: Exclude<ExtKind, "file">, content: string, language: ExtLang) => Promise<void> }) {
  const [kind, setKind] = useState<Exclude<ExtKind, "file">>("note");
  const [lang, setLang] = useState<ExtLang>("all");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    await onAdd(kind, text, lang);
    setText(""); setBusy(false);
  }
  return (
    <form onSubmit={submit} style={{ marginTop: 8 }}>
      <div className="grid">
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Type">
          <option value="note">{KIND.note}</option><option value="example">{KIND.example}</option><option value="reference_text">{KIND.reference_text}</option>
        </select>
        <select value={lang} onChange={(e) => setLang(e.target.value as ExtLang)} aria-label="Applies to language">
          {(Object.keys(LANG) as ExtLang[]).map((l) => <option key={l} value={l}>{LANG[l]}</option>)}
        </select>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={HINT[kind]} aria-label="Extension text" />
      <button className="btn sm" disabled={busy || !text.trim()}>{busy ? "Saving…" : "＋ Add"}</button>
    </form>
  );
}

function Upload({ onUpload }: { onUpload: (file: File, language: ExtLang) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [lang, setLang] = useState<ExtLang>("all");
  const [busy, setBusy] = useState(false);
  return (
    <div style={{ margin: "8px 0" }}>
      <label>Or upload a PDF or TXT (up to 4 MB). The text is read on the server.</label>
      <div className="inl">
        <input type="file" accept=".pdf,.txt,application/pdf,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Choose file" />
        <select value={lang} onChange={(e) => setLang(e.target.value as ExtLang)} aria-label="File language" style={{ width: "auto" }}>
          {(Object.keys(LANG) as ExtLang[]).map((l) => <option key={l} value={l}>{LANG[l]}</option>)}
        </select>
        <button className="btn sm" disabled={!file || busy} onClick={async () => { setBusy(true); await onUpload(file!, lang); setFile(null); setBusy(false); }}>
          {busy ? "Reading…" : "⬆ Upload"}
        </button>
      </div>
    </div>
  );
}

function Preview({ topicId }: { topicId: string }) {
  const [language, setLanguage] = useState<"en" | "te" | "hi">("en");
  const [p, setP] = useState<ExtPreview | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    setP(null);
    api.previewExtensions(topicId, language).then(setP).catch((x) => setErr(errMsg(x)));
  }, [topicId, language]);
  return (
    <div className="card">
      <div className="tabs">
        {(["en", "te", "hi"] as const).map((l) => <button key={l} className={`btn alt sm${language === l ? " on" : ""}`} onClick={() => setLanguage(l)}>{LANG[l]}</button>)}
      </div>
      <div className="err" role="alert">{err}</div>
      <LessonPanel topicId={topicId} language={language} />
      {p && (
        <details>
          <summary className="mut">What the AI was given for {LANG[p.language]} ({p.extensions.length} extension{p.extensions.length === 1 ? "" : "s"})</summary>
          {p.extensions.map((e) => <div className="item" key={e.id}><span className="tag">{KIND[e.kind]}</span><pre>{e.content.length > 600 ? e.content.slice(0, 600) + "…" : e.content}</pre></div>)}
        </details>
      )}
    </div>
  );
}
