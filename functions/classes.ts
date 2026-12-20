// Classes.
//   GET    /api/classes           staff: list with student + subject counts
//   POST   /api/classes           admin: {name}
//   PATCH  /api/classes/:id       admin: {name}
//   DELETE /api/classes/:id       admin: soft delete, only when the class has no students and no subjects
import { z } from "zod";
import { db } from "./_lib/db";
import { guard, type SessionUser } from "./_lib/auth";
import { fail, json, readJson } from "./_lib/http";
import { overLimit } from "./_lib/ratelimit";
import { audit } from "./_lib/audit";
import { badNameStart, cleanName } from "./_lib/people";

export const config = { path: ["/api/classes", "/api/classes/*"] };

const MAX_CLASSES = 40;
const COLS = "id,name,position";
const uuid = z.string().uuid();
const Name = z.object({
  name: z.string().transform(cleanName).refine((s) => s.length >= 1 && s.length <= 30, "Class name must be 1 to 30 characters.")
    .refine((s) => !badNameStart(s), "Class name cannot start with = + - or @."),
});

export default async (req: Request) => {
  const g = await guard(req, { roles: ["admin", "teacher"] });
  if (g instanceof Response) return g;
  const parts = new URL(req.url).pathname.replace(/^\/api\/classes\/?/, "").split("/").filter(Boolean);
  const m = req.method;
  if (parts.length === 0 && m === "GET") return list();

  // Everything below changes data: admin only.
  if (g.role !== "admin") return fail(403, "Only an admin can change classes.");
  if (m !== "GET" && (await overLimit(`cls:${g.id}`, 60, 60))) return fail(429, "Slow down a little.");
  if (parts.length === 0 && m === "POST") return create(req, g);
  if (parts.length === 1 && uuid.safeParse(parts[0]).success) {
    if (m === "PATCH") return rename(req, g, parts[0]);
    if (m === "DELETE") return remove(g, parts[0]);
  }
  return fail(404, "Not found.");
};

async function list() {
  const { data, error } = await db.from("classes").select(COLS).is("deleted_at", null).order("position");
  if (error) return fail(500, "Server error.");
  const [{ data: st }, { data: su }] = await Promise.all([
    db.from("users").select("class_id").eq("role", "student").is("deleted_at", null).not("class_id", "is", null).limit(20000),
    db.from("subjects").select("class_id").is("deleted_at", null).limit(5000),
  ]);
  const tally = (rows: { class_id: string | null }[] | null) => {
    const t = new Map<string, number>();
    for (const r of rows ?? []) if (r.class_id) t.set(r.class_id, (t.get(r.class_id) ?? 0) + 1);
    return t;
  };
  const students = tally(st), subjects = tally(su);
  return json({ classes: (data ?? []).map((c) => ({ ...c, students: students.get(c.id) ?? 0, subjects: subjects.get(c.id) ?? 0 })) });
}

/** Names are unique even across deleted classes (database rule), so say so clearly instead of a vague error. */
async function nameTaken(name: string, exceptId?: string): Promise<null | { deleted: boolean }> {
  const { data } = await db.from("classes").select("id,name,deleted_at").ilike("name", name.replace(/[%_\\]/g, "\\$&"));
  const hit = (data ?? []).find((c) => c.name.toLowerCase() === name.toLowerCase() && c.id !== exceptId);
  return hit ? { deleted: !!hit.deleted_at } : null;
}
const takenMsg = (t: { deleted: boolean }) =>
  t.deleted ? "A deleted class has this name. Restore it from the Activity screen instead." : "A class with this name already exists.";

async function create(req: Request, actor: SessionUser) {
  const p = Name.safeParse(await readJson(req));
  if (!p.success) return fail(400, p.error.issues[0]?.message ?? "Invalid input.");
  const { count } = await db.from("classes").select("id", { count: "exact", head: true }).is("deleted_at", null);
  if ((count ?? 0) >= MAX_CLASSES) return fail(400, `You can have at most ${MAX_CLASSES} classes.`);
  const taken = await nameTaken(p.data.name);
  if (taken) return fail(409, takenMsg(taken));
  const { data: last } = await db.from("classes").select("position").order("position", { ascending: false }).limit(1);
  const position = last && last.length ? (last[0].position as number) + 1 : 0;
  const { data, error } = await db.from("classes").insert({ name: p.data.name, position }).select(COLS).single();
  if (error?.code === "23505") return fail(409, "A class with this name already exists.");
  if (error || !data) { console.error("class create:", error?.message); return fail(500, "Could not add the class."); }
  await audit(actor.id, "class_create", "class", data.id, null, data);
  return json({ class: { ...data, students: 0, subjects: 0 } }, 201);
}

async function rename(req: Request, actor: SessionUser, id: string) {
  const p = Name.safeParse(await readJson(req));
  if (!p.success) return fail(400, p.error.issues[0]?.message ?? "Invalid input.");
  const { data: before } = await db.from("classes").select(COLS).eq("id", id).is("deleted_at", null).maybeSingle();
  if (!before) return fail(404, "Class not found.");
  const taken = await nameTaken(p.data.name, id);
  if (taken) return fail(409, takenMsg(taken));
  const { data, error } = await db.from("classes").update({ name: p.data.name }).eq("id", id).is("deleted_at", null).select(COLS).single();
  if (error?.code === "23505") return fail(409, "A class with this name already exists.");
  if (error || !data) return fail(500, "Could not rename the class.");
  await audit(actor.id, "class_update", "class", id, before, data);
  return json({ class: data });
}

async function remove(actor: SessionUser, id: string) {
  const { data: before } = await db.from("classes").select(COLS).eq("id", id).is("deleted_at", null).maybeSingle();
  if (!before) return fail(404, "Class not found.");
  const [{ count: kids }, { count: subs }] = await Promise.all([
    db.from("users").select("id", { count: "exact", head: true }).eq("class_id", id).is("deleted_at", null),
    db.from("subjects").select("id", { count: "exact", head: true }).eq("class_id", id).is("deleted_at", null),
  ]);
  if ((kids ?? 0) > 0) return fail(409, `This class still has ${kids} student(s). Move or delete them first.`);
  if ((subs ?? 0) > 0) return fail(409, `This class still has ${subs} subject(s). Delete them first.`);
  const { data, error } = await db.from("classes").update({ deleted_at: new Date().toISOString() }).eq("id", id).is("deleted_at", null).select("id");
  if (error) return fail(500, "Could not delete the class.");
  if (!data?.length) return fail(404, "Class not found.");
  await audit(actor.id, "class_delete", "class", id, before, null);
  return json({ ok: true });
}
