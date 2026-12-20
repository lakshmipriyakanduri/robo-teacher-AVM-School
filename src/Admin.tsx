import { useEffect, useState } from "react";
import { api, type AdminStats } from "./api";
import { errMsg } from "./shared";

const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function Admin({ onOpen }: { onOpen: (v: "people" | "reports") => void }) {
  const [s, setS] = useState<AdminStats | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.adminStats().then(setS).catch((x) => setErr(errMsg(x))); }, []);
  if (err) return <div className="err" role="alert">{err}</div>;
  if (!s) return <p className="mut">Loading dashboard…</p>;
  const tile = (n: number, label: string) => <div><b>{n}</b>{label}</div>;
  return (
    <div>
      <div className="tiles">
        {tile(s.students, "Students")}{tile(s.active, "Active")}{tile(s.suspended, "Suspended")}
        {tile(s.deactivated, "Deactivated")}{tile(s.classes, "Classes")}{tile(s.open_reports, "Open reports")}
      </div>
      <div className="card">
        <b>Recent logins</b>
        {s.recent_logins.length === 0 && <p className="mut">No logins yet.</p>}
        {s.recent_logins.map((l, i) => <div className="row" key={i}><span>{l.who} {l.role && <span className="tag">{l.role}</span>}</span><span className="mut">{when(l.at)}</span></div>)}
      </div>
      <div className="card">
        <div className="top"><b>Recent reports</b><button className="btn alt sm" onClick={() => onOpen("reports")}>Open all</button></div>
        {s.recent_reports.length === 0 && <p className="mut">No reports.</p>}
        {s.recent_reports.map((r) => <div className="row" key={r.id}>
          <span>{r.category.replace(/_/g, " ")}: {r.reported} <span className="mut">(by {r.reporter})</span></span>
          <span><span className={`tag${r.status === "open" ? " warn" : ""}`}>{r.status}</span> <span className="mut">{when(r.at)}</span></span></div>)}
      </div>
      <button className="btn" onClick={() => onOpen("people")}>👥 Manage students</button>
    </div>
  );
}
