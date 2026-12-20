// AI lessons.
//   GET  /api/lesson?topic_id=&language=en|te|hi   current state: none | generating | failed | ready (never starts anything)
//   POST /api/lesson            {topic_id, language}   same as GET, but starts writing the lesson if there is none
//   POST /api/lesson/regenerate {topic_id}             staff: throw away the lesson and write a new one
//   POST /api/lesson/approve    {topic_id}             staff: approve the Telugu and Hindi versions for students
// The lesson is written by lesson-background.ts (a background function, because three languages take minutes).
import type { Context } from "@netlify/functions";
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { clearLessonCache, hashOf, liveExtensions, topicContext } from "./_lib/extensions";
import { authorizeTopic, servedLang, shapeLesson, signJob } from "./_lib/lessonAccess";
import type { Lang, StoredLesson } from "./_lib/lessonSchema";

export const config = { path: ["/api/lesson", "/api/lesson/*"] };

const STALE_MS = 10 * 60 * 1000;
const lang = z.enum(["en", "te", "hi"]);
const uuid = z.string().uuid();

export default async (req: Request, ctx: Context) => {
  const g = await guard(req); // any logged-in user; per-topic access is checked below
  if (g instanceof Response) return g;
  const user = g;
  const sub = new URL(req.url).pathname.replace(/^\/api\/lesson\/?/, "");
  const m = req.method;

  if (sub === "" && m === "GET") {
    const sp = new URL(req.url).searchParams;
    return state(user, sp.get("topic_id"), sp.get("language") ?? "en", false, ctx, req);
  }
  if (sub === "" && m === "POST") {
    const b = z.object({ topic_id: uuid, language: lang.default("en") }).safeParse(await readJson(req));
    if (!b.success) return fail(400, "Choose a topic.");
    return state(user, b.data.topic_id, b.data.language, true, ctx, req);
  }
  if ((sub === "regenerate" || sub === "approve") && m === "POST") {
    if (user.role === "student") return fail(403, "You are not allowed to do this.");
    const b = z.object({ topic_id: uuid }).safeParse(await readJson(req));
    if (!b.success) return fail(400, "Choose a topic.");
    return sub === "approve" ? approve(user, b.data.topic_id) : regenerate(user, b.data.topic_id, ctx, req);
  }
  return fail(404, "Not found.");
};

async function snapshot(topicId: string) {
  const tctx = await topicContext(topicId);
  if (!tctx) return null;
  const exts = await liveExtensions(topicId);
  return { tctx, exts, hash: hashOf(tctx, exts) };
}

async function state(user: SessionUser, topicId: string | null, language: string, start: boolean, ctx: Context, req: Request) {
  const t = uuid.safeParse(topicId), l = lang.safeParse(language);
  if (!t.success || !l.success) return fail(400, "Choose a topic and a language.");
  const denied = await authorizeTopic(user, t.data);
  if (denied) return denied;
  const snap = await snapshot(t.data);
  if (!snap) return fail(404, "Topic not found.");

  const { data: row } = await db.from("lesson_cache").select("language_json,approved").eq("topic_id", t.data).eq("extensions_hash", snap.hash).maybeSingle();
  if (row) return ready(user, row.language_json as StoredLesson, row.approved as boolean, l.data, snap.hash);

  // No lesson yet: is one being written, or did the last attempt fail?
  const { data: jobs } = await db.from("lesson_jobs").select("id,status,error,created_at").eq("topic_id", t.data).eq("extensions_hash", snap.hash).order("created_at", { ascending: false }).limit(1);
  const job = jobs?.[0];
  const fresh = job && Date.now() - new Date(job.created_at as string).getTime() < STALE_MS;
  if (job && fresh && (job.status === "pending" || job.status === "running")) return json({ status: "generating", job_id: job.id });
  if (!start) {
    if (job && fresh && job.status === "failed") return failed(user, job.error as string | null);
    return json({ status: "none" });
  }
  return startJob(user, t.data, snap.hash, ctx, req);
}

function failed(user: SessionUser, error: string | null) {
  return json({ status: "failed", error: user.role === "student" ? "The lesson could not be written. Please try again later." : error ?? "Unknown error." });
}

function ready(user: SessionUser, stored: StoredLesson, approved: boolean, language: Lang, hash: string) {
  const served = servedLang(user.role, language, approved);
  const gated = served !== language;
  return json({
    // `version` identifies this exact lesson; a quiz answer is only graded against the version the student saw.
    status: "ready", language: served, requested: language, approved, version: hash.slice(0, 16),
    notice: gated ? `The ${language === "te" ? "Telugu" : "Hindi"} lesson is waiting for a teacher to check it. Here is the English lesson.` : undefined,
    lesson: shapeLesson(stored, served, user.role),
  });
}

async function startJob(user: SessionUser, topicId: string, hash: string, ctx: Context, req: Request) {
  // Spending limits apply only when a NEW AI run would start, so reading cached lessons is free and unlimited.
  const perUser = user.role === "student" ? 8 : 30;
  if (await overLimit(`ai:lesson:${user.id}`, perUser, 3600)) return fail(429, "You have asked for a lot of new lessons. Please try again in a while.");
  if (await overLimit("ai:lesson:global", 300, 3600)) return fail(429, "Lessons are busy right now. Please try again in a few minutes.");

  // Close out jobs that died without finishing so they cannot block a retry forever.
  await db.from("lesson_jobs").update({ status: "failed", error: "Timed out.", updated_at: new Date().toISOString() })
    .eq("topic_id", topicId).in("status", ["pending", "running"]).lt("created_at", new Date(Date.now() - STALE_MS).toISOString());

  const { data: job, error } = await db.from("lesson_jobs").insert({ topic_id: topicId, extensions_hash: hash, requested_by: user.id }).select("id").single();
  if (error?.code === "23505") {
    const { data: existing } = await db.from("lesson_jobs").select("id").eq("topic_id", topicId).eq("extensions_hash", hash).in("status", ["pending", "running"]).maybeSingle();
    return json({ status: "generating", job_id: existing?.id ?? null });
  }
  if (error || !job) { console.error("job insert:", error?.message); return fail(500, "Could not start the lesson."); }

  const base = process.env.URL || ctx.site?.url || new URL(req.url).origin; // process.env.URL is set by Netlify; never trust a client Host header first
  try {
    const res = await fetch(`${base}/.netlify/functions/lesson-background`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-job-token": signJob(job.id as string) },
      body: JSON.stringify({ job_id: job.id }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`background function answered ${res.status}`);
  } catch (e) {
    console.error("trigger failed:", (e as Error).message);
    await db.from("lesson_jobs").update({ status: "failed", error: "Could not start the background writer.", updated_at: new Date().toISOString() }).eq("id", job.id);
    return fail(502, "Could not start the lesson. Please try again.");
  }
  await audit(user.id, "lesson_generate", "topic", topicId, null, { job_id: job.id });
  return json({ status: "generating", job_id: job.id }, 202);
}

async function approve(user: SessionUser, topicId: string) {
  const denied = await authorizeTopic(user, topicId);
  if (denied) return denied;
  const snap = await snapshot(topicId);
  if (!snap) return fail(404, "Topic not found.");
  const { data, error } = await db.from("lesson_cache").update({ approved: true }).eq("topic_id", topicId).eq("extensions_hash", snap.hash).select("id");
  if (error) return fail(500, "Could not approve.");
  if (!data?.length) return fail(404, "There is no current lesson to approve. Write it first.");
  await audit(user.id, "lesson_approve", "topic", topicId, { approved: false }, { approved: true });
  return json({ ok: true });
}

async function regenerate(user: SessionUser, topicId: string, ctx: Context, req: Request) {
  const denied = await authorizeTopic(user, topicId);
  if (denied) return denied;
  const snap = await snapshot(topicId);
  if (!snap) return fail(404, "Topic not found.");
  await clearLessonCache(topicId);
  await audit(user.id, "lesson_regenerate", "topic", topicId);
  return startJob(user, topicId, snap.hash, ctx, req);
}
