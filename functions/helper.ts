// Ask / Translate / Grammar for logged-in users.
//   POST /api/helper  {mode:"ask"|"translate"|"grammar", text, language, topic_id?}
// `language` is the language of the answer (ask), the target language (translate) or the language of the explanation (grammar).
// Questions are NOT stored anywhere: children's typing is not kept.
import { z } from "zod";
import { db } from "./_lib/db";
import { guard } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { cleanText, topicContext } from "./_lib/extensions";
import { authorizeTopic } from "./_lib/lessonAccess";
import { runHelper, type Context } from "./_lib/helperGen";

export const config = { path: "/api/helper" };

const Body = z.object({
  mode: z.enum(["ask", "translate", "grammar"]),
  text: z.string().transform(cleanText).refine((s) => s.length >= 2 && s.length <= 300, "Type between 2 and 300 characters."),
  language: z.enum(["en", "te", "hi"]).default("en"),
  topic_id: z.string().uuid().optional(),
});

export default async (req: Request) => {
  if (req.method !== "POST") return fail(405, "Method not allowed.");
  const g = await guard(req);
  if (g instanceof Response) return g;
  const user = g;

  const b = Body.safeParse(await readJson(req, 2_000));
  if (!b.success) return fail(400, b.error.issues[0]?.message ?? "Type something first.");

  // Spending limits: per person, and for the whole site.
  if (await overLimit(`ai:helper:${user.id}`, user.role === "student" ? 20 : 60, 3600)) return fail(429, "You asked a lot of questions. Please try again in a while.");
  if (await overLimit("ai:helper:global", 1000, 3600)) return fail(429, "Robo Teacher is busy right now. Please try again in a few minutes.");

  const c: Context = { className: null };
  if (b.data.topic_id) {
    const denied = await authorizeTopic(user, b.data.topic_id); // a student can only use topics they may open
    if (denied) return denied;
    const t = await topicContext(b.data.topic_id);
    if (t) Object.assign(c, { className: t.className, subject: t.subject, topic: t.title });
  } else if (user.class_id) {
    const { data } = await db.from("classes").select("name").eq("id", user.class_id).maybeSingle();
    c.className = (data?.name as string) ?? null;
  }

  try {
    return json({ mode: b.data.mode, ...(await runHelper(b.data.mode, b.data.text, b.data.language, c)) });
  } catch (e) {
    const msg = (e as Error).message ?? "";
    console.error("helper failed:", msg);
    if (/abort|timeout|timed out/i.test(msg)) return fail(504, "That took too long. Please try again.");
    return fail(502, "Robo Teacher could not answer right now. Please try again.");
  }
};
