import { guard } from "./_lib/auth";
import { fail, json } from "./_lib/http";

export const config = { path: "/api/me" };

export default async (req: Request) => {
  if (req.method !== "GET") return fail(405, "Method not allowed.");
  const g = await guard(req, { allowMustChange: true });
  if (g instanceof Response) return g;
  return json({ user: g });
};
