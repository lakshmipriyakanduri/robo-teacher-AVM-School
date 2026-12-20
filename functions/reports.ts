// Reports of misbehaviour.
//   POST  /api/reports          student: {category, details, reported_username?}   (students only; the reporter is ALWAYS the session user)
//   GET   /api/reports/mine     student: my own reports, status only
//   GET   /api/reports?status=&page=   admin: review queue
//   PATCH /api/reports/:id      admin: {status: reviewed|dismissed|actioned, note?}
// A student can create a report and see the status of their own. They cannot read anyone else's, edit a report,
// or touch moderation records: those routes check the role on the server.
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { cleanName, statusOf } from "./_lib/people";

export const config = { path: ["/api/reports", "/api/reports/*"] };

const PAGE = 25;
const CATEGORIES = ["bullying", "inappropriate_language", "cheating", "unsafe_content", "other"] as const;
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/g, "").trim();

export default async (req: Request) => {
  const parts = new URL(req.url).pathname.replace(/^\/api\/reports\/?/, "").split("/").filter(Boolean);
  const m = req.method;
  if (parts.length === 0 && m === "POST") {
    const g = await guard(req, { roles: ["student"] });
    return g instanceof Response ? g : create(req, g);
  }
  if (parts.length === 1 && parts[0] === "mine" && m === "GET") {
    const g = await guard(req, { roles: ["student"] });
    return g instanceof Response ? g : mine(g);
  }
  if (parts.length === 0 && m === "GET") {
    const g = await guard(req, { roles: ["admin"] });
    return g instanceof Response ? g : list(req);
  }
  if (parts.length === 1 && m === "PATCH" && z.string().uuid().safeParse(parts[0]).success) {
    const g = await guard(req, { roles: ["admin"] });
    return g instanceof Response ? g : review(req, g, parts[0]);
  }
  return fail(404, "Not found.");
};

const CreateBody = z.object({
  category: z.enum(CATEGORIES),
  details: z.string().transform(clean).refine((s) => s.length >= 5 && s.length <= 1000, "Please write 5 to 1000 characters about what happened."),
  reported_username: z.string().trim().toLowerCase().max(60).optional(),
});

async function create(req: Request, user: SessionUser) {
  if (await overLimit(`report:${user.id}`, 5, 3600)) return fail(429, "You have sent several reports already. Please wait a little and try again.");
  const parsed = CreateBody.safeParse(await readJson(req, 4000));
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Please fill in the form.");
  const b = parsed.data;

  let reportedId: string | null = null;
  const typed = b.reported_username ? clean(b.reported_username).slice(0, 60) : "";
  if (typed) {
    if (typed === user.username) return fail(400, "You cannot report yourself.");
    const { data: t } = await db.from("users").select("id").eq("username", typed).is("deleted_at", null).maybeSingle();
    if (t) {
      if (t.id === user.id) return fail(400, "You cannot report yourself.");
      reportedId = t.id as string;
    }
    // If no such user exists we still keep the text, and say "thank you" either way, so the form cannot be used to probe usernames.
  }

  const { data, error } = await db.from("reports")
    .insert({ reporter_id: user.id, reported_user_id: reportedId, reported_text: typed || null, category: b.category, details: b.details })
    .select("id").single();
  if (error || !data) { console.error("report create:", error?.message); return fail(500, "Could not send your report. Please try again."); }
  await audit(user.id, "report_create", "report", data.id as string, null, { category: b.category });
  return json({ ok: true }, 201);
}

async function mine(user: SessionUser) {
  const { data, error } = await db.from("reports").select("id,category,status,created_at")
    .eq("reporter_id", user.id).order("created_at", { ascending: false }).limit(20);
  if (error) return fail(500, "Server error.");
  return json({ reports: data ?? [] });
}

async function list(req: Request) {
  const sp = new URL(req.url).searchParams;
  const status = z.enum(["open", "reviewed", "dismissed", "actioned"]).safeParse(sp.get("status"));
  const page = Math.max(1, Math.min(10_000, parseInt(sp.get("page") ?? "1", 10) || 1));
  let q = db.from("reports")
    .select("id,reporter_id,reported_user_id,reported_text,category,details,status,reviewed_at,resolution_note,created_at", { count: "exact" })
    .order("created_at", { ascending: false }).range((page - 1) * PAGE, page * PAGE - 1);
  if (status.success) q = q.eq("status", status.data);
  const { data, error, count } = await q;
  if (error) { console.error("reports list:", error.message); return fail(500, "Server error."); }

  const rows = data ?? [];
  const ids = [...new Set(rows.flatMap((r) => [r.reporter_id, r.reported_user_id]).filter((x): x is string => !!x))];
  const { data: us } = ids.length
    ? await db.from("users").select("id,name,username,is_active,deleted_at,suspended_until").in("id", ids)
    : { data: [] };
  const byId = new Map((us ?? []).map((u) => [u.id as string, u]));
  const who = (id: string | null) => {
    const u = id ? byId.get(id) : undefined;
    return u ? { id: u.id as string, name: cleanName(u.name as string), username: u.username as string, status: statusOf(u as never) } : null;
  };
  const reports = rows.map((r) => ({
    id: r.id, category: r.category, details: r.details, status: r.status, created_at: r.created_at,
    reviewed_at: r.reviewed_at, resolution_note: r.resolution_note, reported_text: r.reported_text,
    reporter: who(r.reporter_id as string), reported: who(r.reported_user_id as string | null),
  }));
  return json({ reports, total: count ?? reports.length, page, pageSize: PAGE });
}

const ReviewBody = z.object({
  status: z.enum(["reviewed", "dismissed", "actioned"]),
  note: z.string().transform(clean).refine((s) => s.length <= 500, "Note is too long (500 characters max).").optional(),
});

async function review(req: Request, admin: SessionUser, id: string) {
  const parsed = ReviewBody.safeParse(await readJson(req, 3000));
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid input.");
  const { data: before } = await db.from("reports").select("id,status,reported_user_id").eq("id", id).maybeSingle();
  if (!before) return fail(404, "Report not found.");
  const { data, error } = await db.from("reports")
    .update({ status: parsed.data.status, reviewed_by: admin.id, reviewed_at: new Date().toISOString(), resolution_note: parsed.data.note || null })
    .eq("id", id).select("id,status").single();
  if (error || !data) return fail(500, "Could not save the review.");
  await audit(admin.id, "report_review", "report", id, { status: before.status }, { status: parsed.data.status });
  return json({ report: data });
}
