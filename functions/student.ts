// Student screens API (students only).
//   GET  /api/student/home   class, subjects with topic states (done / open / locked), stats, badges
//   POST /api/student/quiz   {topic_id, language, version, answers:[0..3 x3]}  graded HERE, never in the browser
import type { Context } from "@netlify/functions";
import { z } from "zod";
import { db } from "./_lib/db";
import { guard } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { authorizeTopic, currentLesson, servedLang } from "./_lib/lessonAccess";
import { badgesOf, loadStudent, newBadges, PASS_MARK } from "./_lib/studentData";

export const config = { path: ["/api/student", "/api/student/*"] };

export default async (req: Request, _ctx: Context) => {
  const g = await guard(req, { roles: ["student"] });
  if (g instanceof Response) return g;
  const user = g;
  const sub = new URL(req.url).pathname.replace(/^\/api\/student\/?/, "");

  if (sub === "home" && req.method === "GET") {
    try {
      const [d, warn] = await Promise.all([
        loadStudent(user),
        // The newest warning from the last 14 days is shown as a banner on the student's home screen.
        db.from("moderation_actions").select("reason,created_at").eq("user_id", user.id).eq("action", "warn")
          .gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(1),
      ]);
      return json({ warning: warn.data?.[0] ?? null, class: d.className, subjects: d.subjects, stats: { completed: d.completed, total: d.total, average: d.average }, badges: badgesOf(d) });
    } catch (e) { console.error("student home:", (e as Error).message); return fail(500, "Could not load your lessons."); }
  }
  if (sub === "quiz" && req.method === "POST") return quiz(req, user);
  return fail(404, "Not found.");
};

const Body = z.object({
  topic_id: z.string().uuid(),
  language: z.enum(["en", "te", "hi"]).default("en"),
  version: z.string().min(8).max(64),
  answers: z.array(z.number().int().min(0).max(3)).min(1).max(10),
});

async function quiz(req: Request, user: import("./_lib/auth").SessionUser) {
  if (await overLimit(`quiz:${user.id}`, 60, 3600)) return fail(429, "That is a lot of tries. Take a short break and come back soon.");
  const b = Body.safeParse(await readJson(req));
  if (!b.success) return fail(400, "Answer every question first.");

  const denied = await authorizeTopic(user, b.data.topic_id);
  if (denied) return denied;
  const lesson = await currentLesson(b.data.topic_id);
  if (!lesson) return fail(404, "This lesson is not ready yet.");
  // The lesson was rewritten (or a teacher changed the topic) after the student opened it: their answers belong to the old quiz.
  if (lesson.hash.slice(0, 16) !== b.data.version) return fail(409, "This lesson was just updated. Please open it again.", "lesson_changed");

  const lang = servedLang(user.role, b.data.language, lesson.approved);
  const questions = lesson.stored[lang].quiz;
  if (b.data.answers.length !== questions.length) return fail(400, "Answer every question first.");

  const results = questions.map((q, i) => ({
    correct: b.data.answers[i] === q.answer_index,
    correct_index: q.answer_index,
    explanation: q.explanation,
  }));
  const right = results.filter((r) => r.correct).length;
  const score = Math.round((right * 100) / questions.length);
  const passed = score >= PASS_MARK;

  let completedNow = false;
  let badges: { id: string; emoji: string; name: string; description: string }[] = [];
  if (passed) {
    try {
      const data = await loadStudent(user);
      const before = badgesOf(data);
      const { data: wasNew, error } = await db.rpc("record_progress", { p_student: user.id, p_topic: b.data.topic_id, p_score: score });
      if (error) throw new Error(error.message);
      completedNow = wasNew === true;
      // Work out the badges as they will be now, without a second round of queries.
      const bi = data.badgeInput;
      const existing = bi.done.find((d) => d.topic_id === b.data.topic_id);
      if (existing) existing.quiz_score = Math.max(existing.quiz_score ?? 0, score);
      else bi.done.push({ topic_id: b.data.topic_id, completed_at: new Date().toISOString(), quiz_score: score });
      badges = newBadges(before, badgesOf(data));
    } catch (e) {
      console.error("record progress:", (e as Error).message);
      return fail(500, "Your score could not be saved. Please try the quiz again.");
    }
    if (completedNow) await audit(user.id, "topic_complete", "topic", b.data.topic_id, null, { score });
  }
  return json({ score, passed, pass_mark: PASS_MARK, right, total: questions.length, completed_now: completedNow, results, new_badges: badges });
}
