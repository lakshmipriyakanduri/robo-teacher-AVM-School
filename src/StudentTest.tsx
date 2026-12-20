import { useEffect, useState } from "react";
import { api, type LessonLang, type TestAvail, type TestKind, type TestPaper, type TestResult, type TestStatus } from "./api";
import { errMsg, LangPicker } from "./shared";

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export default function StudentTest({ lang, onLang, onBack, onChanged }: { lang: LessonLang; onLang: (l: LessonLang) => void; onBack: () => void; onChanged: () => void }) {
  const [status, setStatus] = useState<TestStatus | null>(null);
  const [paper, setPaper] = useState<TestPaper | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = () => api.testStatus().then(setStatus).catch((x) => setErr(errMsg(x)));
  useEffect(() => { void refresh(); }, []);

  async function start(kind: TestKind) {
    setErr(""); setBusy(true);
    try { setPaper(await api.testStart(kind, lang)); }
    catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }

  if (paper && result) return <Done result={result} paper={paper} onBack={() => { setPaper(null); setResult(null); void refresh(); }} />;
  if (paper) return <Paper paper={paper} onCancel={() => setPaper(null)} onDone={(r) => { setResult(r); onChanged(); }} />;

  const card = (kind: TestKind, title: string, a: TestAvail | undefined) => (
    <div className="card">
      <h3>{title}</h3>
      {a?.last && <p className="mut">Last score: <b>{a.last.score}%</b> on {when(a.last.taken_at)}</p>}
      {a && !a.available && <p className="mut">🔒 {a.reason}{a.next_at ? ` Opens on ${when(a.next_at)}.` : ""}</p>}
      <button className="btn" disabled={!a?.available || busy} onClick={() => void start(kind)}>{a?.resume ? "Carry on with my test" : "Start the test"}</button>
    </div>
  );
  return (
    <div className="wrap">
      <div className="top"><button className="btn alt" onClick={onBack}>← Back</button><LangPicker lang={lang} onChange={onLang} /></div>
      <h2>📝 Tests</h2>
      <p className="mut">Tests have up to 10 questions from lessons you finished recently.</p>
      <div className="err" role="alert">{err}</div>
      {!status && !err && <p className="mut">Loading…</p>}
      {status && <>
        {card("weekly", "Weekly test", status.weekly)}
        {card("monthly", "Monthly test", status.monthly)}
        {status.history.length > 0 && (
          <div className="card"><h3>My scores</h3>
            {status.history.map((h, i) => <div className="row" key={i}><span>{h.kind === "weekly" ? "Weekly" : "Monthly"} · {when(h.taken_at)}</span><b>{h.score}%</b></div>)}
          </div>
        )}
      </>}
    </div>
  );
}

function Paper({ paper, onCancel, onDone }: { paper: TestPaper; onCancel: () => void; onDone: (r: TestResult) => void }) {
  const [qi, setQi] = useState(0);
  const [ans, setAns] = useState<(number | null)[]>(() => paper.questions.map(() => null));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const q = paper.questions[qi];
  const last = qi === paper.questions.length - 1;
  const blank = ans.filter((a) => a === null).length;

  async function submit() {
    if (blank && !confirm(`You left ${blank} question${blank > 1 ? "s" : ""} blank. Hand in anyway?`)) return;
    setErr(""); setBusy(true);
    try { onDone(await api.testSubmit(paper.session_id, ans)); } catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }
  return (
    <div className="wrap">
      <div className="top"><button className="btn alt" onClick={onCancel}>← Leave (you can carry on later)</button></div>
      <h2>📝 {paper.kind === "weekly" ? "Weekly" : "Monthly"} test</h2>
      <div className="steps" aria-hidden>{paper.questions.map((_, i) => <i key={i} className={i <= qi ? "on" : ""} />)}</div>
      <div className="card">
        <p className="mut">Question {qi + 1} of {paper.questions.length} · {q.topic}</p>
        <p className="big"><b>{q.question}</b></p>
        {q.options.map((o, j) => (
          <button key={j} className={`opt${ans[qi] === j ? " sel" : ""}`} aria-pressed={ans[qi] === j} onClick={() => setAns(ans.map((a, k) => (k === qi ? j : a)))}>
            <b>{String.fromCharCode(65 + j)}.</b> {o}
          </button>
        ))}
        <div className="err" role="alert">{err}</div>
        <button className="btn alt" disabled={qi === 0} onClick={() => setQi(qi - 1)}>← Back</button>
        {!last ? <button className="btn" onClick={() => setQi(qi + 1)}>{ans[qi] === null ? "Skip →" : "Next →"}</button>
               : <button className="btn" disabled={busy} onClick={submit}>{busy ? "Checking…" : "Hand in ✅"}</button>}
      </div>
    </div>
  );
}

function Done({ result, paper, onBack }: { result: TestResult; paper: TestPaper; onBack: () => void }) {
  return (
    <div className="wrap">
      <div className="card">
        <div className="cele" aria-hidden>{result.score >= 80 ? "🏆" : result.score >= 50 ? "🎉" : "💪"}</div>
        <div className="score">{result.score}%</div>
        <p className="big" style={{ textAlign: "center" }}>{result.right} of {result.total} correct</p>
        {result.new_badges.map((b) => <div key={b.id} className="bdg-row" role="status"><span className="e">{b.emoji}</span><div><b>New badge: {b.name}</b><br /><span className="mut">{b.description}</span></div></div>)}
        {paper.questions.map((q, i) => (
          <div key={i} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
            <p><b>{i + 1}. {q.question}</b></p>
            <p className={result.results[i].correct ? "ok" : "err"}>{result.results[i].correct ? "✅ Correct" : `❌ The answer is: ${q.options[result.results[i].correct_index]}`}</p>
            <p className="mut">{result.results[i].explanation}</p>
          </div>
        ))}
        <button className="btn" onClick={onBack}>Done</button>
      </div>
    </div>
  );
}
