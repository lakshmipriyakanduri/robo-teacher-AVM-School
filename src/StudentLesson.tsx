import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type LessonLang, type LessonState, type QuizResult } from "./api";
import Helper from "./Helper";
import { errMsg, LangPicker, Speak } from "./shared";

type Ready = Extract<LessonState, { status: "ready" }>;
type Step = "learn" | "story" | "watch" | "quiz";
const STEPS: { id: Step; label: string }[] = [
  { id: "learn", label: "📘 Learn" }, { id: "story", label: "📖 Story" }, { id: "watch", label: "🎬 Watch" }, { id: "quiz", label: "❓ Quiz" },
];

// Same safeguard as the staff view: pictures go through <img>, never injected as HTML.
const svgSrc = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export default function StudentLesson({ topicId, title, lang, onLang, onBack, onChanged }: {
  topicId: string; title: string; lang: LessonLang; onLang: (l: LessonLang) => void; onBack: () => void; onChanged: () => void;
}) {
  const [ls, setLs] = useState<LessonState | null>(null);
  const [err, setErr] = useState("");
  const [step, setStep] = useState<Step>("learn");
  const run = useRef(0);
  useEffect(() => () => { run.current = -1; }, []);

  /** Opening a topic starts writing the lesson automatically if nobody has yet; then we wait for it. */
  const load = useCallback(async () => {
    const id = ++run.current;
    const alive = () => run.current === id;
    setErr(""); setLs(null);
    try {
      let s = await api.lessonStart(topicId, lang);
      for (let i = 0; i < 150 && alive() && s.status === "generating"; i++) {
        setLs(s);
        await new Promise((r) => setTimeout(r, 4000));
        if (!alive()) return;
        s = await api.lessonState(topicId, lang);
      }
      if (alive()) setLs(s.status === "generating" ? { status: "failed", error: "This is taking longer than usual. Please try again in a little while." } : s);
    } catch (x) { if (alive()) setErr(errMsg(x)); }
  }, [topicId, lang]);
  useEffect(() => { void load(); }, [load]);

  const ready = ls?.status === "ready" ? (ls as Ready) : null;
  return (
    <div className="wrap">
      <div className="top">
        <button className="btn alt" onClick={onBack}>← Back</button>
        {step !== "quiz" && <LangPicker lang={lang} onChange={onLang} />}
      </div>
      <h2>{ready?.lesson.title ?? title}</h2>
      <div className="err" role="alert">{err}</div>
      {!ls && !err && <p className="mut" role="status">Opening your lesson…</p>}
      {ls?.status === "generating" && (
        <div className="card wait" role="status"><div className="em">🤖</div><p className="big">Robo Teacher is getting your lesson ready…</p><p className="mut">This can take a minute or two. Please wait here.</p></div>
      )}
      {(ls?.status === "failed" || err) && <button className="btn" onClick={() => void load()}>Try again</button>}
      {ls?.status === "failed" && <p className="err">{ls.error}</p>}
      {ls?.status === "none" && <button className="btn" onClick={() => void load()}>Start</button>}
      {ready && (
        <>
          {ready.notice && <p className="mut">{ready.notice}</p>}
          <div className="steps" aria-hidden>{STEPS.map((s, i) => <i key={s.id} className={i <= STEPS.findIndex((x) => x.id === step) ? "on" : ""} />)}</div>
          <div className="langs" role="tablist">{STEPS.map((s) => <button key={s.id} role="tab" aria-selected={step === s.id} className={`btn alt sm${step === s.id ? " on" : ""}`} onClick={() => setStep(s.id)}>{s.label}</button>)}</div>
          {step === "learn" && <Learn r={ready} onNext={() => setStep("story")} />}
          {step === "story" && <Story r={ready} onNext={() => setStep("watch")} />}
          {step === "watch" && <Watch r={ready} onNext={() => setStep("quiz")} />}
          {step === "quiz" && <Quiz r={ready} topicId={topicId} onBack={onBack} onChanged={onChanged} onReload={() => void load()} onRead={() => setStep("learn")} />}
          <details className="card"><summary className="big">🤖 Ask Robo about this topic</summary><Helper topicId={topicId} initialLang={lang} /></details>
        </>
      )}
    </div>
  );
}

function Learn({ r, onNext }: { r: Ready; onNext: () => void }) {
  const l = r.lesson;
  return (
    <div className="card">
      <Speak text={l.explanation} lang={r.language} />
      <p className="big" style={{ whiteSpace: "pre-wrap" }}>{l.explanation}</p>
      {l.pictures.length > 0 && (
        <div className="pics">{l.pictures.map((p, i) => <figure key={i}><img src={svgSrc(p.svg)} alt={p.caption} /><figcaption className="mut">{p.caption}</figcaption></figure>)}</div>
      )}
      <button className="btn" onClick={onNext}>Next: Story →</button>
    </div>
  );
}

function Story({ r, onNext }: { r: Ready; onNext: () => void }) {
  return (
    <div className="card">
      <Speak text={r.lesson.story} lang={r.language} />
      <p className="big" style={{ whiteSpace: "pre-wrap" }}>{r.lesson.story}</p>
      <button className="btn" onClick={onNext}>Next: Watch →</button>
    </div>
  );
}

function Watch({ r, onNext }: { r: Ready; onNext: () => void }) {
  const scenes = r.lesson.scenes;
  const [i, setI] = useState(0);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    if (!play) return;
    if (i >= scenes.length - 1) { setPlay(false); return; }
    const t = setTimeout(() => setI((n) => n + 1), 8000);
    return () => clearTimeout(t);
  }, [play, i, scenes.length]);
  const s = scenes[i];
  return (
    <div className="card">
      <div className="slide" aria-live="polite">
        <div className="em" aria-hidden>{s.emoji}</div>
        <h3>{i + 1}. {s.title}</h3>
        <p>{s.narration}</p>
        <Speak text={s.narration} lang={r.language} />
      </div>
      <div className="steps" aria-hidden>{scenes.map((_, n) => <i key={n} className={n <= i ? "on" : ""} />)}</div>
      <button className="btn alt" disabled={i === 0} onClick={() => { setPlay(false); setI(i - 1); }}>← Back</button>
      <button className="btn alt" onClick={() => { if (!play && i >= scenes.length - 1) setI(0); setPlay(!play); }}>{play ? "⏸ Pause" : "▶ Play"}</button>
      {i < scenes.length - 1
        ? <button className="btn" onClick={() => { setPlay(false); setI(i + 1); }}>Next →</button>
        : <button className="btn" onClick={onNext}>Take the quiz →</button>}
    </div>
  );
}

function Quiz({ r, topicId, onBack, onChanged, onReload, onRead }: { r: Ready; topicId: string; onBack: () => void; onChanged: () => void; onReload: () => void; onRead: () => void }) {
  const quiz = r.lesson.quiz;
  const [qi, setQi] = useState(0);
  const [ans, setAns] = useState<number[]>(() => quiz.map(() => -1));
  const [res, setRes] = useState<QuizResult | null>(null);
  const [err, setErr] = useState("");
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setErr(""); setBusy(true);
    try {
      const out = await api.submitQuiz({ topic_id: topicId, language: r.requested, version: r.version, answers: ans });
      setRes(out);
      if (out.passed) onChanged();
    } catch (x) {
      if (x instanceof ApiError && x.code === "lesson_changed") setChanged(true);
      setErr(errMsg(x));
    }
    setBusy(false);
  }
  const retry = () => { setRes(null); setAns(quiz.map(() => -1)); setQi(0); setErr(""); };

  if (changed) return <div className="card"><p className="err">{err}</p><button className="btn" onClick={onReload}>Open the lesson again</button></div>;

  if (res) {
    return (
      <div className="card">
        <div className="cele" aria-hidden>{res.passed ? "🎉" : "💪"}</div>
        <div className="score">{res.right} / {res.total}</div>
        <p className="big" style={{ textAlign: "center" }}>
          {res.passed ? (res.completed_now ? "Well done! You finished this topic!" : "Well done! You passed again.") : "Almost there! Read the lesson again and try once more."}
        </p>
        {res.new_badges.length > 0 && (
          <div className="card" role="status">
            <b>🏅 New badge{res.new_badges.length > 1 ? "s" : ""}!</b>
            {res.new_badges.map((b) => <div key={b.id} className="bdg-row"><span className="e">{b.emoji}</span><div><b>{b.name}</b><br /><span className="mut">{b.description}</span></div></div>)}
          </div>
        )}
        {quiz.map((q, i) => (
          <div className="item" key={i} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
            <p><b>{i + 1}. {q.question}</b></p>
            <p className={res.results[i].correct ? "ok" : "err"}>{res.results[i].correct ? "✅ Correct" : `❌ The answer is: ${q.options[res.results[i].correct_index]}`}</p>
            <p className="mut">{res.results[i].explanation}</p>
          </div>
        ))}
        {res.passed
          ? <button className="btn" onClick={onBack}>Back to my lessons</button>
          : <><button className="btn" onClick={retry}>Try again</button><button className="btn alt" onClick={onRead}>Read the lesson</button></>}
      </div>
    );
  }

  const q = quiz[qi];
  return (
    <div className="card">
      <p className="mut">Question {qi + 1} of {quiz.length}</p>
      <p className="big"><b>{q.question}</b></p>
      <Speak text={`${q.question}. ${q.options.join(". ")}`} lang={r.language} />
      {q.options.map((o, j) => (
        <button key={j} className={`opt${ans[qi] === j ? " sel" : ""}`} aria-pressed={ans[qi] === j} onClick={() => setAns(ans.map((a, k) => (k === qi ? j : a)))}>
          <b>{String.fromCharCode(65 + j)}.</b> {o}
        </button>
      ))}
      <div className="err" role="alert">{err}</div>
      <button className="btn alt" disabled={qi === 0} onClick={() => setQi(qi - 1)}>← Back</button>
      {qi < quiz.length - 1
        ? <button className="btn" disabled={ans[qi] < 0} onClick={() => setQi(qi + 1)}>Next →</button>
        : <button className="btn" disabled={busy || ans.some((a) => a < 0)} onClick={submit}>{busy ? "Checking…" : "Hand in ✅"}</button>}
    </div>
  );
}
