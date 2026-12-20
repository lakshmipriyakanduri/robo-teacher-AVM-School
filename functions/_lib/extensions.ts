import { createHash } from "node:crypto";
import { db } from "./db";

export const EXT_COLS = "id,topic_id,kind,content,language,source_name,created_by,created_at";
export const LIMITS = {
  short: 2_000, // note, example
  long: 30_000, // reference_text, file (extracted text)
  total: 60_000, // all live extensions of one topic together (keeps AI prompts bounded)
  perTopic: 30,
};
export type ExtKind = "note" | "example" | "reference_text" | "file";
export type ExtLang = "en" | "te" | "hi" | "all";
export interface Ext {
  id: string; topic_id: string; kind: ExtKind; content: string; language: ExtLang;
  source_name: string | null; created_by: string | null; created_at: string;
}
export const maxLen = (kind: ExtKind) => (kind === "note" || kind === "example" ? LIMITS.short : LIMITS.long);

/** Normalise text: drop control characters (keep newlines and tabs), unify line endings, collapse blank-line runs. */
export function cleanText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "") // controls + bidi overrides
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface TopicContext { topicId: string; title: string; subject: string; className: string }

/** The topic's class > subject > topic, or null if the topic (or its subject) is deleted. */
export async function topicContext(topicId: string): Promise<TopicContext | null> {
  const { data } = await db
    .from("topics")
    .select("id,title,subjects!inner(name,deleted_at,classes!inner(name))")
    .eq("id", topicId).is("deleted_at", null).is("subjects.deleted_at", null)
    .maybeSingle();
  if (!data) return null;
  const subj = (data as any).subjects;
  return { topicId: data.id as string, title: data.title as string, subject: subj.name, className: subj.classes.name };
}

export async function liveExtensions(topicId: string): Promise<Ext[]> {
  const { data } = await db.from("topic_extensions").select(EXT_COLS).eq("topic_id", topicId).is("deleted_at", null).order("created_at").order("id");
  return (data ?? []) as Ext[];
}

/**
 * Cache key for a topic's AI lesson. Changes whenever an extension is added, edited or removed, or the
 * class/subject/topic names change. Phase 5 looks up lesson_cache by (topic_id, this hash).
 */
export function hashOf(ctx: TopicContext, exts: Ext[]): string {
  const rows = exts.slice().sort((a, b) => a.id.localeCompare(b.id)).map((e) => [e.id, e.kind, e.language, e.content]);
  return createHash("sha256").update(JSON.stringify([ctx.className, ctx.subject, ctx.title, rows])).digest("hex");
}

/** Called after ANY extension change: drops the topic's cached lessons so students never see a stale one. */
export async function clearLessonCache(topicId: string): Promise<void> {
  const { error } = await db.from("lesson_cache").delete().eq("topic_id", topicId);
  if (error) console.error("lesson_cache clear failed:", error.message);
}
