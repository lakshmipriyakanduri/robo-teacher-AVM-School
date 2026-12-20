// People API. Every route is guarded to admin|teacher; canManage() decides who may touch whom.
//   GET    /api/users?q=&role=&class_id=&status=&page=&pageSize=   list, paginated (teachers only ever see students)
//   GET    /api/users/export?...same filters   CSV download of the filtered list (max 1000 rows)
//   POST   /api/users/:id/unlock              clear a login lockout

//   POST   /api/users                         create (teachers: students only)
//   PATCH  /api/users/:id                     edit name/class/active (role change: admin only)
//   DELETE /api/users/:id                     soft delete (admin only) {reason}
//   POST   /api/users/:id/reset-password      new temporary password, shown once
//   POST   /api/users/import                  bulk-add students ({csv, dryRun}); preview up to 500 rows, commit 100 per call
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, hashPassword, type Role, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { clearLimit, overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { USERNAME, USER_COLS, badNameStart, canManage, cleanName, parseCsv, statusOf, tempPassword, toCsv } from "./_lib/people";

export const config = { path: ["/api/users", "/api/users/*"] };

// 500 students per file. bcryptjs is slow, so the PREVIEW (no hashing) takes the whole file, while each COMMIT call
// hashes at most COMMIT_ROWS passwords. The browser sends a big file in several commit calls.
const MAX_PREVIEW_ROWS = 500;
const COMMIT_ROWS = 100;
const IMPORT_COST = 8; // random one-time passwords, re-hashed at cost 12 when the student sets their own
const PAGE_MAX = 100;
const EXPORT_MAX = 1000;
const uuid = z.string().uuid();
const nameField = z.string().transform(cleanName).refine((s) => s.length >= 1 && s.length <= 100, "Name must be 1 to 100 characters.")
  .refine((s) => !badNameStart(s), "Name cannot start with = + - or @.");
const usernameField = z.string().trim().toLowerCase().regex(USERNAME, "Username: 3 to 32 letters, numbers, dot, dash or underscore.");
const role = z.enum(["admin", "teacher", "student"]);

type Actor = SessionUser;
const firstError = (e: z.ZodError) => e.issues[0]?.message ?? "Invalid input.";
const isDup = (e: { code?: string } | null) => e?.code === "23505";

async function classExists(id: string) {
  const { data } = await db.from("classes").select("id").eq("id", id).is("deleted_at", null).maybeSingle();
  return !!data;
}

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin", "teacher"] });
  if (g instanceof Response) return g;
  const actor: Actor = g;

  const parts = new URL(req.url).pathname.replace(/^\/api\/users\/?/, "").split("/").filter(Boolean);
  const m = req.method;
  if (parts.length === 0) {
    if (m === "GET") return list(req, actor);
    if (m === "POST") return create(req, actor);
  } else if (parts.length === 1 && parts[0] === "import" && m === "POST") {
    return importCsv(req, actor);
  } else if (parts.length === 1 && parts[0] === "export" && m === "GET") {
    return exportCsv(req, actor);
  } else if (uuid.safeParse(parts[0]).success) {
    const id = parts[0];
    if (parts.length === 1 && m === "PATCH") return update(req, actor, id);
    if (parts.length === 1 && m === "DELETE") return remove(req, actor, id);
    if (parts.length === 2 && parts[1] === "reset-password" && m === "POST") return resetPassword(actor, id);
    if (parts.length === 2 && parts[1] === "unlock" && m === "POST") return unlock(actor, id);
  }
  return fail(404, "Not found.");
};

const STATUSES = ["active", "suspended", "deactivated"] as const;

/** Filters shared by the list and the export. Everything is enforced server-side. */
function filtered(sp: URLSearchParams, actor: Actor, cols: string, withCount: boolean) {
  let q = db.from("users").select(cols, withCount ? { count: "exact" } : undefined).is("deleted_at", null);
  if (actor.role === "teacher") q = q.eq("role", "student"); // server-enforced, not a UI filter
  else if (role.safeParse(sp.get("role")).success) q = q.eq("role", sp.get("role")!);
  const cid = sp.get("class_id");
  if (cid && uuid.safeParse(cid).success) q = q.eq("class_id", cid);
  const st = sp.get("status");
  const now = new Date().toISOString();
  if (st === "active") q = q.eq("is_active", true).or(`suspended_until.is.null,suspended_until.lte.${now}`);
  else if (st === "suspended") q = q.eq("is_active", true).gt("suspended_until", now);
  else if (st === "deactivated") q = q.eq("is_active", false);
  const s = (sp.get("q") ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 50);
  if (s) q = q.or(`name.ilike.%${s}%,username.ilike.%${s}%`);
  return q.order("role").order("name").order("id"); // id breaks ties so pages never repeat or skip a row
}

async function list(req: Request, actor: Actor) {
  const sp = new URL(req.url).searchParams;
  const page = Math.max(1, Math.min(10_000, parseInt(sp.get("page") ?? "1", 10) || 1));
  const size = Math.max(1, Math.min(PAGE_MAX, parseInt(sp.get("pageSize") ?? "50", 10) || 50));
  const from = (page - 1) * size;
  const { data, error, count } = await filtered(sp, actor, USER_COLS, true).range(from, from + size - 1);
  if (error) { console.error("users list:", error.message); return fail(500, "Server error."); }
  const users = ((data ?? []) as unknown as Parameters<typeof statusOf>[0][]).map((u) => ({ ...u, status: statusOf(u) }));
  return json({ users, total: count ?? users.length, page, pageSize: size });
}

async function exportCsv(req: Request, actor: Actor) {
  if (await overLimit(`export:${actor.id}`, 20, 900)) return fail(429, "Too many exports. Try again later.");
  const sp = new URL(req.url).searchParams;
  const [{ data, error }, { data: cls }] = await Promise.all([
    filtered(sp, actor, USER_COLS, false).limit(EXPORT_MAX),
    db.from("classes").select("id,name"),
  ]);
  if (error) { console.error("users export:", error.message); return fail(500, "Server error."); }
  const cname = new Map((cls ?? []).map((c) => [c.id as string, c.name as string]));
  type Row = { id: string; name: string; username: string; role: string; class_id: string | null; is_active: boolean; suspended_until: string | null; status_reason: string | null; last_login_at: string | null; created_at: string };
  const rows = ((data ?? []) as unknown as Row[]).map((u) => [u.id, u.name, u.username, u.role, u.class_id ? cname.get(u.class_id) ?? "" : "",
    statusOf(u), u.suspended_until ?? "", u.status_reason ?? "", u.last_login_at ?? "", u.created_at]);
  await audit(actor.id, "users_export", "user", null, null, { count: rows.length });
  return new Response(toCsv(["id", "name", "username", "role", "class", "status", "suspended_until", "status_reason", "last_login", "created"], rows), {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="students.csv"', "Cache-Control": "no-store" },
  });
}

const CreateBody = z.object({
  name: nameField,
  username: usernameField,
  role,
  class_id: z.string().uuid().nullable().optional(),
});

async function create(req: Request, actor: Actor) {
  const parsed = CreateBody.safeParse(await readJson(req));
  if (!parsed.success) return fail(400, firstError(parsed.error));
  const b = parsed.data;
  if (!canManage(actor, b.role)) return fail(403, "You can only add students.");
  if (b.role === "student") {
    if (!b.class_id || !(await classExists(b.class_id))) return fail(400, "Choose a class for the student.");
  } else if (b.class_id) return fail(400, "Teachers and admins do not belong to a class.");

  const pw = tempPassword();
  const { data, error } = await db
    .from("users")
    .insert({ name: b.name, username: b.username, role: b.role, class_id: b.role === "student" ? b.class_id : null,
      password_hash: await hashPassword(pw), must_change_password: true })
    .select(USER_COLS)
    .single();
  if (isDup(error)) return fail(409, "That username is already taken.");
  if (error || !data) { console.error("user create:", error?.message); return fail(500, "Could not create the user."); }

  await audit(actor.id, "user_create", "user", data.id, null, data);
  return json({ user: data, tempPassword: pw }, 201);
}

const UpdateBody = z.object({
  name: nameField.optional(),
  class_id: z.string().uuid().nullable().optional(),
  role: role.optional(),
  is_active: z.boolean().optional(),
}).refine((o) => Object.keys(o).length > 0, "Nothing to change.");

async function loadTarget(id: string) {
  const { data } = await db.from("users").select(USER_COLS + ",session_version").eq("id", id).is("deleted_at", null).maybeSingle();
  return data as unknown as null | { id: string; role: Role; class_id: string | null; is_active: boolean; name: string; username: string; session_version: number };
}

async function update(req: Request, actor: Actor, id: string) {
  const parsed = UpdateBody.safeParse(await readJson(req));
  if (!parsed.success) return fail(400, firstError(parsed.error));
  const b = parsed.data;

  const target = await loadTarget(id);
  if (!target) return fail(404, "User not found.");
  if (!canManage(actor, target.role)) return fail(403, "You are not allowed to change this user.");

  const self = target.id === actor.id;
  if (b.role !== undefined && actor.role !== "admin") return fail(403, "Only an admin can change roles.");
  if (self && (b.role !== undefined && b.role !== target.role)) return fail(400, "You cannot change your own role.");
  if (self && b.is_active === false) return fail(400, "You cannot deactivate yourself.");

  const finalRole = b.role ?? target.role;
  const finalClass = b.class_id !== undefined ? b.class_id : target.class_id;
  if (finalRole === "student") {
    if (!finalClass || !(await classExists(finalClass))) return fail(400, "Choose a class for the student.");
  } else if (finalClass) return fail(400, "Teachers and admins do not belong to a class.");

  const patch: Record<string, unknown> = { class_id: finalRole === "student" ? finalClass : null };
  if (b.name !== undefined) patch.name = b.name;
  if (b.role !== undefined) patch.role = b.role;
  if (b.is_active !== undefined) patch.is_active = b.is_active;
  if (b.is_active === false && target.is_active) patch.session_version = target.session_version + 1;

  const { data, error } = await db.from("users").update(patch).eq("id", id).is("deleted_at", null).select(USER_COLS).single();
  if (error || !data) { console.error("user update:", error?.message); return fail(500, "Could not save changes."); }

  const action = b.is_active === false && target.is_active ? "user_deactivate"
    : b.is_active === true && !target.is_active ? "user_reactivate" : "user_update";
  const { session_version: _sv, ...before } = target; // the counter is not something to show in the audit trail
  await audit(actor.id, action, "user", id, before, data);
  return json({ user: data });
}

const DeleteBody = z.object({ reason: z.string().transform((x) => x.trim()).refine((x) => x.length >= 3 && x.length <= 500, "Give a reason (3 to 500 characters).") });

async function remove(req: Request, actor: Actor, id: string) {
  if (actor.role !== "admin") return fail(403, "Only an admin can delete users.");
  if (id === actor.id) return fail(400, "You cannot delete yourself.");
  const parsed = DeleteBody.safeParse(await readJson(req));
  if (!parsed.success) return fail(400, firstError(parsed.error));
  const target = await loadTarget(id);
  if (!target) return fail(404, "User not found.");
  const { error } = await db.from("users").update({
    deleted_at: new Date().toISOString(), is_active: false, status_reason: parsed.data.reason, session_version: target.session_version + 1,
  }).eq("id", id);
  if (error) return fail(500, "Could not delete the user.");
  await db.from("moderation_actions").insert({ user_id: id, admin_id: actor.id, action: "delete", reason: parsed.data.reason });
  const { session_version: _v, ...before } = target;
  await audit(actor.id, "user_delete", "user", id, before, { reason: parsed.data.reason }); // before_json lets the Activity screen restore it
  return json({ ok: true });
}

async function resetPassword(actor: Actor, id: string) {
  if (await overLimit(`reset:${actor.id}`, 30, 900)) return fail(429, "Too many resets. Try again later.");
  if (id === actor.id) return fail(400, "Use “Change password” for your own account.");
  const target = await loadTarget(id);
  if (!target) return fail(404, "User not found.");
  if (!canManage(actor, target.role)) return fail(403, "You are not allowed to reset this password.");

  const pw = tempPassword();
  // Bumping session_version signs the person out everywhere: a stolen or shared session cannot outlive the reset.
  const { error } = await db.from("users").update({
    password_hash: await hashPassword(pw), must_change_password: true, session_version: target.session_version + 1,
  }).eq("id", id);
  if (error) return fail(500, "Could not reset the password.");
  await clearLimit(`login:u:${target.username}`);
  await audit(actor.id, "password_reset", "user", id, null, { username: target.username }); // never log the password
  return json({ tempPassword: pw });
}

async function unlock(actor: Actor, id: string) {
  const target = await loadTarget(id);
  if (!target) return fail(404, "User not found.");
  if (!canManage(actor, target.role)) return fail(403, "You are not allowed to unlock this account.");
  await clearLimit(`login:u:${target.username}`);
  await audit(actor.id, "login_unlock", "user", id, null, { username: target.username });
  return json({ ok: true });
}

const ImportBody = z.object({ csv: z.string().min(1).max(100_000), dryRun: z.boolean().optional() });

async function importCsv(req: Request, actor: Actor) {
  if (await overLimit(`import:${actor.id}`, 60, 900)) return fail(429, "Too many imports. Try again later.");
  const parsed = ImportBody.safeParse(await readJson(req, 120_000));
  if (!parsed.success) return fail(400, "Paste or choose a CSV file first.");
  const dryRun = parsed.data.dryRun === true;

  let rows = parseCsv(parsed.data.csv);
  if (rows.length && rows[0].some((c) => c.trim().toLowerCase() === "username")) rows = rows.slice(1); // header row
  if (rows.length === 0) return fail(400, "The file has no students in it.");
  const limit = dryRun ? MAX_PREVIEW_ROWS : COMMIT_ROWS;
  if (rows.length > limit)
    return fail(400, dryRun ? `Please import at most ${MAX_PREVIEW_ROWS} students per file.` : `Send at most ${COMMIT_ROWS} students per request.`);

  const { data: classes } = await db.from("classes").select("id,name").is("deleted_at", null);
  const byName = new Map((classes ?? []).map((c) => [c.name.toLowerCase(), c.id as string]));
  const idToName = new Map((classes ?? []).map((c) => [c.id as string, c.name as string]));

  type Good = { row: number; name: string; username: string; class_id: string };
  const good: Good[] = [];
  const errors: { row: number; message: string }[] = [];
  const seen = new Set<string>();

  rows.forEach((r, i) => {
    const row = i + 1;
    const [rawName = "", rawUser = "", rawClass = ""] = r;
    const name = cleanName(rawName);
    const username = rawUser.trim().toLowerCase();
    const cls = byName.get(rawClass.trim().toLowerCase().replace(/^class\s*/, ""));
    if (!name || name.length > 100 || badNameStart(name)) return void errors.push({ row, message: "Missing or invalid name." });
    if (!USERNAME.test(username)) return void errors.push({ row, message: `Invalid username “${username.slice(0, 40)}”.` });
    if (!cls) return void errors.push({ row, message: `Unknown class “${rawClass.trim().slice(0, 20)}”. Use Nursery, LKG, UKG or 1 to 10.` });
    if (seen.has(username)) return void errors.push({ row, message: `Username “${username}” appears twice in the file.` });
    seen.add(username);
    good.push({ row, name, username, class_id: cls });
  });

  if (good.length) {
    // Look up in slices of 100 so the request URL stays short even for a 500-row preview.
    const takenSet = new Set<string>();
    for (let i = 0; i < good.length; i += 100) {
      const { data: taken, error } = await db.from("users").select("username").in("username", good.slice(i, i + 100).map((x) => x.username));
      if (error) { console.error("import lookup:", error.message); return fail(500, "Server error."); }
      for (const t of taken ?? []) takenSet.add(t.username as string);
    }
    for (let i = good.length - 1; i >= 0; i--)
      if (takenSet.has(good[i].username)) {
        errors.push({ row: good[i].row, message: `Username “${good[i].username}” is already taken.` });
        good.splice(i, 1);
      }
  }
  errors.sort((a, b) => a.row - b.row);

  if (dryRun || good.length === 0) return json({ total: rows.length, valid: good.length, errors, created: [] });

  // Every student gets a different password (re-draw on the astronomically unlikely clash).
  const used = new Set<string>();
  const pws = good.map(() => { let p = tempPassword(); while (used.has(p)) p = tempPassword(); used.add(p); return p; });
  const hashes = await Promise.all(good.map((_, i) => hashPassword(pws[i], IMPORT_COST)));
  const records = good.map((x, i) => ({ name: x.name, username: x.username, role: "student", class_id: x.class_id,
    password_hash: hashes[i], must_change_password: true }));

  const createdIdx: number[] = [];
  const { data: inserted, error } = await db.from("users").insert(records).select("id,username");
  if (!error && inserted) good.forEach((_, i) => createdIdx.push(i));
  else if (isDup(error)) {
    // Someone took a username between the preview and now. Insert one by one so the rest still go in; nothing is duplicated.
    for (let i = 0; i < records.length; i++) {
      const { error: e1 } = await db.from("users").insert(records[i]);
      if (!e1) createdIdx.push(i);
      else if (isDup(e1)) errors.push({ row: good[i].row, message: `Username “${good[i].username}” was taken while importing.` });
      else { console.error("import row:", e1.message); errors.push({ row: good[i].row, message: "Could not be saved." }); }
    }
    errors.sort((a, b) => a.row - b.row);
  } else { console.error("import:", error?.message); return fail(500, "Import failed. Nothing was saved."); }

  const made = createdIdx.map((i) => good[i]);
  if (made.length) await audit(actor.id, "user_import", "user", null, null, { count: made.length, usernames: made.map((x) => x.username) });
  const created = createdIdx.map((i) => ({ name: good[i].name, username: good[i].username, class: idToName.get(good[i].class_id) ?? "", tempPassword: pws[i] }));
  return json({ total: rows.length, valid: made.length, errors, created }, 201);
}
