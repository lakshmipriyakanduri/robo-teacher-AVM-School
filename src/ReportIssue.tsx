import { useState, type FormEvent } from "react";
import { api, type ReportCategory } from "./api";
import { errMsg } from "./shared";

const CATS: { id: ReportCategory; label: string }[] = [
  { id: "bullying", label: "Someone is bullying or being unkind" },
  { id: "inappropriate_language", label: "Bad or rude words" },
  { id: "cheating", label: "Cheating or sharing an account" },
  { id: "unsafe_content", label: "Something unsafe or scary" },
  { id: "other", label: "Something else" },
];

export default function ReportIssue({ onBack }: { onBack: () => void }) {
  const [category, setCategory] = useState<ReportCategory>("bullying");
  const [who, setWho] = useState("");
  const [details, setDetails] = useState("");
  const [err, setErr] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setErr(""); setBusy(true);
    try { await api.sendReport({ category, details, reported_username: who.trim() || undefined }); setSent(true); }
    catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }
  return (
    <div className="wrap">
      <button className="btn alt" onClick={onBack}>← Back</button>
      <h2>🚩 Report a problem</h2>
      {sent ? <div className="card"><p className="ok">Thank you. Your teacher or admin will look at this.</p><button className="btn" onClick={onBack}>Done</button></div> : (
        <form className="card" onSubmit={submit}>
          <label htmlFor="rc">What happened?</label>
          <select id="rc" value={category} onChange={(e) => setCategory(e.target.value as ReportCategory)}>
            {CATS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <label htmlFor="rw">Username of the person (if you know it)</label>
          <input id="rw" autoCapitalize="none" maxLength={60} value={who} onChange={(e) => setWho(e.target.value)} />
          <label htmlFor="rd">Tell us more</label>
          <textarea id="rd" maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
          <div className="err" role="alert">{err}</div>
          <button className="btn" disabled={busy}>{busy ? "Sending…" : "Send report"}</button>
        </form>
      )}
    </div>
  );
}
