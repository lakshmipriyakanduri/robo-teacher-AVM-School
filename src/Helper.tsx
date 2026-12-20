import { useState } from "react";
import { api, type HelperMode, type HelperReply, type LessonLang } from "./api";
import { errMsg, LangPicker, Speak } from "./shared";

const MODES: { id: HelperMode; label: string; hint: string; ph: string }[] = [
  { id: "ask", label: "❓ Ask", hint: "Ask Robo Teacher a question about what you are learning.", ph: "Why is the sky blue?" },
  { id: "translate", label: "🔤 Translate", hint: "Type English, Telugu or Hindi. Pick the language you want below.", ph: "Good morning, how are you?" },
  { id: "grammar", label: "✏️ Grammar", hint: "Type an English sentence. Robo Teacher will check it.", ph: "She go to school yesterday." },
];
const OUT_LABEL: Record<HelperMode, string> = { ask: "Answer in", translate: "Translate into", grammar: "Explain in" };

/** Ask, Translate and Grammar. `topicId` (optional) tells Ask which lesson the child is on. */
export default function Helper({ topicId, initialLang }: { topicId?: string; initialLang: LessonLang }) {
  const [mode, setMode] = useState<HelperMode>("ask");
  const [lang, setLang] = useState<LessonLang>(initialLang);
  const [text, setText] = useState("");
  const [reply, setReply] = useState<HelperReply | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const m = MODES.find((x) => x.id === mode)!;

  async function go() {
    setErr(""); setReply(null); setBusy(true);
    try { setReply(await api.helper({ mode, text, language: lang, topic_id: mode === "ask" ? topicId : undefined })); }
    catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }
  const out = reply?.answer ?? reply?.translation ?? null;
  const outLang: LessonLang = mode === "grammar" ? "en" : lang;

  return (
    <div>
      <div className="tabs2" role="tablist">
        {MODES.map((x) => <button key={x.id} role="tab" aria-selected={mode === x.id} className={`btn alt sm${mode === x.id ? " on" : ""}`} onClick={() => { setMode(x.id); setReply(null); setErr(""); }}>{x.label}</button>)}
      </div>
      <p className="mut">{m.hint}</p>
      <label htmlFor="ht">Your text</label>
      <textarea id="ht" style={{ fontFamily: "inherit", fontSize: "1rem" }} maxLength={300} value={text} placeholder={m.ph} onChange={(e) => setText(e.target.value)} />
      <div className="mut">{text.length}/300</div>
      <p className="mut" style={{ marginBottom: 2 }}>{OUT_LABEL[mode]}:</p>
      <LangPicker lang={lang} onChange={setLang} />
      <div className="err" role="alert">{err}</div>
      <button className="btn" disabled={busy || text.trim().length < 2} onClick={go}>{busy ? "Thinking…" : "Go"}</button>
      {reply && (
        <div className="reply" role="status">
          {mode === "grammar" ? (
            <>
              <b>{reply.is_correct ? "✅ That is correct!" : "✏️ Here is a better way:"}</b>
              <div className="big">{reply.corrected}</div>
              <p>{reply.explanation}</p>
              {reply.corrected && <Speak text={reply.corrected} lang="en" />}
            </>
          ) : (
            <>
              <div>{out}</div>
              {out && <Speak text={out} lang={outLang} />}
            </>
          )}
        </div>
      )}
      <p className="mut">Robo Teacher can make mistakes. If something looks wrong, ask your teacher.</p>
    </div>
  );
}
