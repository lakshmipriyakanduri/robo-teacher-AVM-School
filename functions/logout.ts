import { clearedCookie } from "./_lib/auth";
import { fail, json, sameOrigin } from "./_lib/http";

export const config = { path: "/api/logout" };

export default async (req: Request) => {
  if (req.method !== "POST") return fail(405, "Method not allowed.");
  if (!sameOrigin(req)) return fail(403, "Bad origin.");
  return json({ ok: true }, 200, { "Set-Cookie": clearedCookie() });
};
