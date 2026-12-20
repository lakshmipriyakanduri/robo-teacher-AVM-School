// Syllabus API (admin + teacher). Students never call these; they get a read-only view in a later phase.
//   GET    /api/syllabus?class_id=        subjects + topics of a class, hidden ones included
//   POST   /api/syllabus/copy             {from_class_id, to_class_id}
//   POST   /api/subjects                  {class_id, name, icon}
//   PATCH  /api/subjects/:id              {name?, icon?, is_active?}
//   DELETE /api/subjects/:id              soft delete (subject + its topics)
//   POST   /api/subjects/reorder          {class_id, ids[]}
//   POST   /api/topics                    {subject_id, title}
//   PATCH  /api/topics/:id                {title?, is_active?}
//   DELETE /api/topics/:id                soft delete
//   POST   /api/topics/reorder            {subject_id, ids[]}
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { badNameStart, cleanName } from "./_lib/people";

export const config = {
  path: ["/api/syllabus", "/api/syllabus/*", "/api/subjects", "/api/subjects/*", "/api/topics", "/api/topics/*"],
};

const MAX_SUBJECTS = 40;
const MAX_TOPICS = 200;
const SUBJECT_COLS = "id,class_id,name,icon,position,is_active";
const TOPIC_COLS = "id,subject_id,title,position,is_active";

const uuid = z.string().uuid();
const text = (max: number, label: string) =>
  z.string().transform(cleanName).refine((s) => s.length >= 1 && s.length <= max, `${label} must be 1 to ${max} characters.`)
    .refine((s) => !badNameStart(s), `${label} cannot start with = + - or @.`);

// Exactly one emoji (one visible symbol), nothing else.
const emoji = z.string().trim().refine((s) => {
  const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)];
  return parts.length === 1 && /\p{Extended_Pictographic}/u.test(s) && s.length <= 16;
}, "Pick a single emoji for the icon.");

const ids = z.array(uuid).min(1).max(MAX_TOPICS).refine((a) => new Set(a).size === a.length, "Duplicate ids.");
const firstError = (e: z.ZodError) => e.issues[0]?.message ?? "Invalid input.";

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin", "teacher"] });
  if (g instanceof Response) return g;
  const actor = g;

  const parts = new URL(req.url).pathname.replace(/^\/api\//, "").split("/").filter(Boolean);
  const [area, a, b] = parts;
  const m = req.method;

  if (m !== "GET" && (await overLimit(`syl:${actor.id}`, 120, 60))) return fail(429, "Slow down a little.");

  if (area === "syllabus") {
    if (parts.length === 1 && m === "GET") return getSyllabus(req);
    if (a === "copy" && parts.length === 2 && m === "POST") return copySyllabus(req, actor);
  } else if (area === "subjects") {
    if (parts.length === 1 && m === "POST") return createSubject(req, actor);
    if (a === "reorder" && parts.length === 2 && m === "POST") return reorderSubjects(req, actor);
    if (uuid.safeParse(a).success && parts.length === 2 && !b) {
      if (m === "PATCH") return updateSubject(req, actor, a);
      if (m === "DELETE") return deleteSubject(actor, a);
    }
  } else if (area === "topics") {
    if (parts.length === 1 && m === "POST") return createTopic(req, actor);
    if (a === "reorder" && parts.length === 2 && m === "POST") return reorderTopics(req, actor);
    if (uuid.safeParse(a).success && parts.length === 2) {
      if (m === "PATCH") return updateTopic(req, actor, a);
      if (m === "DELETE") return deleteTopic(actor, a);
    }
  }
  return fail(404, "Not found.");
};

async function classExists(id: string) {
  const { data } = await db.from("classes").select("id").eq("id", id).is("deleted_at", null).maybeSingle();
  return !!data;
}
async function liveSubject(id: string) {
  const { data } = await db.from("subjects").select(SUBJECT_COLS).eq("id", id).is("deleted_at", null).maybeSingle();
  return data as null | { id: string; class_id: string; name: string; icon: string; position: number; is_active: boolean };
}
async function liveTopic(id: string) {
  // A topic under a deleted subject counts as deleted.
  const { data } = await db.from("topics").select(`${TOPIC_COLS},subjects!inner(deleted_at)`).eq("id", id).is("deleted_at", null).is("subjects.deleted_at", null).maybeSingle();
  if (!data) return null;
  const { subjects: _s, ...topic } = data as Record<string, unknown>;
  return topic as { id: string; subject_id: string; title: string; position: number; is_active: boolean };
}
async function nextPosition(table: "subjects" | "topics", col: "class_id" | "subject_id", id: string) {
  const { data } = await db.from(table).select("position").eq(col, id).is("deleted_at", null).order("position", { ascending: false }).limit(1);
  return data && data.length ? (data[0].position as number) + 1 : 0;
}
const count = async (table: "subjects" | "topics", col: string, id: string) => {
  const { count: c } = await db.from(table).select("id", { count: "exact", head: true }).eq(col, id).is("deleted_at", null);
  return c ?? 0;
};

async function getSyllabus(req: Request) {
  const classId = new URL(req.url).searchParams.get("class_id");
  if (!classId || !uuid.safeParse(classId).success) return fail(400, "Choose a class.");
  const { data: subs, error } = await db.from("subjects").select(SUBJECT_COLS).eq("class_id", classId).is("deleted_at", null).order("position");
  if (error) return fail(500, "Server error.");
  const subjectIds = (subs ?? []).map((s) => s.id as string);
  const { data: tops, error: e2 } = subjectIds.length
    ? await db.from("topics").select(TOPIC_COLS).in("subject_id", subjectIds).is("deleted_at", null).order("position")
    : { data: [], error: null };
  if (e2) return fail(500, "Server error.");
  const subjects = (subs ?? []).map((s) => ({ ...s, topics: (tops ?? []).filter((t) => t.subject_id === s.id) }));
  return json({ subjects });
}

// ---------- subjects ----------
const SubjectCreate = z.object({ class_id: uuid, name: text(60, "Subject name"), icon: emoji.optional() });

async function createSubject(req: Request, actor: SessionUser) {
  const p = SubjectCreate.safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  const b = p.data;
  if (!(await classExists(b.class_id))) return fail(404, "Class not found.");
  if ((await count("subjects", "class_id", b.class_id)) >= MAX_SUBJECTS) return fail(400, `A class can have at most ${MAX_SUBJECTS} subjects.`);
  const { data, error } = await db.from("subjects")
    .insert({ class_id: b.class_id, name: b.name, icon: b.icon ?? "📘", position: await nextPosition("subjects", "class_id", b.class_id) })
    .select(SUBJECT_COLS).single();
  if (error || !data) { console.error("subject create:", error?.message); return fail(500, "Could not add the subject."); }
  await audit(actor.id, "subject_create", "subject", data.id, null, data);
  return json({ subject: { ...data, topics: [] } }, 201);
}

const SubjectUpdate = z.object({ name: text(60, "Subject name").optional(), icon: emoji.optional(), is_active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0, "Nothing to change.");

async function updateSubject(req: Request, actor: SessionUser, id: string) {
  const p = SubjectUpdate.safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  const before = await liveSubject(id);
  if (!before) return fail(404, "Subject not found.");
  const { data, error } = await db.from("subjects").update(p.data).eq("id", id).is("deleted_at", null).select(SUBJECT_COLS).single();
  if (error || !data) return fail(500, "Could not save changes.");
  const action = p.data.is_active === undefined || p.data.is_active === before.is_active ? "subject_update" : p.data.is_active ? "subject_show" : "subject_hide";
  await audit(actor.id, action, "subject", id, before, data);
  return json({ subject: data });
}

async function deleteSubject(actor: SessionUser, id: string) {
  const before = await liveSubject(id);
  if (!before) return fail(404, "Subject not found.");
  const { data: tops } = await db.from("topics").select(TOPIC_COLS).eq("subject_id", id).is("deleted_at", null);
  const { data: ts, error } = await db.rpc("delete_subject", { p_id: id });
  if (error || !ts) return fail(500, "Could not delete the subject.");
  await audit(actor.id, "subject_delete", "subject", id, { subject: before, topics: tops ?? [], deleted_at: ts }, null);
  return json({ ok: true });
}

async function reorderSubjects(req: Request, actor: SessionUser) {
  const p = z.object({ class_id: uuid, ids }).safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  const { error } = await db.rpc("reorder_subjects", { p_class: p.data.class_id, p_ids: p.data.ids });
  if (error) return fail(500, "Could not reorder.");
  await audit(actor.id, "subject_reorder", "class", p.data.class_id, null, { ids: p.data.ids });
  return json({ ok: true });
}

// ---------- topics ----------
async function createTopic(req: Request, actor: SessionUser) {
  const p = z.object({ subject_id: uuid, title: text(120, "Topic title") }).safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  const b = p.data;
  if (!(await liveSubject(b.subject_id))) return fail(404, "Subject not found.");
  if ((await count("topics", "subject_id", b.subject_id)) >= MAX_TOPICS) return fail(400, `A subject can have at most ${MAX_TOPICS} topics.`);
  const { data, error } = await db.from("topics")
    .insert({ subject_id: b.subject_id, title: b.title, position: await nextPosition("topics", "subject_id", b.subject_id) })
    .select(TOPIC_COLS).single();
  if (error || !data) { console.error("topic create:", error?.message); return fail(500, "Could not add the topic."); }
  await audit(actor.id, "topic_create", "topic", data.id, null, data);
  return json({ topic: data }, 201);
}

const TopicUpdate = z.object({ title: text(120, "Topic title").optional(), is_active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0, "Nothing to change.");

async function updateTopic(req: Request, actor: SessionUser, id: string) {
  const p = TopicUpdate.safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  const before = await liveTopic(id);
  if (!before) return fail(404, "Topic not found.");
  const { data, error } = await db.from("topics").update(p.data).eq("id", id).is("deleted_at", null).select(TOPIC_COLS).single();
  if (error || !data) return fail(500, "Could not save changes.");
  const action = p.data.is_active === undefined || p.data.is_active === before.is_active ? "topic_update" : p.data.is_active ? "topic_show" : "topic_hide";
  await audit(actor.id, action, "topic", id, before, data);
  return json({ topic: data });
}

async function deleteTopic(actor: SessionUser, id: string) {
  const before = await liveTopic(id);
  if (!before) return fail(404, "Topic not found.");
  const { error } = await db.from("topics").update({ deleted_at: new Date().toISOString() }).eq("id", id).is("deleted_at", null);
  if (error) return fail(500, "Could not delete the topic.");
  await audit(actor.id, "topic_delete", "topic", id, before, null);
  return json({ ok: true });
}

async function reorderTopics(req: Request, actor: SessionUser) {
  const p = z.object({ subject_id: uuid, ids }).safeParse(await readJson(req));
  if (!p.success) return fail(400, firstError(p.error));
  if (!(await liveSubject(p.data.subject_id))) return fail(404, "Subject not found.");
  const { error } = await db.rpc("reorder_topics", { p_subject: p.data.subject_id, p_ids: p.data.ids });
  if (error) return fail(500, "Could not reorder.");
  await audit(actor.id, "topic_reorder", "subject", p.data.subject_id, null, { ids: p.data.ids });
  return json({ ok: true });
}

// ---------- copy ----------
async function copySyllabus(req: Request, actor: SessionUser) {
  const p = z.object({ from_class_id: uuid, to_class_id: uuid }).safeParse(await readJson(req));
  if (!p.success) return fail(400, "Choose two classes.");
  const { from_class_id: from, to_class_id: to } = p.data;
  if (from === to) return fail(400, "Choose a different class to copy into.");
  if (!(await classExists(from)) || !(await classExists(to))) return fail(404, "Class not found.");
  const { data, error } = await db.rpc("copy_syllabus", { p_from: from, p_to: to });
  if (error) { console.error("copy_syllabus:", error.message); return fail(500, "Could not copy the syllabus."); }
  await audit(actor.id, "syllabus_copy", "class", to, { from_class_id: from }, data);
  return json(data);
}
