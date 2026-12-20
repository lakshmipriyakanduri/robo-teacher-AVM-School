import { useCallback, useEffect, useState } from "react";
import { api, type ReportRow } from "./api";
import Dialog from "./Dialog";
import { errMsg } from "./shared";

const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function Reports({ onBack }: { onBack: () => void }) {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ reports: ReportRow[]; total: number; pageSize: number } | null>(null);
  const [msg, setMsg] = useState("");
  const [dlg, setDlg] = useState<{ r: ReportRow; kind: "warn" | "suspend" | "deactivate" } | null>(null);

  const load = useCallback(() => api.reports(status, page).then((d) => { setData(d); setMsg(""); }).catch((x) => setMsg(errMsg(x))), [status, page]);
  useEffect(() => { void load(); }, [load]);

  const review = (r: ReportRow, s: "reviewed" | "dismissed") => api.reviewReport(r.id, s).then(load).catch((x) => setMsg(errMsg(x)));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const labels = { warn: "Warn student", suspend: "Suspend student", deactivate: "Deactivate student permanently" } as const;

  return (
    <div className="wrap wide">
      <div className="top"><h2>🚩 Reports</h2><button className="btn alt" onClick={onBack}>← Back</button></div>
      <div className="langs" role="group" aria-label="Status">
        {["open", "reviewed", "actioned", "dismissed", ""].map((s) => <button key={s} className={`btn alt sm${status === s ? " on" : ""}`} onClick={() => { setStatus(s); setPage(1); }}>{s || "all"}</button>)}
      </div>
      <div className="err" role="alert">{msg}</div>
      <div className="card">
        {data && data.reports.length === 0 && <p className="mut">No reports here.</p>}
        {data?.reports.map((r) => (
          <div className="row" key={r.id}>
            <div>
              <b>{r.category.replace(/_/g, " ")}</b> <span className={`tag${r.status === "open" ? " warn" : ""}`}>{r.status}</span> <span className="mut">{when(r.created_at)}</span><br />
              <span className="mut">Reported: {r.reported ? `${r.reported.name} (@${r.reported.username}, ${r.reported.status})` : r.reported_text ? `“${r.reported_text}” (no such user)` : "nobody named"}
                {" · "}By: {r.reporter ? `${r.reporter.name} (@${r.reporter.username})` : "?"}</span>
              <p style={{ whiteSpace: "pre-wrap", margin: "4px 0" }}>{r.details}</p>
            </div>
            <div>
              {r.status === "open" && <>
                <button className="btn alt sm" onClick={() => review(r, "reviewed")}>Mark reviewed</button>
                <button className="btn alt sm" onClick={() => review(r, "dismissed")}>Dismiss</button></>}
              {r.reported && <>
                <button className="btn sm" onClick={() => setDlg({ r, kind: "warn" })}>Warn</button>
                <button className="btn sm" onClick={() => setDlg({ r, kind: "suspend" })}>Suspend</button>
                <button className="btn danger sm" onClick={() => setDlg({ r, kind: "deactivate" })}>Deactivate</button></>}
            </div>
          </div>
        ))}
      </div>
      <div className="pager">
        <button className="btn alt sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Prev</button>
        <span className="mut">Page {page} of {pages}</span>
        <button className="btn alt sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
      </div>
      {dlg && dlg.r.reported && (
        <Dialog title={labels[dlg.kind]} confirmLabel={labels[dlg.kind]} danger={dlg.kind === "deactivate"} askReason askDays={dlg.kind === "suspend"}
          onCancel={() => setDlg(null)}
          onConfirm={async (v) => { await api.moderate(dlg.r.reported!.id, dlg.kind, { reason: v.reason, days: dlg.kind === "suspend" ? v.days : undefined, report_id: dlg.r.id }); setDlg(null); await load(); }}>
          <p>{dlg.r.reported.name} (@{dlg.r.reported.username})</p>
        </Dialog>
      )}
    </div>
  );
}
