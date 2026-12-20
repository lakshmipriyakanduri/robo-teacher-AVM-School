// Admin dashboard data (ADMIN ONLY).
//   GET /api/admin/stats                         counts, recent logins, recent reports
//   GET /api/admin/students/:id/activity         login history, progress and moderation history of one person
//   GET /api/admin/export/activity?days=30       CSV activity report for every student
import { z } from "zod";
import { db } from "./_lib/db";
import { guard } from "./_lib/auth";
import { fail, json } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { cleanName, toCsv } from "./_lib/people";

export const config = { path: ["/api/admin/*"] };

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin"] });
  if (g instanceof Response) return g;
  if (req.method !== "GET") return fail(405, "Method not allowed.");
  const parts = new URL(req.url).pathname.replace(/^\/api\/admin\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "stats" && parts.length === 1) return stats();
  if (parts[0] === "students" && parts[2] === "activity" && parts.length === 3 && z.string().uuid().safeParse(parts[1]).success) return studentActivity(parts[1]);
  if (parts[0] === "export" && parts[1] === "activity" && parts.length === 2) return exportActivity(req, g.id);
  return fail(404, "Not found.");
};

async function stats() {
  const [counts, logins, reports] = await Promise.all([
    db.rpc("admin_stats"),
    db.from("audit_log").select("user_id,created_at").eq("action", "login").order("id", { ascending: false }).limit(10),
    db.from("reports").select("id,reporter_id,reported_user_id,category,status,created_at").order("created_at", { ascending: false }).limit(5),
  ]);
  if (counts.error) { console.error("admin_stats:", counts.error.message); return fail(500, "Server error."); }
  const ids = [...new Set([
    ...(logins.data ?? []).map((r) => r.user_id as string | null),
    ...(reports.data ?? []).flatMap((r) => [r.reporter_id as string, r.reported_user_id as string | null]),
  ].filter((x): x is string => !!x))];
  const { data: us } = ids.length ? await db.from("users").select("id,name,username,role").in("id", ids) : { data: [] };
  const byId = new Map((us ?? []).map((u) => [u.id as string, u]));
  const nm = (id: string | null) => { const u = id ? byId.get(id) : undefined; return u ? `${cleanName(u.name as string)} (${u.username})` : "—"; };
  return json({
    ...(counts.data as Record<string, number>),
    recent_logins: (logins.data ?? []).map((r) => ({ who: nm(r.user_id as string | null), role: byId.get(r.user_id as string)?.role ?? null, at: r.created_at })),
    recent_reports: (reports.data ?? []).map((r) => ({ id: r.id, category: r.category, status: r.status, at: r.created_at, reporter: nm(r.reporter_id as string), reported: nm(r.reported_user_id as string | null) })),
  });
}

async function studentActivity(id: string) {
  const { data: u } = await db.from("users").select("id,name,username,role,class_id,is_active,suspended_until,status_reason,last_login_at,created_at,deleted_at").eq("id", id).maybeSingle();
  if (!u) return fail(404, "User not found.");
  const [logins, failed, prog, tests, mod, reportsAbout] = await Promise.all([
    db.from("audit_log").select("created_at").eq("user_id", id).eq("action", "login").order("id", { ascending: false }).limit(15),
    db.from("audit_log").select("created_at").eq("user_id", id).eq("action", "login_failed").order("id", { ascending: false }).limit(5),
    db.from("progress").select("completed_at,quiz_score,topics(title)").eq("student_id", id).order("completed_at", { ascending: false }).limit(10),
    db.from("tests").select("kind,score,taken_at").eq("student_id", id).order("taken_at", { ascending: false }).limit(10),
    db.from("moderation_actions").select("action,reason,until,created_at").eq("user_id", id).order("created_at", { ascending: false }).limit(20),
    db.from("reports").select("id,category,status,created_at").eq("reported_user_id", id).order("created_at", { ascending: false }).limit(10),
  ]);
  return json({
    user: { ...u, name: cleanName(u.name as string) },
    logins: (logins.data ?? []).map((r) => r.created_at),
    failed_logins: (failed.data ?? []).map((r) => r.created_at),
    progress: (prog.data ?? []).map((p: any) => ({ at: p.completed_at, score: p.quiz_score, topic: p.topics?.title ?? "" })),
    tests: tests.data ?? [],
    moderation: mod.data ?? [],
    reports_about: reportsAbout.data ?? [],
  });
}

async function exportActivity(req: Request, adminId: string) {
  if (await overLimit(`export:${adminId}`, 20, 900)) return fail(429, "Too many exports. Try again later.");
  const days = Math.max(1, Math.min(365, parseInt(new URL(req.url).searchParams.get("days") ?? "30", 10) || 30));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data: students, error } = await db.from("users").select("id,name,username,class_id,is_active,suspended_until,last_login_at")
    .eq("role", "student").is("deleted_at", null).order("name").limit(2000);
  if (error) { console.error("activity export:", error.message); return fail(500, "Server error."); }
  const [cls, logins, prog, tests] = await Promise.all([
    db.from("classes").select("id,name"),
    db.from("audit_log").select("user_id").eq("action", "login").gte("created_at", since).limit(50_000),
    db.from("progress").select("student_id,quiz_score").gte("completed_at", since).limit(50_000),
    db.from("tests").select("student_id,score").gte("taken_at", since).limit(50_000),
  ]);
  const tally = <T,>(rows: T[] | null, key: (r: T) => string) => { const m = new Map<string, T[]>(); for (const r of rows ?? []) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); } return m; };
  const L = tally(logins.data, (r) => r.user_id as string), P = tally(prog.data, (r) => r.student_id as string), T = tally(tests.data, (r) => r.student_id as string);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : "");
  const cname = new Map((cls.data ?? []).map((c) => [c.id as string, c.name as string]));
  const rows = (students ?? []).map((s) => {
    const p = P.get(s.id as string) ?? [], t = T.get(s.id as string) ?? [];
    const status = !s.is_active ? "deactivated" : s.suspended_until && new Date(s.suspended_until as string) > new Date() ? "suspended" : "active";
    return [s.name, s.username, cname.get(s.class_id as string) ?? "", status, s.last_login_at ?? "", (L.get(s.id as string) ?? []).length,
      p.length, avg(p.map((x: any) => x.quiz_score ?? 0)), t.length, avg(t.map((x: any) => x.score))];
  });
  await audit(adminId, "activity_export", "user", null, null, { days, rows: rows.length });
  return new Response(toCsv(["name", "username", "class", "status", "last_login", `logins_last_${days}d`, `topics_completed_last_${days}d`, "avg_quiz_score", `tests_last_${days}d`, "avg_test_score"], rows), {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="activity-${days}d.csv"`, "Cache-Control": "no-store" },
  });
}
