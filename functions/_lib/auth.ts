import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { db } from "./db";
import { fail, sameOrigin } from "./http";

export type Role = "admin" | "teacher" | "student";
export interface SessionUser {
  id: string;
  name: string;
  username: string;
  role: Role;
  class_id: string | null;
  must_change_password: boolean;
}

const COOKIE = "rt_session";
const MAX_AGE = 60 * 60 * 8; // 8 hours

function secret(): Uint8Array {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error("JWT_SECRET must be set and at least 32 characters");
  return new TextEncoder().encode(s);
}

// The JWT carries ONLY the user id. Role, active flag and password-change flag are re-read from the DB
// on every request, so deactivating a user or changing a role takes effect immediately.
// `sv` is the user's session_version: a password reset or deactivation bumps it, which kills every older session.
export const signSession = (userId: string, sessionVersion = 0) =>
  new SignJWT({ sv: sessionVersion }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime(`${MAX_AGE}s`).sign(secret());

// `Secure` cookies are skipped only under `netlify dev` (plain http://localhost).
const secureFlag = () => (process.env.NETLIFY_DEV === "true" ? "" : "Secure; ");
export const sessionCookie = (token: string) =>
  `${COOKIE}=${token}; HttpOnly; ${secureFlag()}SameSite=Strict; Path=/; Max-Age=${MAX_AGE}`;
export const clearedCookie = () => `${COOKIE}=; HttpOnly; ${secureFlag()}SameSite=Strict; Path=/; Max-Age=0`;

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export const hashPassword = (pw: string, rounds = 12) => bcrypt.hash(pw, rounds);

let dummyHash: string | null = null;
/** Compare against a dummy hash when the user doesn't exist, so response time doesn't reveal valid usernames. */
export async function checkPassword(pw: string, hash: string | null): Promise<boolean> {
  if (!hash) {
    dummyHash ??= await bcrypt.hash("not-a-real-password", 12);
    await bcrypt.compare(pw, dummyHash);
    return false;
  }
  return bcrypt.compare(pw, hash);
}

export function validateNewPassword(pw: string, username: string): string | null {
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (pw.length > 100) return "Password is too long.";
  if (pw.toLowerCase() === username.toLowerCase()) return "Password cannot be the same as your username.";
  return null;
}

interface GuardOptions {
  roles?: Role[]; // allowed roles; omit = any logged-in user
  allowMustChange?: boolean; // true only for /me, /change-password
}

/**
 * Call at the top of EVERY protected function:
 *   const g = await guard(req, { roles: ["admin", "teacher"] });
 *   if (g instanceof Response) return g;
 *   const user = g;
 */
export async function guard(req: Request, opts: GuardOptions = {}): Promise<SessionUser | Response> {
  if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return fail(403, "Bad origin.");

  const token = readCookie(req, COOKIE);
  if (!token) return fail(401, "Please log in.");

  let userId: string;
  let sv = 0;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    if (!payload.sub) return fail(401, "Please log in.");
    userId = payload.sub;
    sv = typeof payload.sv === "number" ? payload.sv : 0;
  } catch {
    return fail(401, "Session expired. Please log in again.");
  }

  const { data: u, error } = await db
    .from("users")
    .select("id,name,username,role,class_id,must_change_password,is_active,deleted_at,suspended_until,status_reason,session_version")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    console.error("guard lookup failed:", error.message);
    return fail(500, "Server error.");
  }
  if (!u || !u.is_active || u.deleted_at) return fail(401, "Account not available.", "account_unavailable");
  if (u.session_version !== sv) return fail(401, "Your session ended. Please log in again.");
  // A suspension is checked on EVERY request, so it takes effect immediately and lifts itself when the time passes.
  if (u.suspended_until && new Date(u.suspended_until) > new Date())
    return fail(403, suspendedMessage(u.suspended_until), "suspended");

  if (u.must_change_password && !opts.allowMustChange)
    return fail(403, "You must change your password first.", "must_change_password");
  if (opts.roles && !opts.roles.includes(u.role as Role)) return fail(403, "You are not allowed to do this.");

  const { is_active: _a, deleted_at: _d, suspended_until: _s, status_reason: _r, session_version: _v, ...user } = u;
  return user as SessionUser;
}

export const suspendedMessage = (until: string) =>
  `Your account is suspended until ${new Date(until).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}. Please speak to your teacher or admin.`;
