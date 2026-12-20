// Moderation actions (ADMIN ONLY).
//   POST /api/moderation/:userId/warn | suspend | unsuspend | deactivate | reactivate   {reason, days?, report_id?}
// Every action is written to moderation_actions AND the audit log. Suspension and deactivation take effect on the
// very next request from that person: guard() reads the account state from the database every time.
// Deleting an account lives in users.ts (DELETE /api/users/:id, reason required).
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";

export const config = { path: ["/api/moderation/*"] };

const ACTIONS = ["warn", "suspend", "unsuspend", "deactivate", "reactivate"] as const;
type Action = (typeof ACTIONS)[number];
const DAY = 86_400_000;

const Body = z.object({
  reason: z.string().transform((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/g, "").trim())
    .refine((s) => s.length >= 3 && s.length <= 500, "Give a reason (3 to 500 characters)."),
  days: z.number().int().min(1).max(365).optional(),
  report_id: z.string().uuid().optional(),
});

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin"] });
  if (g instanceof Response) return g;
  const parts = new URL(req.url).pathname.replace(/^\/api\/moderation\/?/, "").split("/").filter(Boolean);
  const action = parts[1] as Action;
  if (req.method !== "POST" || parts.length !== 2 || !z.string().uuid().safeParse(parts[0]).success || !ACTIONS.includes(action))
    return fail(404, "Not found.");
  return act(req, g, parts[0], action);
};

async function act(req: Request, admin: SessionUser, userId: string, action: Action) {
  if (await overLimit(`mod:${admin.id}`, 120, 900)) return fail(429, "Too many moderation actions. Try again later.");
  const parsed = Body.safeParse(await readJson(req, 3000));
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid input.");
  const { reason, days, report_id } = parsed.data;
  if (action === "suspend" && !days) return fail(400, "Choose how many days the suspension lasts (1 to 365).");
  if (userId === admin.id) return fail(400, "You cannot moderate your own account.");

  const { data: t } = await db.from("users").select("id,name,username,role,is_active,suspended_until,session_version")
    .eq("id", userId).is("deleted_at", null).maybeSingle();
  if (!t) return fail(404, "User not found.");
  // Admins are never moderated here: that keeps one slip from locking everybody out of the system.
  if (t.role === "admin") return fail(403, "Admin accounts cannot be moderated here.");

  const patch: Record<string, unknown> = {};
  let until: string | null = null;
  const suspended = !!t.suspended_until && new Date(t.suspended_until as string) > new Date();
  switch (action) {
    case "warn":
      if (!t.is_active) return fail(409, "This account is deactivated.");
      break;
    case "suspend":
      if (!t.is_active) return fail(409, "This account is already deactivated.");
      until = new Date(Date.now() + days! * DAY).toISOString();
      Object.assign(patch, { suspended_until: until, status_reason: reason });
      break;
    case "unsuspend":
      if (!suspended) return fail(409, "This account is not suspended.");
      Object.assign(patch, { suspended_until: null, status_reason: null });
      break;
    case "deactivate":
      if (!t.is_active) return fail(409, "This account is already deactivated.");
      Object.assign(patch, { is_active: false, status_reason: reason, session_version: (t.session_version as number) + 1 });
      break;
    case "reactivate":
      if (t.is_active) return fail(409, "This account is already active.");
      Object.assign(patch, { is_active: true, suspended_until: null, status_reason: null });
      break;
  }

  if (Object.keys(patch).length) {
    const { error } = await db.from("users").update(patch).eq("id", userId).is("deleted_at", null);
    if (error) { console.error("moderation update:", error.message); return fail(500, "Could not apply the action."); }
  }
  const { error: e2 } = await db.from("moderation_actions").insert({ user_id: userId, admin_id: admin.id, action, reason, until, report_id: report_id ?? null });
  if (e2) console.error("moderation_actions insert:", e2.message);
  if (report_id) {
    await db.from("reports").update({ status: "actioned", reviewed_by: admin.id, reviewed_at: new Date().toISOString() })
      .eq("id", report_id).eq("status", "open");
  }
  await audit(admin.id, `user_${action}`, "user", userId, { name: t.name, username: t.username, is_active: t.is_active, suspended_until: t.suspended_until }, { reason, until, report_id: report_id ?? null, username: t.username });
  return json({ ok: true, until });
}
