import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type LessonData, type LessonLang, type LessonState } from "./api";

const errMsg = (x: unknown) => (x instanceof ApiError ? x.message : "Network problem. Try again.");

/**
 * Pictures are shown through <img>, never injected as HTML. The server has already rebuilt each SVG from an
 * allow-list, and an SVG inside <img> cannot run scripts or load anything, so this is a second, independent safeguard.
 */
const svgSrc = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** Read-only lesson display. Used for the staff preview now and for students in the next phase. */
export function LessonView({ lesson, showAnswers }: { lesson: LessonData; showAnswers: boolean }) {
  return (
    <div className="lesson">
      <h3>{lesson.title}</h3>
      <p style={{ whiteSpace: "pre-wrap" }}>{lesson.explanation}</p>
      {lesson.pictures.length > 0 && (
        <div className="pics">
          {lesson.pictures.map((p, i) => (
            <figure key={i}><img src={svgSrc(p.svg)} alt={p.caption} /><figcaption className="mut">{p.caption}</figcaption></figure>
          ))}
        </div>
      )}
      <h4>📖 Story</h4>
      <p style={{ whiteSpace: "pre-wrap" }}>{lesson.story}</p>
      <h4>🎬 Video scenes</h4>
      {lesson.scenes.map((s, i) => (
        <div className="scene" key={i}><span className="em">{s.emoji}</span><div><b>{i + 1}. {s.title}</b><br />{s.narration}</div></div>
      ))}
      <h4>❓ Quiz</h4>
      {lesson.quiz.map((q, i) => (
        <div className="item" key={i}>
          <p><b>{i + 1}. {q.question}</b></p>
          <ol type="A" style={{ margin: 0 }}>
            {q.options.map((o, j) => <li key={j} className={showAnswers && q.answer_index === j ? "ok" : undefined}>{o}</li>)}
          </ol>
          {showAnswers && q.explanation && <p className="mut">{q.explanation}</p>}
        </div>
      ))}
    </div>
  );
}

/** Staff panel: shows the lesson state for one language, starts writing, rewrites and approves. */
export function LessonPanel({ topicId, language }: { topicId: string; language: LessonLang }) {
  const [state, setState] = useState<LessonState | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  /** Poll every 4 seconds while the background writer is working (up to ~10 minutes). */
  const poll = useCallback(async (first: LessonState) => {
    let s = first;
    for (let i = 0; i < 150 && alive.current && s.status === "generating"; i++) {
      setState(s);
      await new Promise((r) => setTimeout(r, 4000));
      try { s = await api.lessonState(topicId, language); } catch (x) { if (alive.current) setErr(errMsg(x)); return; }
    }
    if (alive.current) setState(s);
  }, [topicId, language]);

  useEffect(() => {
    setState(null); setErr("");
    api.lessonState(topicId, language).then(poll).catch((x) => setErr(errMsg(x)));
  }, [topicId, language, poll]);

  async function run(fn: () => Promise<LessonState | { ok: true }>, refresh = false) {
    setErr(""); setBusy(true);
    try {
      const r = await fn();
      if (refresh || !("status" in r)) await poll(await api.lessonState(topicId, language));
      else await poll(r);
    } catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }

  return (
    <div>
      <div className="err" role="alert">{err}</div>
      {!state && !err && <p className="mut">Checking…</p>}
      {state?.status === "none" && (
        <div>
          <p className="mut">No lesson has been written for this topic yet. Writing one in English, Telugu and Hindi takes a minute or two.</p>
          <button className="btn" disabled={busy} onClick={() => run(() => api.lessonStart(topicId, language))}>✨ Write the lesson</button>
        </div>
      )}
      {state?.status === "generating" && <p role="status">⏳ Robo Teacher is writing the lesson. This takes a minute or two…</p>}
      {state?.status === "failed" && (
        <div>
          <p className="err">{state.error}</p>
          <button className="btn" disabled={busy} onClick={() => run(() => api.lessonStart(topicId, language))}>Try again</button>
        </div>
      )}
      {state?.status === "ready" && (
        <div>
          {state.notice && <p className="mut">{state.notice}</p>}
          <p>
            <span className={`tag${state.approved ? "" : " off"}`}>{state.approved ? "Approved for students" : "Telugu and Hindi not yet approved"}</span>
          </p>
          <button className="btn alt sm" disabled={busy} onClick={() => { if (confirm("Throw away this lesson and write a new one?")) run(() => api.lessonRegenerate(topicId)); }}>🔄 Rewrite lesson</button>
          {!state.approved && <button className="btn sm" disabled={busy} onClick={() => run(() => api.lessonApprove(topicId), true)}>✅ Approve Telugu &amp; Hindi</button>}
          <LessonView lesson={state.lesson} showAnswers />
        </div>
      )}
    </div>
  );
}
