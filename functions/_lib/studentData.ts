import { db } from "./db";
import type { SessionUser } from "./auth";
import { computeBadges, type Badge, type BadgeInput } from "./badges";

export const PASS_MARK = 67; // 2 of 3 quiz questions

export type TopicState = "done" | "open" | "locked";
export interface HomeTopic { id: string; title: string; state: TopicState; score: number | null }
export interface HomeSubject { id: string; name: string; icon: string; done: number; total: number; topics: HomeTopic[] }

export interface StudentData {
  className: string;
  subjects: HomeSubject[];
  badgeInput: BadgeInput;
  completed: number;
  total: number;
  average: number | null;
}

/**
 * Everything the student home screen shows, in 4 queries. The lock rule is the same one authorizeTopic enforces on
 * the server: a topic is open only when EVERY visible topic before it (lower position) in the same subject is done.
 */
export async function loadStudent(user: SessionUser): Promise<StudentData> {
  const [cls, subs, prog, tests] = await Promise.all([
    db.from("classes").select("name").eq("id", user.class_id!).maybeSingle(),
    db.from("subjects").select("id,name,icon,position,topics(id,title,position)")
      .eq("class_id", user.class_id!).eq("is_active", true).is("deleted_at", null)
      .eq("topics.is_active", true).is("topics.deleted_at", null)
      .order("position").order("position", { referencedTable: "topics" }),
    db.from("progress").select("topic_id,completed_at,quiz_score").eq("student_id", user.id),
    db.from("tests").select("score").eq("student_id", user.id),
  ]);
  for (const r of [cls, subs, prog, tests]) if (r.error) throw new Error(r.error.message);

  const done = new Map((prog.data ?? []).map((p) => [p.topic_id as string, p]));
  let total = 0, completed = 0;
  const subjects: HomeSubject[] = (subs.data ?? []).map((s: any) => {
    const topics: { id: string; title: string; position: number }[] = s.topics ?? [];
    const out: HomeTopic[] = topics.map((t) => {
      const d = done.get(t.id);
      const earlierAllDone = topics.filter((e) => e.position < t.position).every((e) => done.has(e.id));
      return { id: t.id, title: t.title, state: d ? "done" : earlierAllDone ? "open" : "locked", score: d ? (d.quiz_score as number | null) : null };
    });
    const n = out.filter((t) => t.state === "done").length;
    total += out.length; completed += n;
    return { id: s.id, name: s.name, icon: s.icon, done: n, total: out.length, topics: out };
  });

  const scores = (prog.data ?? []).map((p) => p.quiz_score as number | null).filter((x): x is number => x !== null);
  return {
    className: (cls.data?.name as string) ?? "",
    subjects,
    badgeInput: {
      done: (prog.data ?? []).map((p) => ({ topic_id: p.topic_id as string, completed_at: p.completed_at as string, quiz_score: p.quiz_score as number | null })),
      subjects: (subs.data ?? []).map((s: any) => ({ id: s.id, topic_ids: (s.topics ?? []).map((t: any) => t.id) })),
      tests: (tests.data ?? []).map((t) => ({ score: t.score as number })),
    },
    completed, total,
    average: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
  };
}

export const badgesOf = (d: StudentData): Badge[] => computeBadges(d.badgeInput);

/** Badges that are earned in `after` but were not in `before`. */
export const newBadges = (before: Badge[], after: Badge[]): Badge[] =>
  after.filter((a) => a.earned && !before.find((b) => b.id === a.id)?.earned);
