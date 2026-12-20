// Topic extensions (admin + teacher). Students never call these.
//   GET    /api/extensions?topic_id=            list + current extensions_hash
//   POST   /api/extensions                      {topic_id, kind: note|example|reference_text, content, language}
//   POST   /api/extensions/upload               multipart: topic_id, language, file (.pdf or .txt) -> kind "file"
//   PATCH  /api/extensions/:id                  {content?, language?}
//   DELETE /api/extensions/:id                  soft delete
//   GET    /api/extensions/preview?topic_id=&language=   what students of that language get for this topic
import { z } from "zod";
import { extractText, getDocumentProxy } from "unpdf";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { EXT_COLS, LIMITS, cleanText, clearLessonCache, hashOf, liveExtensions, maxLen, topicContext, type Ext, type ExtKind } from "./_lib/extensions";

export const config = { path: ["/api/extensions", "/api/extensions/*"] };

const MAX_UPLOAD = 4 * 1024 * 1024; // Netlify buffers function bodies up to ~6 MB; stay well under.
const uuid = z.string().uuid();
const lang = z.enum(["en", "te", "hi", "all"]);
const firstError = (e: z.ZodError) => e.issues[0]?.message ?? "Invalid input.";

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin", "teacher"] });
  if (g instanceof Response) return g;
  const actor = g;
  const parts = new URL(req.url).pathname.replace(/^\/api\/extensions\/?/, "").split("/").filter(Boolean);
  const m = req.method;

  if (m !== "GET" && (await overLimit(`ext:${actor.id}`, 60, 60))) return fail(429, "Slow down a little.");

  if (parts.length === 0) {
    if (m === "GET") return list(req);
    if (m === "POST") return create(req, actor);
  } else if (parts.length === 1 && parts[0] === "upload" && m === "POST") {
    return upload(req, actor);
  } else if (parts.length === 1 && parts[0] === "preview" && m === "GET") {
    return preview(req);
  } else if (parts.length === 1 && uuid.safeParse(parts[0]).success) {
    if (m === "PATCH") return update(req, actor, parts[0]);
    if (m === "DELETE") return remove(actor, parts[0]);
  }
  return fail(404, "Not found.");
};

const topicIdFrom = (req: Request) => {
  const id = new URL(req.url).searchParams.get("topic_id");
  return id && uuid.safeParse(id).success ? id : null;
};

async function creatorNames(exts: Ext[]) {
  const ids = [...new Set(exts.map((e) => e.created_by).filter(Boolean))] as string[];
  if (!ids.length) return new Map<string, string>();
  const { data } = await db.from("users").select("id,name").in("id", ids);
  return new Map((data ?? []).map((u) => [u.id as string, u.name as string]));
}

async function list(req: Request) {
  const topicId = topicIdFrom(req);
  if (!topicId) return fail(400, "Choose a topic.");
  const ctx = await topicContext(topicId);
  if (!ctx) return fail(404, "Topic not found.");
  const exts = await liveExtensions(topicId);
  const names = await creatorNames(exts);
  return json({
    topic: { id: topicId, title: ctx.title, subject: ctx.subject, class: ctx.className },
    extensions: exts.map((e) => ({ ...e, created_by_name: e.created_by ? names.get(e.created_by) ?? null : null })),
    totalChars: exts.reduce((n, e) => n + e.content.length, 0),
    limits: LIMITS,
  });
}

/** Shared checks before adding or growing an extension. Returns an error Response or null. */
async function capCheck(topicId: string, addChars: number, replacing?: Ext): Promise<Response | null> {
  const exts = await liveExtensions(topicId);
  if (!replacing && exts.length >= LIMITS.perTopic) return fail(400, `A topic can have at most ${LIMITS.perTopic} extensions.`);
  const total = exts.reduce((n, e) => n + e.content.length, 0) - (replacing?.content.length ?? 0) + addChars;
  if (total > LIMITS.total) return fail(400, `Too much text on this topic (limit ${LIMITS.total.toLocaleString()} characters in total). Remove something first.`);
  return null;
}

async function insertExt(actor: SessionUser, row: { topic_id: string; kind: ExtKind; content: string; language: string; source_name?: string }, action: string) {
  const { data, error } = await db.from("topic_extensions").insert({ ...row, created_by: actor.id }).select(EXT_COLS).single();
  if (error || !data) { console.error("ext insert:", error?.message); return fail(500, "Could not save the extension."); }
  await clearLessonCache(row.topic_id);
  await audit(actor.id, action, "topic_extension", data.id, null, data);
  return json({ extension: data }, 201);
}

const CreateBody = z.object({
  topic_id: uuid,
  kind: z.enum(["note", "example", "reference_text"]), // "file" only via /upload
  content: z.string(),
  language: lang,
});

async function create(req: Request, actor: SessionUser) {
  const p = CreateBody.safeParse(await readJson(req, 80_000));
  if (!p.success) return fail(400, firstError(p.error));
  const b = p.data;
  const content = cleanText(b.content);
  if (!content) return fail(400, "Write something first.");
  if (content.length > maxLen(b.kind)) return fail(400, `Too long. Limit for this type is ${maxLen(b.kind).toLocaleString()} characters.`);
  if (!(await topicContext(b.topic_id))) return fail(404, "Topic not found.");
  const over = await capCheck(b.topic_id, content.length);
  if (over) return over;
  return insertExt(actor, { topic_id: b.topic_id, kind: b.kind, content, language: b.language }, "extension_create");
}

async function upload(req: Request, actor: SessionUser) {
  if (await overLimit(`extup:${actor.id}`, 10, 900)) return fail(429, "Too many uploads. Try again in a few minutes.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD + 50_000) return fail(413, "File too large (max 4 MB).");

  let form: FormData;
  try { form = await req.formData(); } catch { return fail(400, "Upload a PDF or TXT file."); }
  const topicId = z.string().uuid().safeParse(form.get("topic_id"));
  const language = lang.safeParse(form.get("language"));
  const file = form.get("file");
  if (!topicId.success || !language.success || !(file instanceof File)) return fail(400, "Choose a topic, a language and a file.");
  if (file.size === 0) return fail(400, "That file is empty.");
  if (file.size > MAX_UPLOAD) return fail(413, "File too large (max 4 MB).");
  if (!(await topicContext(topicId.data))) return fail(404, "Topic not found.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = cleanText(file.name.replace(/[\\/]/g, "_")).slice(0, 120) || "upload";
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // "%PDF" (we trust bytes, not the extension or MIME type)
  let text: string;

  if (isPdf) {
    try {
      const pdf = await getDocumentProxy(bytes);
      if (pdf.numPages > 200) return fail(400, "That PDF has too many pages (max 200).");
      text = (await extractText(pdf, { mergePages: true })).text;
    } catch {
      return fail(400, "Could not read that PDF. It may be damaged or password-protected.");
    }
  } else if (/\.txt$/i.test(name)) {
    if (bytes.includes(0)) return fail(400, "That does not look like a text file.");
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return fail(400, "The text file must be saved as UTF-8 (needed for Telugu and Hindi)."); }
  } else {
    return fail(400, "Only PDF and TXT files are accepted.");
  }

  text = cleanText(text);
  if (!text) return fail(400, "No text found. Scanned or image-only PDFs are not supported; paste the text instead.");
  const truncated = text.length > LIMITS.long;
  if (truncated) text = text.slice(0, LIMITS.long);
  const over = await capCheck(topicId.data, text.length);
  if (over) return over;

  const res = await insertExt(actor, { topic_id: topicId.data, kind: "file", content: text, language: language.data, source_name: name }, "extension_upload");
  if (res.status !== 201) return res;
  return json({ ...(await res.json()), truncated }, 201);
}

const UpdateBody = z.object({ content: z.string().optional(), language: lang.optional() })
  .refine((o) => o.content !== undefined || o.language !== undefined, "Nothing to change.");

async function loadExt(id: string): Promise<Ext | null> {
  const { data } = await db.from("topic_extensions").select(EXT_COLS).eq("id", id).is("deleted_at", null).maybeSingle();
  return (data as Ext) ?? null;
}

async function update(req: Request, actor: SessionUser, id: string) {
  const p = UpdateBody.safeParse(await readJson(req, 80_000));
  if (!p.success) return fail(400, firstError(p.error));
  const before = await loadExt(id);
  if (!before || !(await topicContext(before.topic_id))) return fail(404, "Extension not found.");

  const patch: Record<string, unknown> = {};
  if (p.data.language) patch.language = p.data.language;
  if (p.data.content !== undefined) {
    const content = cleanText(p.data.content);
    if (!content) return fail(400, "Write something first.");
    if (content.length > maxLen(before.kind)) return fail(400, `Too long. Limit for this type is ${maxLen(before.kind).toLocaleString()} characters.`);
    const over = await capCheck(before.topic_id, content.length, before);
    if (over) return over;
    patch.content = content;
  }
  const { data, error } = await db.from("topic_extensions").update(patch).eq("id", id).is("deleted_at", null).select(EXT_COLS).single();
  if (error || !data) return fail(500, "Could not save changes.");
  await clearLessonCache(before.topic_id);
  await audit(actor.id, "extension_update", "topic_extension", id, before, data);
  return json({ extension: data });
}

async function remove(actor: SessionUser, id: string) {
  const before = await loadExt(id);
  if (!before) return fail(404, "Extension not found.");
  const { error } = await db.from("topic_extensions").update({ deleted_at: new Date().toISOString() }).eq("id", id).is("deleted_at", null);
  if (error) return fail(500, "Could not delete the extension.");
  await clearLessonCache(before.topic_id);
  await audit(actor.id, "extension_delete", "topic_extension", id, before, null);
  return json({ ok: true });
}

// "Preview as student": exactly what the lesson builder will be given for this topic and language.
// (The AI-written lesson itself arrives in Phase 5; this shows its inputs.)
async function preview(req: Request) {
  const topicId = topicIdFrom(req);
  const l = lang.exclude(["all"]).safeParse(new URL(req.url).searchParams.get("language") ?? "en");
  if (!topicId || !l.success) return fail(400, "Choose a topic and a language.");
  const ctx = await topicContext(topicId);
  if (!ctx) return fail(404, "Topic not found.");
  const all = await liveExtensions(topicId);
  const { count } = await db.from("lesson_cache").select("id", { count: "exact", head: true }).eq("topic_id", topicId).eq("extensions_hash", hashOf(ctx, all));
  return json({
    topic: { title: ctx.title, subject: ctx.subject, class: ctx.className },
    language: l.data,
    extensions: all.filter((e) => e.language === "all" || e.language === l.data).map(({ id, kind, content, language, source_name }) => ({ id, kind, content, language, source_name })),
    extensions_hash: hashOf(ctx, all),
    cached_lesson: (count ?? 0) > 0,
  });
}
