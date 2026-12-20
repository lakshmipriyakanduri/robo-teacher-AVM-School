import type { Context } from "@netlify/functions";
import { z } from "zod";
import { db } from "./_lib/db";
import { checkPassword, sessionCookie, signSession, suspendedMessage } from "./_lib/auth";
import { fail, json, readJson, sameOrigin } from "./_lib/http";
import { clearLimit, overLimit, peek } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";

export const config = { path: "/api/login" };

const Body = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(200),
});

export default async (req: Request, ctx: Context) => {
  if (req.method !== "POST") return fail(405, "Method not allowed.");
  if (!sameOrigin(req)) return fail(403, "Bad origin.");

  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return fail(400, "Enter your username and password.");
  const { username, password } = parsed.data;

  // Shared school Wi-Fi: a whole class shares one IP address, so the IP counter must NOT count successful logins.
  //  - per username: 5 tries per 15 minutes, counted up front (stops guessing), cleared on a good login
  //  - per IP: 100 FAILED tries per 15 minutes, counted only after a failure
  const userKey = `login:u:${username}`;
  const ipKey = `login:ip:${ctx.ip}`;
  const [ipFails, byUser] = await Promise.all([peek(ipKey), overLimit(userKey, 5, 900)]);
  if (ipFails >= 100 || byUser) return fail(429, "Too many attempts. Try again in 15 minutes.");

  const { data: u } = await db
    .from("users")
    .select("id,password_hash,is_active,deleted_at,suspended_until,session_version")
    .eq("username", username)
    .maybeSingle();

  const ok = await checkPassword(password, u?.password_hash ?? null);
  if (u && ok && !u.deleted_at) {
    // The password was right, so it is safe to say why the account cannot be used (a wrong guess learns nothing).
    if (!u.is_active) {
      await audit(u.id, "login_blocked", "user", u.id, null, { reason: "deactivated" });
      return fail(403, "This account has been deactivated. Please speak to your school admin.", "deactivated");
    }
    if (u.suspended_until && new Date(u.suspended_until) > new Date()) {
      await audit(u.id, "login_blocked", "user", u.id, null, { reason: "suspended" });
      return fail(403, suspendedMessage(u.suspended_until), "suspended");
    }
  }
  if (!u || !ok || !u.is_active || u.deleted_at) {
    await overLimit(ipKey, 100, 900); // count this failure against the IP
    // The typed username is only logged when it is a real account (people sometimes type a password there).
    await audit(u?.id ?? null, "login_failed", "user", u?.id ?? null, null, u ? { username } : null);
    return fail(401, "Wrong username or password."); // same message for every failure reason
  }

  await clearLimit(userKey);
  await audit(u.id, "login", "user", u.id);
  await db.from("users").update({ last_login_at: new Date().toISOString() }).eq("id", u.id);
  const token = await signSession(u.id, u.session_version ?? 0);
  const { data: user } = await db
    .from("users")
    .select("id,name,username,role,class_id,must_change_password")
    .eq("id", u.id)
    .single();
  return json({ user }, 200, { "Set-Cookie": sessionCookie(token) });
};
