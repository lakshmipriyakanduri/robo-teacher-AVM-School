import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type ClassRow, type Credential, type Person, type Role, type User } from "./api";
import Dialog from "./Dialog";
import { parseCsv, rowsToCsv, safeCell, withoutHeader } from "./csv";
import { readXlsx } from "./xlsx";

const errMsg = (x: unknown) => (x instanceof ApiError ? x.message : "Network problem. Try again.");

const cell = safeCell;
function downloadCreds(rows: Credential[]) {
  const csv = ["name,username,class,temporary_password", ...rows.map((r) => [r.name, r.username, r.class, r.tempPassword].map(cell).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "new-students.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function People({ user, onBack }: { user: User; onBack: () => void }) {
  const isAdmin = user.role === "admin";
  const [users, setUsers] = useState<Person[]>([]);
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [q, setQ] = useState("");
  const [roleF, setRoleF] = useState("");
  const [classF, setClassF] = useState("");
  const [statusF, setStatusF] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize] = useState(50);
  const [msg, setMsg] = useState("");
  const [dlg, setDlg] = useState<{ p: Person; kind: "suspend" | "deactivate" | "delete" | "warn" | "reset" } | null>(null);
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof api.studentActivity>> | null>(null);
  const [cred, setCred] = useState<{ title: string; password: string } | null>(null);
  const [panel, setPanel] = useState<"none" | "add" | "import">("none");
  const [editing, setEditing] = useState<Person | null>(null);

  const className = (id: string | null) => classes.find((c) => c.id === id)?.name ?? "";

  const load = useCallback(async () => {
    try { const r = await api.users({ q, role: roleF, class_id: classF, status: statusF, page, pageSize }); setUsers(r.users); setTotal(r.total); setMsg(""); }
    catch (x) { setMsg(errMsg(x)); }
  }, [q, roleF, classF, statusF, page, pageSize]);
  useEffect(() => { setPage(1); }, [q, roleF, classF, statusF]);

  useEffect(() => { api.classes().then((r) => setClasses(r.classes)).catch((x) => setMsg(errMsg(x))); }, []);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    try { await fn(); await load(); } catch (x) { setMsg(errMsg(x)); }
  }
  const reactivate = (p: Person) => act(() => p.status === "suspended" ? api.moderate(p.id, "unsuspend", { reason: "Suspension lifted by admin" }) : isAdmin ? api.moderate(p.id, "reactivate", { reason: "Reactivated by admin" }) : api.updateUser(p.id, { is_active: true }));
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const statusTag = (p: Person) => p.status === "suspended" ? <span className="tag warn">suspended until {new Date(p.suspended_until!).toLocaleDateString()}</span>
    : p.status === "deactivated" ? <span className="tag off">deactivated</span> : <span className="tag ok2">active</span>;
  const viewDetail = (p: Person) => api.studentActivity(p.id).then(setDetail).catch((x) => setMsg(errMsg(x)));

  return (
    <div className="wrap wide">
      <div className="top">
        <h2>👥 People</h2>
        <button className="btn alt" onClick={onBack}>← Back</button>
      </div>

      <div className="err" role="alert">{msg}</div>

      {cred && (
        <div className="card">
          <p><b>{cred.title}</b></p>
          <p className="cred">{cred.password}</p>
          <p className="mut">Write this down now. It is shown only once. They must choose a new password at first login.</p>
          <button className="btn alt sm" onClick={() => setCred(null)}>Done</button>
        </div>
      )}

      <div className="card">
        <input placeholder="Search name or username" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <div className="grid">
          {isAdmin && (
            <select value={roleF} onChange={(e) => setRoleF(e.target.value)} aria-label="Filter by role">
              <option value="">All roles</option><option value="student">Students</option>
              <option value="teacher">Teachers</option><option value="admin">Admins</option>
            </select>
          )}
          <select value={statusF} onChange={(e) => setStatusF(e.target.value)} aria-label="Filter by status">
            <option value="">Any status</option><option value="active">Active</option>
            <option value="suspended">Suspended</option><option value="deactivated">Deactivated</option>
          </select>
          <select value={classF} onChange={(e) => setClassF(e.target.value)} aria-label="Filter by class">
            <option value="">All classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <button className="btn" onClick={() => { setPanel(panel === "add" ? "none" : "add"); setEditing(null); }}>＋ Add {isAdmin ? "person" : "student"}</button>
        <button className="btn alt" onClick={() => setPanel(panel === "import" ? "none" : "import")}>📄 Bulk import</button>
        <a className="btn alt" style={{ textDecoration: "none", display: "inline-block" }} href={api.exportUsersUrl({ q, role: roleF, class_id: classF, status: statusF })} download>⬇ Export CSV</a>
        {isAdmin && <a className="btn alt" style={{ textDecoration: "none", display: "inline-block" }} href="/api/admin/export/activity?days=30" download>⬇ Activity report</a>}
      </div>

      {panel === "add" && (
        <PersonForm key="add" isAdmin={isAdmin} classes={classes}
          onCancel={() => setPanel("none")}
          onSaved={(pw, who) => { setPanel("none"); setCred({ title: `Account created: ${who}`, password: pw }); load(); }} />
      )}
      {editing && (
        <PersonForm key={editing.id} isAdmin={isAdmin} classes={classes} person={editing} self={editing.id === user.id}
          onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
      )}
      {panel === "import" && <ImportPanel onDone={load} />}

      <div className="card">
        <p className="mut">{total} {total === 1 ? "person" : "people"} found</p>
        {users.length === 0 && <p className="mut">No one found.</p>}
        {users.map((p) => {
          const me = p.id === user.id;
          return (
            <div className="row" key={p.id}>
              <div>
                <b>{p.name}</b> <span className="mut">@{p.username}</span>{me && <span className="tag">you</span>}<br />
                <span className="tag">{p.role}</span>
                {p.class_id && <span className="tag">Class {className(p.class_id)}</span>}
                {statusTag(p)}
                {p.last_login_at && <span className="mut"> last login {new Date(p.last_login_at).toLocaleDateString()}</span>}
              </div>
              <div>
                <button className="btn alt sm" onClick={() => { setEditing(p); setPanel("none"); }}>Edit</button>
                {isAdmin && p.role === "student" && <button className="btn alt sm" onClick={() => viewDetail(p)}>Activity</button>}
                {!me && <button className="btn alt sm" onClick={() => setDlg({ p, kind: "reset" })}>Reset password</button>}
                {!me && <button className="btn alt sm" onClick={() => api.unlockUser(p.id).then(() => setMsg("Login lockout cleared.")).catch((x) => setMsg(errMsg(x)))}>Unlock</button>}
                {isAdmin && !me && p.role !== "admin" && p.status === "active" && <button className="btn alt sm" onClick={() => setDlg({ p, kind: "warn" })}>Warn</button>}
                {isAdmin && !me && p.role !== "admin" && p.status === "active" && <button className="btn alt sm" onClick={() => setDlg({ p, kind: "suspend" })}>Suspend</button>}
                {!me && p.status !== "active" && <button className="btn alt sm" onClick={() => reactivate(p)}>{p.status === "suspended" ? "Lift suspension" : "Reactivate"}</button>}
                {isAdmin && !me && p.role !== "admin" && p.status !== "deactivated" && <button className="btn alt sm" onClick={() => setDlg({ p, kind: "deactivate" })}>Deactivate</button>}
                {!isAdmin && !me && p.status === "active" && <button className="btn alt sm" onClick={() => act(() => api.updateUser(p.id, { is_active: false }))}>Deactivate</button>}
                {isAdmin && !me && <button className="btn danger sm" onClick={() => setDlg({ p, kind: "delete" })}>Delete</button>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="pager">
        <button className="btn alt sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Prev</button>
        <span className="mut">Page {page} of {pages}</span>
        <button className="btn alt sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
      </div>

      {dlg && (() => {
        const { p, kind } = dlg;
        const who = <p><b>{p.name}</b> <span className="mut">@{p.username}</span></p>;
        const done = async () => { setDlg(null); await load(); };
        if (kind === "reset") return (
          <Dialog title="Reset password?" confirmLabel="Reset password" onCancel={() => setDlg(null)}
            onConfirm={async () => { const r = await api.resetPassword(p.id); setCred({ title: `New password for ${p.name} (${p.username})`, password: r.tempPassword }); await done(); }}>
            {who}<p className="mut">Their old password stops working and they are signed out everywhere.</p></Dialog>);
        if (kind === "delete") return (
          <Dialog title="Delete this account?" confirmLabel="Delete account" danger askReason onCancel={() => setDlg(null)}
            onConfirm={async (v) => { await api.deleteUser(p.id, v.reason); await done(); }}>
            {who}<p className="mut">They lose access at once. You can restore them from the Activity screen.</p></Dialog>);
        return (
          <Dialog title={kind === "suspend" ? "Suspend this account?" : kind === "warn" ? "Warn this student" : "Deactivate permanently?"}
            confirmLabel={kind === "suspend" ? "Suspend" : kind === "warn" ? "Send warning" : "Deactivate"} danger={kind === "deactivate"} askReason askDays={kind === "suspend"}
            onCancel={() => setDlg(null)}
            onConfirm={async (v) => { await api.moderate(p.id, kind, { reason: v.reason, days: kind === "suspend" ? v.days : undefined }); await done(); }}>
            {who}{kind !== "warn" && <p className="mut">They lose access immediately.</p>}</Dialog>);
      })()}

      {detail && (
        <div className="dlg-bg" role="dialog" aria-modal="true" aria-label="Student activity">
          <div className="dlg">
            <h2>{detail.user.name} <span className="mut">@{detail.user.username}</span></h2>
            <p><b>Recent logins</b><br />{detail.logins.length ? detail.logins.map((l) => new Date(l).toLocaleString()).join(" · ") : "none"}</p>
            {detail.failed_logins.length > 0 && <p><b>Failed logins</b><br />{detail.failed_logins.map((l) => new Date(l).toLocaleString()).join(" · ")}</p>}
            <p><b>Topics finished:</b> {detail.progress.length ? detail.progress.map((x) => `${x.topic} (${x.score ?? "–"}%)`).join(", ") : "none"}</p>
            <p><b>Tests:</b> {detail.tests.length ? detail.tests.map((x) => `${x.kind} ${x.score}%`).join(", ") : "none"}</p>
            <p><b>Moderation:</b> {detail.moderation.length ? detail.moderation.map((x) => `${x.action} (${x.reason})`).join("; ") : "none"}</p>
            <p><b>Reports about them:</b> {detail.reports_about.length}</p>
            <button className="btn" onClick={() => setDetail(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

function PersonForm(props: {
  isAdmin: boolean; classes: ClassRow[]; person?: Person; self?: boolean;
  onCancel: () => void; onSaved: (tempPassword: string, who: string) => void;
}) {
  const { person } = props;
  const [name, setName] = useState(person?.name ?? "");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role>(person?.role ?? "student");
  const [classId, setClassId] = useState(person?.class_id ?? "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const canPickRole = props.isAdmin && !props.self;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const cls = role === "student" ? classId || null : null;
      if (person) {
        await api.updateUser(person.id, { name, class_id: cls, ...(canPickRole && role !== person.role ? { role } : {}) });
        props.onSaved("", name);
      } else {
        const r = await api.createUser({ name, username, role, class_id: cls });
        props.onSaved(r.tempPassword, `${r.user.name} (${r.user.username})`);
      }
    } catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }

  return (
    <form className="card" onSubmit={submit}>
      <b>{person ? `Edit ${person.username}` : "New person"}</b>
      <label htmlFor="pn">Full name</label>
      <input id="pn" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
      {!person && (<>
        <label htmlFor="pu">Username (lowercase, no spaces)</label>
        <input id="pu" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} maxLength={32} />
      </>)}
      {(person ? canPickRole : props.isAdmin) && (<>
        <label htmlFor="pr">Role</label>
        <select id="pr" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="student">Student</option><option value="teacher">Teacher</option><option value="admin">Admin</option>
        </select>
      </>)}
      {role === "student" && (<>
        <label htmlFor="pc">Class</label>
        <select id="pc" value={classId} onChange={(e) => setClassId(e.target.value)}>
          <option value="">Choose a class…</option>
          {props.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </>)}
      <div className="err" role="alert">{err}</div>
      <button className="btn" disabled={busy}>{busy ? "Saving…" : person ? "Save" : "Create account"}</button>
      <button type="button" className="btn alt" onClick={props.onCancel}>Cancel</button>
    </form>
  );
}

const CHUNK = 100; // the server hashes at most 100 passwords per request

function ImportPanel({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = useState<string[][]>([]);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<{ total: number; valid: number; errors: { row: number; message: string }[] } | null>(null);
  const [created, setCreated] = useState<Credential[]>([]);
  const [errors, setErrors] = useState<{ row: number; message: string }[]>([]);
  const [progress, setProgress] = useState("");
  const [done, setDone] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => { setPreview(null); setDone(false); setCreated([]); setErrors([]); setProgress(""); setErr(""); };
  const setFromText = (t: string) => { setText(t); setRows(withoutHeader(parseCsv(t))); reset(); };
  async function pick(f?: File) {
    if (!f) return;
    try {
      if (/\.xlsx$/i.test(f.name)) { const r = withoutHeader(await readXlsx(await f.arrayBuffer())); setRows(r); setText(rowsToCsv(r)); reset(); }
      else setFromText(await f.text());
    } catch (x) { setErr(x instanceof Error ? x.message : "Could not read that file."); }
  }

  async function runPreview() {
    setErr(""); setBusy(true);
    try { const r = await api.importUsers(rowsToCsv(rows), true); setPreview(r); }
    catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  }
  async function runImport() {
    setErr(""); setBusy(true); setCreated([]); setErrors([]);
    const all: Credential[] = []; const errs: { row: number; message: string }[] = [];
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        setProgress(`Importing ${Math.min(i + CHUNK, rows.length)} of ${rows.length}…`);
        const r = await api.importUsers(rowsToCsv(rows.slice(i, i + CHUNK)), false);
        all.push(...r.created); errs.push(...r.errors.map((e) => ({ row: e.row + i, message: e.message })));
        setCreated([...all]); setErrors([...errs]);
      }
      setDone(true);
    } catch (x) {
      // Safe to retry: students already created are reported as "taken", never duplicated.
      setErr(`${errMsg(x)} ${all.length} students were created before it stopped. Download their logins below, then preview and import again.`);
    }
    setProgress(""); setBusy(false); onDone();
  }

  return (
    <div className="card">
      <b>Bulk-add students (up to 500 per file)</b>
      <p className="mut">Columns: <code>name,username,class</code>. Class is Nursery, LKG, UKG or 1 to 10. Use a CSV or Excel (.xlsx) file, or paste below. Passwords are generated for you.</p>
      <input type="file" accept=".csv,.txt,.xlsx,text/csv" onChange={(e) => void pick(e.target.files?.[0])} aria-label="Choose CSV or Excel file" />
      <textarea value={text} onChange={(e) => setFromText(e.target.value)} placeholder={"Asha Reddy,asha.reddy,5\nRavi Kumar,ravi.kumar,LKG"} aria-label="CSV text" />
      <p className="mut">{rows.length} rows read{rows.length > 500 ? " — too many, the limit is 500" : ""}</p>
      <div className="err" role="alert">{err}</div>
      {progress && <p role="status">{progress}</p>}

      {preview && !done && created.length === 0 && (
        <div>
          <p className={preview.errors.length ? "" : "ok"}>{preview.valid} of {preview.total} rows are ready to import.</p>
          {preview.errors.slice(0, 50).map((e) => <p className="err" key={e.row}>Row {e.row}: {e.message}</p>)}
          {preview.errors.length > 50 && <p className="mut">…and {preview.errors.length - 50} more problems.</p>}
        </div>
      )}
      {(done || created.length > 0) && (
        <div>
          <p className="ok">Created {created.length} students{errors.length ? `, ${errors.length} skipped` : ""}.</p>
          {errors.slice(0, 50).map((e, i) => <p className="err" key={i}>Row {e.row}: {e.message}</p>)}
          <p className="mut">These passwords are shown only once. Download them now and give each student their own.</p>
          <button className="btn" onClick={() => downloadCreds(created)}>⬇ Download logins (CSV)</button>
        </div>
      )}
      {!done && <>
        <button className="btn alt" disabled={busy || rows.length === 0 || rows.length > 500} onClick={runPreview}>Preview</button>
        <button className="btn" disabled={busy || !preview || preview.valid === 0} onClick={runImport}>
          {busy ? "Working…" : preview && preview.errors.length ? `Import ${preview.valid} valid rows` : "Import"}
        </button>
      </>}
    </div>
  );
}
