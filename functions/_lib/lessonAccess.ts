import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { fail } from "./http";
import type { SessionUser } from "./auth";
import type { Lang, StoredLesson } from "./lessonSchema";
import { hashOf, liveExtensions, topicContext } from "./extensions";

/** Staff may open any live topic. A student may open a topic only if ALL of these hold (checked on the server). */
export async function authorizeTopic(user: SessionUser, topicId: string): Promise<Response | null> {
  const { data: t } = await db
    .from("topics")
    .select("id,position,is_active,subject_id,subjects!inner(id,class_id,is_active,deleted_at)")
    .eq("id", topicId).is("deleted_at", null).is("subjects.deleted_at", null)
    .maybeSingle();
  const notFound = fail(404, "Topic not found.");
  if (!t) return notFound;
  if (user.role !== "student") return null;

  const subject = (t as any).subjects as { class_id: string; is_active: boolean };
  // Hidden topics and subjects, and other classes, look exactly like "does not exist".
  if (!t.is_active || !subject.is_active || subject.class_id !== user.class_id) return notFound;

  // A topic the student has already completed can always be opened again (even if staff added an earlier topic since).
  const { data: mine } = await db.from("progress").select("topic_id").eq("student_id", user.id).eq("topic_id", topicId).maybeSingle();
  if (mine) return null;

  // Topics unlock in order: every earlier visible topic of this subject must be completed.
  const { data: earlier } = await db.from("topics").select("id").eq("subject_id", t.subject_id).is("deleted_at", null).eq("is_active", true).lt("position", t.position);
  const ids = (earlier ?? []).map((e) => e.id as string);
  if (ids.length) {
    const { data: done } = await db.from("progress").select("topic_id").eq("student_id", user.id).in("topic_id", ids);
    if ((done ?? []).length < ids.length) return fail(403, "Finish the earlier topics first.", "locked");
  }
  return null;
}

// ---- background job token: proves the call to lesson-background came from our own lesson function ----
const jobToken = (jobId: string) => createHmac("sha256", process.env.JWT_SECRET ?? "").update(`lesson-job:${jobId}`).digest("hex");
export const signJob = jobToken;
export function verifyJob(jobId: string, token: string | null): boolean {
  if (!token || !process.env.JWT_SECRET) return false;
  const a = Buffer.from(token), b = Buffer.from(jobToken(jobId));
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface LessonView {
  title: string; explanation: string; story: string;
  scenes: { title: string; narration: string; emoji: string }[];
  quiz: { question: string; options: string[]; answer_index?: number; explanation?: string }[];
  pictures: { svg: string; caption: string }[];
}

/** One language of a stored lesson. Students never receive the answers; quiz grading happens on the server. */
export function shapeLesson(s: StoredLesson, lang: Lang, role: SessionUser["role"]): LessonView {
  const l = s[lang];
  return {
    title: l.title, explanation: l.explanation, story: l.story, scenes: l.scenes,
    quiz: l.quiz.map((q) => (role === "student" ? { question: q.question, options: q.options } : q)),
    pictures: s.pictures.map((p) => ({ svg: p.svg, caption: p.caption[lang] })),
  };
}

export const needApproval = () => process.env.LESSON_APPROVAL !== "off";

/** Which language a student actually gets: Telugu/Hindi fall back to English until a teacher approves them. */
export function servedLang(role: SessionUser["role"], requested: Lang, approved: boolean): Lang {
  return role === "student" && requested !== "en" && needApproval() && !approved ? "en" : requested;
}

/** The saved lesson that matches the topic's CURRENT content, or null. */
export async function currentLesson(topicId: string): Promise<{ hash: string; stored: StoredLesson; approved: boolean } | null> {
  const tctx = await topicContext(topicId);
  if (!tctx) return null;
  const hash = hashOf(tctx, await liveExtensions(topicId));
  const { data } = await db.from("lesson_cache").select("language_json,approved").eq("topic_id", topicId).eq("extensions_hash", hash).maybeSingle();
  return data ? { hash, stored: data.language_json as StoredLesson, approved: data.approved as boolean } : null;
}
