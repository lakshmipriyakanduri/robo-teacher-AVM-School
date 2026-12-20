// Badges are worked out from the data each time (nothing extra is stored), so they can never get out of step with progress.
export interface BadgeInput {
  /** Completed topics: when, and the best quiz score. */
  done: { topic_id: string; completed_at: string; quiz_score: number | null }[];
  /** Subjects the student can see, with the ids of their visible topics. */
  subjects: { id: string; topic_ids: string[] }[];
  /** Scores of submitted weekly/monthly tests. */
  tests: { score: number }[];
}
export interface Badge { id: string; emoji: string; name: string; description: string; earned: boolean }

const DAY = 24 * 60 * 60 * 1000;
/** Calendar day in India (UTC+5:30), as a day number. A late-evening lesson counts for that evening, not for tomorrow. */
const istDay = (iso: string) => Math.floor((new Date(iso).getTime() + 5.5 * 60 * 60 * 1000) / DAY);

export function longestStreak(dates: string[]): number {
  const days = [...new Set(dates.map(istDay))].sort((a, b) => a - b);
  let best = 0, run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

export function computeBadges(inp: BadgeInput): Badge[] {
  const n = inp.done.length;
  const doneIds = new Set(inp.done.map((d) => d.topic_id));
  const mastered = inp.subjects.filter((s) => s.topic_ids.length > 0 && s.topic_ids.every((t) => doneIds.has(t))).length;
  const streak = longestStreak(inp.done.map((d) => d.completed_at));
  const B = (id: string, emoji: string, name: string, description: string, earned: boolean): Badge => ({ id, emoji, name, description, earned });
  return [
    B("first", "🌱", "First Step", "Finish your first lesson", n >= 1),
    B("five", "🧭", "Explorer", "Finish 5 lessons", n >= 5),
    B("ten", "⭐", "Star Learner", "Finish 10 lessons", n >= 10),
    B("twentyfive", "🏆", "Super Scholar", "Finish 25 lessons", n >= 25),
    B("perfect", "💯", "Perfect Score", "Get every quiz question right", inp.done.some((d) => d.quiz_score === 100)),
    B("subject", "🎓", "Subject Champion", "Finish every topic in a subject", mastered >= 1),
    B("streak", "🔥", "3-Day Streak", "Finish lessons on 3 days in a row", streak >= 3),
    B("testace", "📝", "Test Ace", "Score 80 or more in a test", inp.tests.some((t) => t.score >= 80)),
  ];
}
