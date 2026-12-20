import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type User } from "./api";
import Activity from "./Activity";
import Admin from "./Admin";
import Reports from "./Reports";
import Classes from "./Classes";
import People from "./People";
import Student from "./Student";
import Syllabus from "./Syllabus";

function toggleTheme() {
  const el = document.documentElement;
  const dark = el.dataset.theme ? el.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  el.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("rt:theme", el.dataset.theme); } catch {}
}

function Login({ onDone }: { onDone: (u: User) => void }) {
  const [username, setU] = useState("");
  const [password, setP] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try { onDone((await api.login(username, password)).user); }
    catch (x) { setErr(x instanceof ApiError ? x.message : "Network problem. Try again."); }
    setBusy(false);
  }

  return (
    <div className="wrap">
      <div className="deco">🌈🤖📚</div>
      <h1 className="rb">Robo Teacher</h1>
      <form className="card lc" onSubmit={submit}>
        <label htmlFor="u">Username</label>
        <input id="u" autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setU(e.target.value)} />
        <label htmlFor="p">Password</label>
        <input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setP(e.target.value)} />
        <div className="err" role="alert">{err}</div>
        <button className="btn" disabled={busy}>{busy ? "Please wait…" : "Log in"}</button>
      </form>
    </div>
  );
}

function ChangePassword({ user, onDone, onLogout }: { user: User; onDone: () => void; onLogout: () => void }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) { setErr("The new passwords do not match."); return; }
    setErr(""); setBusy(true);
    try { await api.changePassword(cur, next); onDone(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : "Network problem. Try again."); }
    setBusy(false);
  }

  return (
    <div className="wrap">
      <h1 className="rb">Set a new password</h1>
      <form className="card lc" onSubmit={submit}>
        <p className="mut">Hi {user.name}. You must choose your own password before you continue. Use at least 8 characters.</p>
        <label htmlFor="c">Current password</label>
        <input id="c" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
        <label htmlFor="n">New password</label>
        <input id="n" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <label htmlFor="a">New password again</label>
        <input id="a" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        <div className="err" role="alert">{err}</div>
        <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
        <button type="button" className="btn alt" onClick={onLogout}>Log out</button>
      </form>
    </div>
  );
}

function Home({ user, onLogout }: { user: User; onLogout: () => void }) {
  const staff = user.role !== "student";
  if (!staff) return <Student user={user} onLogout={onLogout} onTheme={toggleTheme} />;
  const [view, setView] = useState<"home" | "people" | "syllabus" | "classes" | "activity" | "reports">("home");
  if (staff && view === "people") return <People user={user} onBack={() => setView("home")} />;
  if (staff && view === "syllabus") return <Syllabus onBack={() => setView("home")} />;
  if (staff && view === "classes") return <Classes user={user} onBack={() => setView("home")} />;
  if (user.role === "admin" && view === "reports") return <Reports onBack={() => setView("home")} />;
  if (staff && view === "activity") return <Activity user={user} onBack={() => setView("home")} />;
  return (
    <div className="wrap wide">
      <div className="top">
        <h2>🤖 Hi {user.name}!</h2>
        <div>
          <button className="btn alt" onClick={toggleTheme} aria-label="Switch light or dark theme">🌓</button>
          <button className="btn alt" onClick={onLogout}>Log out</button>
        </div>
      </div>
      <div className="card">
        <p><b>Role:</b> {user.role}</p>
        <p className="mut">
          {staff
            ? "Manage your students and the syllabus below. Open a topic’s ✨ Extend panel to add local examples and preview the AI lesson."
            : ""}
        </p>
        {staff && <button className="btn" onClick={() => setView("syllabus")}>📚 Syllabus</button>}
        {staff && <button className="btn" onClick={() => setView("people")}>👥 People</button>}
        {staff && <button className="btn" onClick={() => setView("classes")}>🏫 Classes</button>}
        {staff && <button className="btn" onClick={() => setView("activity")}>🕘 Activity</button>}
        {user.role === "admin" && <button className="btn" onClick={() => setView("reports")}>🚩 Reports</button>}
      </div>
      {user.role === "admin" && <Admin onOpen={setView} />}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.me().then((r) => setUser(r.user)).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const h = () => setUser(null);
    window.addEventListener("rt:session-ended", h);
    return () => window.removeEventListener("rt:session-ended", h);
  }, []);

  useEffect(() => { document.body.className = user ? "" : "lgn"; }, [user]);

  const logout = async () => { try { await api.logout(); } catch {} setUser(null); };

  if (loading) return <div className="wrap"><p className="mut">Loading…</p></div>;
  if (!user) return <Login onDone={setUser} />;
  if (user.must_change_password)
    return <ChangePassword user={user} onLogout={logout} onDone={() => setUser({ ...user, must_change_password: false })} />;
  return <Home user={user} onLogout={logout} />;
}
