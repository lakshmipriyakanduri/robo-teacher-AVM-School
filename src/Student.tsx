import { useCallback, useEffect, useState } from "react";
import { api, type StudentHome, type HomeSubject, type User } from "./api";
import Helper from "./Helper";
import StudentLesson from "./StudentLesson";
import ReportIssue from "./ReportIssue";
import StudentTest from "./StudentTest";
import { errMsg, LangPicker, useLang } from "./shared";

type View =
  | { v: "home" } | { v: "subject"; id: string } | { v: "lesson"; subject: string; topic: string; title: string }
  | { v: "tests" } | { v: "helper" } | { v: "badges" } | { v: "report" };

export default function Student({ user, onLogout, onTheme }: { user: User; onLogout: () => void; onTheme: () => void }) {
  const [view, setView] = useState<View>({ v: "home" });
  const [data, setData] = useState<StudentHome | null>(null);
  const [err, setErr] = useState("");
  const [lang, setLang] = useLang();

  const refresh = useCallback(() => api.studentHome().then((d) => { setData(d); setErr(""); }).catch((x) => setErr(errMsg(x))), []);
  useEffect(() => { void refresh(); }, [refresh]);
  const home = () => { setView({ v: "home" }); void refresh(); };

  if (view.v === "lesson")
    return <StudentLesson topicId={view.topic} title={view.title} lang={lang} onLang={setLang} onBack={() => { setView({ v: "subject", id: view.subject }); void refresh(); }} onChanged={() => void refresh()} />;
  if (view.v === "report") return <ReportIssue onBack={home} />;
  if (view.v === "tests") return <StudentTest lang={lang} onLang={setLang} onBack={home} onChanged={() => void refresh()} />;
  if (view.v === "helper")
    return <div className="wrap"><div className="top"><button className="btn alt" onClick={home}>← Back</button><LangPicker lang={lang} onChange={setLang} /></div><h2>🤖 Ask Robo</h2><div className="card"><Helper initialLang={lang} /></div></div>;
  if (view.v === "badges" && data)
    return (
      <div className="wrap">
        <button className="btn alt" onClick={home}>← Back</button>
        <h2>🏅 My badges</h2>
        <div className="card">{data.badges.map((b) => <div key={b.id} className={`bdg-row${b.earned ? "" : " lock"}`}><span className="e">{b.emoji}</span><div><b>{b.name}</b> {b.earned && <span className="tag">Earned</span>}<br /><span className="mut">{b.description}</span></div></div>)}</div>
      </div>
    );
  if (view.v === "subject" && data) {
    const s = data.subjects.find((x) => x.id === view.id);
    if (s) return <Subject s={s} onBack={home} onOpen={(t) => setView({ v: "lesson", subject: s.id, topic: t.id, title: t.title })} />;
  }

  const earned = data?.badges.filter((b) => b.earned) ?? [];
  return (
    <div className="wrap">
      <div className="top">
        <h2>🤖 Hi {user.name}!</h2>
        <div>
          <button className="btn alt" onClick={onTheme} aria-label="Switch light or dark theme">🌓</button>
          <button className="btn alt" onClick={() => setView({ v: "report" })}>🚩 Report</button>
          <button className="btn alt" onClick={onLogout}>Log out</button>
        </div>
      </div>
      <p className="mut">👤 {user.name} · @{user.username}{data ? ` · Class ${data.class}` : ""}</p>
      <LangPicker lang={lang} onChange={setLang} />
      <div className="err" role="alert">{err}</div>
      {!data && !err && <p className="mut">Loading your lessons…</p>}
      {data?.warning && <div className="banner" role="status"><b>⚠ A message from your teacher:</b> {data.warning.reason}</div>}
      {data && <>
        <div className="card stat">
          <div><b>{data.stats.completed}/{data.stats.total}</b>topics done</div>
          <div><b>{data.stats.average === null ? "–" : `${data.stats.average}%`}</b>quiz average</div>
          <div><b>{earned.length}/{data.badges.length}</b>badges</div>
        </div>
        <button className="subj" onClick={() => setView({ v: "badges" })} aria-label="See all badges">
          <div className="badges">{data.badges.map((b) => <div key={b.id} className={`bdg${b.earned ? "" : " lock"}`}><span>{b.emoji}</span>{b.name}</div>)}</div>
        </button>
        <h3>My subjects{data.class ? ` · Class ${data.class}` : ""}</h3>
        {data.subjects.length === 0 && <p className="mut">Your teacher has not added any subjects yet.</p>}
        {data.subjects.map((s) => (
          <button key={s.id} className="subj" onClick={() => setView({ v: "subject", id: s.id })}>
            <span className="ic" aria-hidden>{s.icon}</span>
            <span className="grow"><b className="big">{s.name}</b><br /><span className="mut">{s.done} of {s.total} done</span>
              <span className="bar" aria-hidden><i style={{ width: `${s.total ? (100 * s.done) / s.total : 0}%` }} /></span></span>
          </button>
        ))}
        <button className="subj" onClick={() => setView({ v: "tests" })}><span className="ic" aria-hidden>📝</span><span className="grow"><b className="big">Tests</b><br /><span className="mut">Weekly and monthly tests</span></span></button>
        <button className="subj" onClick={() => setView({ v: "helper" })}><span className="ic" aria-hidden>🤖</span><span className="grow"><b className="big">Ask Robo</b><br /><span className="mut">Ask, translate, check grammar</span></span></button>
      </>}
    </div>
  );
}

function Subject({ s, onBack, onOpen }: { s: HomeSubject; onBack: () => void; onOpen: (t: HomeSubject["topics"][number]) => void }) {
  return (
    <div className="wrap">
      <button className="btn alt" onClick={onBack}>← Back</button>
      <h2>{s.icon} {s.name}</h2>
      {s.topics.length === 0 && <p className="mut">No lessons here yet.</p>}
      {s.topics.map((t) => (
        <button key={t.id} className={`tp${t.state === "done" ? " done" : ""}`} disabled={t.state === "locked"} onClick={() => onOpen(t)}
          aria-label={`${t.title}${t.state === "locked" ? " (locked: finish the earlier lessons first)" : t.state === "done" ? " (done)" : ""}`}>
          <span className="s" aria-hidden>{t.state === "done" ? "✅" : t.state === "locked" ? "🔒" : "▶️"}</span>
          <span className="grow"><b>{t.title}</b>{t.state === "done" && t.score !== null && <span className="mut"> · best {t.score}%</span>}{t.state === "locked" && <span className="mut"><br />Finish the lesson before this one first.</span>}</span>
        </button>
      ))}
    </div>
  );
}
