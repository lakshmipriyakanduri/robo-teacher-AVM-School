import { z } from "zod";
import { db } from "./_lib/db";
import { checkPassword, guard, hashPassword, validateNewPassword } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";

export const config = { path: "/api/change-password" };

const Body = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

export default async (req: Request) => {
  if (req.method !== "POST") return fail(405, "Method not allowed.");
  const g = await guard(req, { allowMustChange: true });
  if (g instanceof Response) return g;
  const user = g;

  if (await overLimit(`pw:${user.id}`, 5, 900)) return fail(429, "Too many attempts. Try again later.");

  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return fail(400, "Fill in both password fields.");
  const { currentPassword, newPassword } = parsed.data;

  const problem = validateNewPassword(newPassword, user.username);
  if (problem) return fail(400, problem);
  if (newPassword === currentPassword) return fail(400, "New password must be different from the old one.");

  const { data: row } = await db.from("users").select("password_hash").eq("id", user.id).single();
  if (!(await checkPassword(currentPassword, row?.password_hash ?? null))) return fail(400, "Current password is wrong.");

  const { error } = await db
    .from("users")
    .update({ password_hash: await hashPassword(newPassword), must_change_password: false })
    .eq("id", user.id);
  if (error) return fail(500, "Could not update password.");

  await audit(user.id, "password_change", "user", user.id);
  return json({ ok: true });
};
