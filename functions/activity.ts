// Activity log (admin + teacher).
//   GET  /api/activity?filter=changes|deleted|logins|students&before=<id>   newest first, 40 per page
//   POST /api/activity/:id/restore                                         undo ONE delete, once
// Admins see everyone's activity. Teachers see only their own. The raw before/after JSON stays on the server.
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { clearLessonCache } from "./_lib/extensions";
import { ADMIN_ONLY_RESTORE, RESTORABLE, detail, label } from "./_lib/activity";

export const config = { path: ["/api/activity", "/api/activity/*"] };

const PAGE = 40;
const NOISY = ["login", "login_failed", "login_blocked", "topic_complete", "test_submit", "lesson_generate"];
const FILTERS: Record<string, { in?: string[]; notIn?: string[] }> = {
  changes: { notIn: NOISY },
  deleted: { in: [...RESTORABLE] },
  logins: { in: ["login", "login_failed", "login_blocked", "password_change"] },
  students: { in: ["topic_complete", "test_submit"] },
  moderation: { in: ["user_warn", "user_suspend", "user_unsuspend", "user_deactivate", "user_reactivate", "user_delete", "report_create", "report_review", "login_blocked"] },
};

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin", "teacher"] });
  if (g instanceof Response) return g;
  const parts = new URL(req.url).pathname.replace(/^\/api\/activity\/?/, "").split("/").filter(Boolean);
  if (parts.length === 0 && req.method === "GET") return list(req, g);
  if (parts.length === 2 && parts[1] === "restore" && req.method === "POST" && /^\d{1,15}$/.test(parts[0])) return restore(g, Number(parts[0]));
  return fail(404, "Not found.");
};

async function list(req: Request, actor: SessionUser) {
  const sp = new URL(req.url).searchParams;
  const f = FILTERS[sp.get("filter") ?? "changes"];
  if (!f) return fail(400, "Unknown filter.");
  const beforeId = z.coerce.number().int().positive().max(1e15).safeParse(sp.get("before"));

  let q = db.from("audit_log")
    .select("id,user_id,action,entity,entity_id,before_json,after_json,created_at,restored_at")
    .order("id", { ascending: false }).limit(PAGE + 1);
  if (f.in) q = q.in("action", f.in);
  if (f.notIn) q = q.not("action", "in", `(${f.notIn.join(",")})`);
  if (actor.role === "teacher") q = q.eq("user_id", actor.id);
  if (beforeId.success && sp.get("before")) q = q.lt("id", beforeId.data);

  const { data, error } = await q;
  if (error) { console.error("activity list:", error.message); return fail(500, "Server error."); }
  const rows = data ?? [];
  const more = rows.length > PAGE;
  const page = rows.slice(0, PAGE);

  const ids = [...new Set(page.map((r) => r.user_id as string | null).filter((x): x is string => !!x))];
  const { data: us } = ids.length ? await db.from("users").select("id,name").in("id", ids) : { data: [] };
  const names = new Map((us ?? []).map((u) => [u.id as string, u.name as string]));

  const items = page.map((r) => {
    const action = r.action as string;
    const mine = actor.role === "admin" || !ADMIN_ONLY_RESTORE.has(action);
    return {
      id: r.id as number,
      at: r.created_at as string,
      who: r.user_id ? names.get(r.user_id as string) ?? "Unknown" : "Not logged in",
      what: label(action),
      detail: action === "login_failed" ? "" : detail(action, r.before_json as never, r.after_json as never),
      restorable: RESTORABLE.has(action) && mine && !r.restored_at,
      restored: !!r.restored_at,
    };
  });
  return json({ items, next: more ? items[items.length - 1].id : null });
}

const fromJson = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const isUuid = (v: unknown): v is string => z.string().uuid().safeParse(v).success;

async function classLive(id: unknown) {
  if (!isUuid(id)) return false;
  const { data } = await db.from("classes").select("id").eq("id", id).is("deleted_at", null).maybeSingle();
  return !!data;
}
async function subjectLive(id: unknown) {
  if (!isUuid(id)) return false;
  const { data } = await db.from("subjects").select("id").eq("id", id).is("deleted_at", null).maybeSingle();
  return !!data;
}

/** Returns an error message to show the person, or null when the item was brought back. */
async function undo(action: string, entityId: string | null, before: Record<string, unknown>): Promise<string | null> {
  if (!isUuid(entityId)) return "This entry has no item to restore.";

  if (action === "user_delete") {
    const role = before.role;
    if (role === "student" && !(await classLive(before.class_id))) return "That student's class was deleted. Restore the class first.";
    const { data, error } = await db.from("users").update({ deleted_at: null, is_active: before.is_active !== false }).eq("id", entityId).not("deleted_at", "is", null).select("id");
    if (error) return "Could not restore the user.";
    return data?.length ? null : "That user is already back.";
  }
  if (action === "class_delete") {
    const { data, error } = await db.from("classes").update({ deleted_at: null }).eq("id", entityId).not("deleted_at", "is", null).select("id");
    if (error) return "Could not restore the class.";
    return data?.length ? null : "That class is already back.";
  }
  if (action === "subject_delete") {
    const subject = fromJson(before.subject);
    const ts = before.deleted_at;
    if (typeof ts !== "string") return "This entry is too old to restore safely.";
    if (!(await classLive(subject.class_id))) return "The class of this subject was deleted. Restore the class first.";
    const { data, error } = await db.rpc("restore_subject", { p_id: entityId, p_ts: ts });
    if (error) { console.error("restore_subject:", error.message); return "Could not restore the subject."; }
    return data ? null : "That subject is already back.";
  }
  if (action === "topic_delete") {
    if (!(await subjectLive(before.subject_id))) return "The subject of this topic was deleted. Restore the subject first.";
    const { data, error } = await db.from("topics").update({ deleted_at: null }).eq("id", entityId).not("deleted_at", "is", null).select("id");
    if (error) return "Could not restore the topic.";
    return data?.length ? null : "That topic is already back.";
  }
  if (action === "extension_delete") {
    const topicId = before.topic_id;
    if (!isUuid(topicId)) return "This entry has no topic.";
    const { data: t } = await db.from("topics").select("id,subjects!inner(deleted_at)").eq("id", topicId).is("deleted_at", null).is("subjects.deleted_at", null).maybeSingle();
    if (!t) return "The topic of this extension was deleted. Restore the topic first.";
    const { data, error } = await db.from("topic_extensions").update({ deleted_at: null }).eq("id", entityId).not("deleted_at", "is", null).select("id");
    if (error) return "Could not restore the extension.";
    if (!data?.length) return "That extension is already back.";
    await clearLessonCache(topicId); // the lesson's inputs changed, so any cached lesson is stale
    return null;
  }
  return "This kind of entry cannot be restored.";
}

async function restore(actor: SessionUser, id: number) {
  if (await overLimit(`restore:${actor.id}`, 30, 900)) return fail(429, "Too many restores. Try again later.");
  const { data: row } = await db.from("audit_log").select("id,user_id,action,entity_id,before_json,restored_at").eq("id", id).maybeSingle();
  if (!row) return fail(404, "Entry not found.");
  const action = row.action as string;
  if (!RESTORABLE.has(action)) return fail(400, "This entry cannot be restored.");
  if (ADMIN_ONLY_RESTORE.has(action) && actor.role !== "admin") return fail(403, "Only an admin can restore this.");
  if (actor.role === "teacher" && row.user_id !== actor.id) return fail(403, "You can only restore things you deleted.");
  if (row.restored_at) return fail(409, "This was already restored.");

  // Claim the entry first. If two people click at once, only one gets past this line.
  const { data: claimed } = await db.from("audit_log").update({ restored_at: new Date().toISOString(), restored_by: actor.id })
    .eq("id", id).is("restored_at", null).select("id");
  if (!claimed?.length) return fail(409, "This was already restored.");

  const problem = await undo(action, row.entity_id as string | null, fromJson(row.before_json));
  if (problem) {
    await db.from("audit_log").update({ restored_at: null, restored_by: null }).eq("id", id); // give the claim back
    return fail(409, problem);
  }
  await audit(actor.id, "restore", String(action).split("_")[0], row.entity_id as string | null, null, { from_audit_id: id, action });
  return json({ ok: true });
}
