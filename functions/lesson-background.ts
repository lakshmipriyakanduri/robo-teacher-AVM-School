// Background function: Netlify answers the caller with 202 at once and lets this run for up to 15 minutes.
// Not reachable by browsers in practice: it needs a per-job token that only lesson.ts can create.
import { z } from "zod";
import { db } from "./_lib/db";
import { hashOf, liveExtensions, topicContext } from "./_lib/extensions";
import { generateLesson } from "./_lib/lessonGen";
import { verifyJob } from "./_lib/lessonAccess";

const setJob = (id: string, status: "running" | "done" | "failed", error?: string) =>
  db.from("lesson_jobs").update({ status, error: error ?? null, updated_at: new Date().toISOString() }).eq("id", id);

export default async (req: Request) => {
  let jobId: string | null = null;
  try {
    const body = z.object({ job_id: z.string().uuid() }).safeParse(await req.json().catch(() => null));
    if (!body.success || !verifyJob(body.data.job_id, req.headers.get("x-job-token"))) { console.warn("lesson-background: rejected call"); return; }
    jobId = body.data.job_id;

    const { data: job } = await db.from("lesson_jobs").select("id,topic_id,extensions_hash,status").eq("id", jobId).maybeSingle();
    if (!job || job.status !== "pending") return; // already handled
    await setJob(jobId, "running");

    const ctx = await topicContext(job.topic_id as string);
    if (!ctx) return void (await setJob(jobId, "failed", "The topic was removed."));
    const exts = await liveExtensions(job.topic_id as string);
    if (hashOf(ctx, exts) !== job.extensions_hash) return void (await setJob(jobId, "failed", "The topic changed while the lesson was being started. Try again."));

    const stored = await generateLesson(ctx, exts);

    // Re-check: if staff edited the topic while the AI was writing, this lesson is already out of date; do not store it.
    const nowCtx = await topicContext(job.topic_id as string);
    if (!nowCtx || hashOf(nowCtx, await liveExtensions(job.topic_id as string)) !== job.extensions_hash)
      return void (await setJob(jobId, "failed", "The topic changed while the lesson was being written. Try again."));

    const { error } = await db.from("lesson_cache").upsert(
      { topic_id: job.topic_id, extensions_hash: job.extensions_hash, language_json: stored, approved: false },
      { onConflict: "topic_id,extensions_hash" },
    );
    if (error) throw new Error(`cache write failed: ${error.message}`);
    await setJob(jobId, "done");
  } catch (e) {
    console.error("lesson-background failed:", (e as Error).message);
    if (jobId) await setJob(jobId, "failed", "The AI could not write this lesson. Try again.");
  }
};
