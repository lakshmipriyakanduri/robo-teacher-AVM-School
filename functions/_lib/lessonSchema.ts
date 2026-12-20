import { z } from "zod";
import { cleanText } from "./extensions";
import { sanitizeSvg } from "./svg";

export const LANGS = ["en", "te", "hi"] as const;
export type Lang = (typeof LANGS)[number];
export const LANG_NAME: Record<Lang, string> = { en: "English", te: "Telugu", hi: "Hindi" };

const str = (max: number) => z.string().transform(cleanText).refine((s) => s.length >= 1 && s.length <= max, `text length 1..${max}`);

export const LangLesson = z.object({
  title: str(120),
  explanation: str(2500),
  story: str(3000),
  scenes: z.array(z.object({ title: str(100), narration: str(600), emoji: str(16) })).length(5),
  quiz: z.array(z.object({
    question: str(300),
    options: z.array(str(150)).length(4),
    answer_index: z.number().int().min(0).max(3),
    explanation: str(400),
  })).length(3),
});
export type LangLesson = z.infer<typeof LangLesson>;

// ---- JSON Schemas handed to Claude as forced tool inputs (the zod schemas above are the real gatekeeper) ----
const S = { type: "string" };
export const LANG_LESSON_JSON = {
  type: "object",
  properties: {
    title: S, explanation: S, story: S,
    scenes: { type: "array", minItems: 5, maxItems: 5, items: { type: "object", properties: { title: S, narration: S, emoji: S }, required: ["title", "narration", "emoji"] } },
    quiz: {
      type: "array", minItems: 3, maxItems: 3,
      items: { type: "object", properties: { question: S, options: { type: "array", minItems: 4, maxItems: 4, items: S }, answer_index: { type: "integer", minimum: 0, maximum: 3 }, explanation: S }, required: ["question", "options", "answer_index", "explanation"] },
    },
  },
  required: ["title", "explanation", "story", "scenes", "quiz"],
};

export const EnglishOutput = z.object({
  lesson: LangLesson,
  pictures: z.array(z.object({ svg: z.string(), caption: str(200) })).max(3),
});
export const EN_TOOL = {
  name: "submit_lesson",
  description: "Submit the finished English lesson.",
  input_schema: {
    type: "object",
    properties: {
      lesson: LANG_LESSON_JSON,
      pictures: { type: "array", maxItems: 3, items: { type: "object", properties: { svg: S, caption: S }, required: ["svg", "caption"] } },
    },
    required: ["lesson", "pictures"],
  },
};

export const TranslationOutput = z.object({ lesson: LangLesson, picture_captions: z.array(str(200)).max(3) });
export const TR_TOOL = {
  name: "submit_translation",
  description: "Submit the lesson rewritten in the target language.",
  input_schema: {
    type: "object",
    properties: { lesson: LANG_LESSON_JSON, picture_captions: { type: "array", maxItems: 3, items: S } },
    required: ["lesson", "picture_captions"],
  },
};

/** What is stored in lesson_cache.language_json. Pictures are shared by all languages; only captions differ. */
export interface StoredLesson {
  pictures: { svg: string; caption: Record<Lang, string> }[];
  en: LangLesson; te: LangLesson; hi: LangLesson;
  meta: { model: string; generated_at: string; input_tokens: number; output_tokens: number };
}

/** Sanitise every SVG (dropping any that fail) so only clean pictures are ever stored or sent. */
export function cleanPictures(raw: { svg: string; caption: string }[]): { svg: string; caption: string; keep: boolean }[] {
  return raw.map((p) => {
    const svg = sanitizeSvg(p.svg);
    return { svg: svg ?? "", caption: p.caption, keep: !!svg };
  });
}
