import { useState, type ReactNode } from "react";

/** Confirmation dialog, optionally asking for a reason (and a number of days for suspensions). */
export default function Dialog(props: {
  title: string; children?: ReactNode; confirmLabel: string; danger?: boolean;
  askReason?: boolean; askDays?: boolean; onCancel: () => void; onConfirm: (v: { reason: string; days: number }) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [days, setDays] = useState(7);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (props.askReason && reason.trim().length < 3) { setErr("Please give a reason (at least 3 characters)."); return; }
    setBusy(true); setErr("");
    try { await props.onConfirm({ reason: reason.trim(), days }); } catch (x) { setErr(x instanceof Error ? x.message : "Failed."); setBusy(false); }
  }
  return (
    <div className="dlg-bg" role="dialog" aria-modal="true" aria-label={props.title} onKeyDown={(e) => e.key === "Escape" && props.onCancel()}>
      <div className="dlg">
        <h2>{props.title}</h2>
        {props.children}
        {props.askDays && (<><label htmlFor="dd">Suspend for (days)</label>
          <input id="dd" type="number" min={1} max={365} value={days} onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} /></>)}
        {props.askReason && (<><label htmlFor="dr">Reason (recorded in the audit log)</label>
          <textarea id="dr" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></>)}
        <div className="err" role="alert">{err}</div>
        <button className={`btn${props.danger ? " danger" : ""}`} disabled={busy} onClick={go}>{busy ? "Working…" : props.confirmLabel}</button>
        <button className="btn alt" disabled={busy} onClick={props.onCancel}>Cancel</button>
      </div>
    </div>
  );
}
