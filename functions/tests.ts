// Weekly and monthly tests (students only).
//   GET  /api/tests          what is available, last scores
//   POST /api/tests/start    {kind:"weekly"|"monthly", language}   questions come from topics the student finished recently
//   POST /api/tests/submit   {session_id, answers:[0..3 | null, ...]}
// Answer keys live in test_sessions.questions on the server. The browser only ever receives question text and options.
import { randomInt } from "node:crypto";
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { servedLang } from "./_lib/lessonAccess";
import type { StoredLesson } from "./_lib/lessonSchema";
import { badgesOf, loadStudent, newBadges } from "./_lib/studentData";

export const config = { path: ["/api/tests", "/api/tests/*"] };

const KINDS = {
  weekly: { windowDays: 7, cooldownDays: 6 },
  monthly: { windowDays: 30, cooldownDays: 27 },
} as const;
type Kind = keyof typeof KINDS;
const MAX_QUESTIONS = 10;
const MIN_QUESTIONS = 3;
const SESSION_TTL_MS = 3 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

interface Snap { topic_id: string; topic: string; q: string; options: string[]; answer_index: number; explanation: string }

export default async (req: Request) => {
  const g = await guard(req, { roles: ["student"] });
  if (g instanceof Response) return g;
  const user = g;
  const sub = new URL(req.url).pathname.replace(/^\/api\/tests\/?/, "");
  try {
    if (sub === "" && req.method === "GET") return status(user);
    if (sub === "start" && req.method === "POST") return start(req, user);
    if (sub === "submit" && req.method === "POST") return submit(req, user);
  } catch (e) { console.error("tests:", (e as Error).message); return fail(500, "Something went wrong with the test."); }
  return fail(404, "Not found.");
};

/** Topics this student finished inside the window that are still visible in their class. */
async function recentTopics(user: SessionUser, kind: Kind): Promise<{ id: string; title: string }[]> {
  const since = new Date(Date.now() - KINDS[kind].windowDays * DAY).toISOString();
  const { data: prog, error } = await db.from("progress").select("topic_id").eq("student_id", user.id).gte("completed_at", since);
  if (error) throw new Error(error.message);
  const ids = (prog ?? []).map((p) => p.topic_id as string);
  if (!ids.length) return [];
  const { data: topics, error: e2 } = await db.from("topics")
    .select("id,title,subjects!inner(class_id,is_active,deleted_at)")
    .in("id", ids).eq("is_active", true).is("deleted_at", null)
    .eq("subjects.class_id", user.class_id!).eq("subjects.is_active", true).is("subjects.deleted_at", null);
  if (e2) throw new Error(e2.message);
  return (topics ?? []).map((t) => ({ id: t.id as string, title: t.title as string }));
}

async function openSession(user: SessionUser, kind: Kind) {
  const { data } = await db.from("test_sessions").select("id,kind,questions,created_at").eq("student_id", user.id).eq("kind", kind).is("submitted_at", null).maybeSingle();
  if (!data) return null;
  if (Date.now() - new Date(data.created_at as string).getTime() > SESSION_TTL_MS) return null; // stale: will be replaced
  return data as { id: string; kind: Kind; questions: Snap[]; created_at: string };
}

/** Can a new test of this kind start now? Returns a reason when not. */
async function availability(user: SessionUser, kind: Kind) {
  const open = await openSession(user, kind);
  const { data: last } = await db.from("tests").select("score,taken_at").eq("student_id", user.id).eq("kind", kind).order("taken_at", { ascending: false }).limit(1);
  const lastRow = last?.[0] ? { score: last[0].score as number, taken_at: last[0].taken_at as string } : null;
  if (open) return { available: true, resume: true, last: lastRow, reason: null as string | null, next_at: null as string | null };

  if (lastRow) {
    const next = new Date(lastRow.taken_at).getTime() + KINDS[kind].cooldownDays * DAY;
    if (next > Date.now()) return { available: false, resume: false, last: lastRow, reason: `You already took the ${kind} test. The next one opens soon.`, next_at: new Date(next).toISOString() };
  }
  const topics = await recentTopics(user, kind);
  let withLessons = 0;
  if (topics.length) {
    const { data } = await db.from("lesson_cache").select("topic_id").in("topic_id", topics.map((t) => t.id));
    withLessons = new Set((data ?? []).map((r) => r.topic_id as string)).size;
  }
  if (withLessons * 3 < MIN_QUESTIONS)
    return { available: false, resume: false, last: lastRow, reason: kind === "weekly" ? "Finish a lesson this week to unlock the weekly test." : "Finish a lesson this month to unlock the monthly test.", next_at: null };
  return { available: true, resume: false, last: lastRow, reason: null, next_at: null };
}

async function status(user: SessionUser) {
  const [weekly, monthly, hist] = await Promise.all([
    availability(user, "weekly"), availability(user, "monthly"),
    db.from("tests").select("kind,score,taken_at").eq("student_id", user.id).order("taken_at", { ascending: false }).limit(10),
  ]);
  return json({ weekly, monthly, history: hist.data ?? [] });
}

function shuffle<T>(a: T[]): T[] {
  const x = a.slice();
  for (let i = x.length - 1; i > 0; i--) { const j = randomInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; }
  return x;
}

const toClient = (id: string, kind: Kind, qs: Snap[]) => ({
  session_id: id, kind,
  questions: qs.map((q) => ({ topic: q.topic, question: q.q, options: q.options })),
});

async function start(req: Request, user: SessionUser) {
  const b = z.object({ kind: z.enum(["weekly", "monthly"]), language: z.enum(["en", "te", "hi"]).default("en") }).safeParse(await readJson(req));
  if (!b.success) return fail(400, "Choose a test.");
  if (await overLimit(`test:${user.id}`, 20, 3600)) return fail(429, "Please wait a little before starting another test.");
  const kind = b.data.kind;

  const open = await openSession(user, kind);
  if (open) return json(toClient(open.id, kind, open.questions)); // resume exactly where the same questions left off

  const a = await availability(user, kind);
  if (!a.available) return fail(403, a.reason ?? "This test is not open yet.", "not_available");

  const topics = await recentTopics(user, kind);
  const { data: rows } = await db.from("lesson_cache").select("topic_id,language_json,approved,created_at").in("topic_id", topics.map((t) => t.id)).order("created_at", { ascending: false });
  const newest = new Map<string, { stored: StoredLesson; approved: boolean }>();
  for (const r of rows ?? []) if (!newest.has(r.topic_id as string)) newest.set(r.topic_id as string, { stored: r.language_json as StoredLesson, approved: r.approved as boolean });

  const pool: Snap[] = [];
  for (const t of topics) {
    const l = newest.get(t.id);
    if (!l) continue;
    const lang = servedLang(user.role, b.data.language, l.approved);
    for (const q of l.stored[lang].quiz) pool.push({ topic_id: t.id, topic: t.title, q: q.question, options: q.options, answer_index: q.answer_index, explanation: q.explanation });
  }
  if (pool.length < MIN_QUESTIONS) return fail(403, "Finish a lesson first to unlock this test.", "not_available");
  const picked = shuffle(pool).slice(0, MAX_QUESTIONS);

  // Old, never-finished sessions would block the one-open-test rule, so clear them first.
  await db.from("test_sessions").delete().eq("student_id", user.id).eq("kind", kind).is("submitted_at", null).lt("created_at", new Date(Date.now() - SESSION_TTL_MS).toISOString());
  const { data: row, error } = await db.from("test_sessions").insert({ student_id: user.id, kind, questions: picked }).select("id").single();
  if (error?.code === "23505") {
    const again = await openSession(user, kind);
    if (again) return json(toClient(again.id, kind, again.questions));
  }
  if (error || !row) { console.error("test insert:", error?.message); return fail(500, "Could not start the test."); }
  return json(toClient(row.id as string, kind, picked), 201);
}

async function submit(req: Request, user: SessionUser) {
  const b = z.object({ session_id: z.string().uuid(), answers: z.array(z.number().int().min(0).max(3).nullable()).min(1).max(MAX_QUESTIONS) }).safeParse(await readJson(req));
  if (!b.success) return fail(400, "Something is wrong with your answers.");

  const { data: s } = await db.from("test_sessions").select("id,kind,questions,created_at,submitted_at").eq("id", b.data.session_id).eq("student_id", user.id).maybeSingle();
  if (!s) return fail(404, "Test not found.");
  if (s.submitted_at) return fail(409, "You already handed in this test.");
  if (Date.now() - new Date(s.created_at as string).getTime() > SESSION_TTL_MS) return fail(410, "This test ran out of time. Please start a new one.");
  const qs = s.questions as Snap[];
  if (b.data.answers.length !== qs.length) return fail(400, "Answer all the questions or leave them blank.");

  const results = qs.map((q, i) => ({ correct: b.data.answers[i] === q.answer_index, correct_index: q.answer_index, explanation: q.explanation }));
  const right = results.filter((r) => r.correct).length;
  const score = Math.round((right * 100) / qs.length);

  // Claim the session first with a conditional update, so a double tap or a replayed request can only count once.
  const { data: claimed } = await db.from("test_sessions").update({ submitted_at: new Date().toISOString(), score }).eq("id", s.id).is("submitted_at", null).select("id");
  if (!claimed?.length) return fail(409, "You already handed in this test.");
  const { error } = await db.from("tests").insert({ student_id: user.id, kind: s.kind, score });
  if (error) {
    console.error("tests insert:", error.message);
    await db.from("test_sessions").update({ submitted_at: null, score: null }).eq("id", s.id); // give the student their attempt back
    return fail(500, "Your score could not be saved. Please hand in again.");
  }

  let badges: { id: string; emoji: string; name: string; description: string }[] = [];
  try {
    const data = await loadStudent(user); // already includes the new test row
    const before = data.badgeInput.tests.slice();
    const at = before.findIndex((t) => t.score === score);
    if (at >= 0) before.splice(at, 1); // the same list without the test that was just handed in
    badges = newBadges(badgesOf({ ...data, badgeInput: { ...data.badgeInput, tests: before } }), badgesOf(data));
  } catch { /* badges are a bonus; never fail a submitted test over them */ }
  await audit(user.id, "test_submit", "test", s.id as string, null, { kind: s.kind, score });
  return json({ score, right, total: qs.length, results, new_badges: badges });
}
