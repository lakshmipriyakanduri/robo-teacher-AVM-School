export type Role = "admin" | "teacher" | "student";
export interface User {
  id: string;
  name: string;
  username: string;
  role: Role;
  class_id: string | null;
  must_change_password: boolean;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  // Suspended / deactivated / signed-out mid-session: tell the app so it can return to the login screen.
  if (path !== "/api/login" && (res.status === 401 || data.code === "suspended"))
    window.dispatchEvent(new CustomEvent("rt:session-ended", { detail: data.error }));
  if (!res.ok) throw new ApiError(res.status, data.error || "Something went wrong.", data.code);
  return data as T;
}

export type AccountStatus = "active" | "suspended" | "deactivated" | "deleted";
export interface Person extends User { is_active: boolean; created_at: string; status: AccountStatus; suspended_until: string | null; status_reason: string | null; last_login_at: string | null }
export interface UserQuery { q?: string; role?: string; class_id?: string; status?: string; page?: number; pageSize?: number }
export interface UserPage { users: Person[]; total: number; page: number; pageSize: number }
export type ReportCategory = "bullying" | "inappropriate_language" | "cheating" | "unsafe_content" | "other";
export type ReportStatus = "open" | "reviewed" | "dismissed" | "actioned";
export interface WhoRef { id: string; name: string; username: string; status: AccountStatus }
export interface ReportRow { id: string; category: ReportCategory; details: string; status: ReportStatus; created_at: string; resolution_note: string | null; reported_text: string | null; reporter: WhoRef | null; reported: WhoRef | null }
export interface AdminStats { students: number; active: number; suspended: number; deactivated: number; classes: number; open_reports: number;
  recent_logins: { who: string; role: string | null; at: string }[]; recent_reports: { id: string; category: string; status: string; at: string; reporter: string; reported: string }[] }
export interface StudentActivity { user: Person; logins: string[]; failed_logins: string[]; progress: { at: string; score: number | null; topic: string }[];
  tests: { kind: string; score: number; taken_at: string }[]; moderation: { action: string; reason: string; until: string | null; created_at: string }[]; reports_about: { id: string; category: string; status: string; created_at: string }[] }
export type ModAction = "warn" | "suspend" | "unsuspend" | "deactivate" | "reactivate"
export interface ClassRow { id: string; name: string; position: number; students?: number; subjects?: number }
export type ActivityFilter = "changes" | "deleted" | "logins" | "students" | "moderation";
export interface ActivityItem { id: number; at: string; who: string; what: string; detail: string; restorable: boolean; restored: boolean }
export interface Credential { name: string; username: string; class: string; tempPassword: string }
export interface ImportResult { total: number; valid: number; errors: { row: number; message: string }[]; created: Credential[] }

export interface Topic { id: string; subject_id: string; title: string; position: number; is_active: boolean }
export interface Subject { id: string; class_id: string; name: string; icon: string; position: number; is_active: boolean; topics: Topic[] }
export interface CopyResult { subjects_copied: number; subjects_skipped: number; topics_copied: number }

export type ExtKind = "note" | "example" | "reference_text" | "file";
export type ExtLang = "en" | "te" | "hi" | "all";
export interface Extension {
  id: string; topic_id: string; kind: ExtKind; content: string; language: ExtLang;
  source_name: string | null; created_at: string; created_by_name?: string | null;
}
export interface ExtList {
  topic: { id: string; title: string; subject: string; class: string };
  extensions: Extension[]; totalChars: number;
  limits: { short: number; long: number; total: number; perTopic: number };
}
export interface ExtPreview {
  topic: { title: string; subject: string; class: string }; language: "en" | "te" | "hi";
  extensions: Pick<Extension, "id" | "kind" | "content" | "language" | "source_name">[];
  extensions_hash: string; cached_lesson: boolean;
}

export type LessonLang = "en" | "te" | "hi";
export interface LessonData {
  title: string; explanation: string; story: string;
  scenes: { title: string; narration: string; emoji: string }[];
  quiz: { question: string; options: string[]; answer_index?: number; explanation?: string }[];
  pictures: { svg: string; caption: string }[];
}
export type LessonState =
  | { status: "none" }
  | { status: "generating"; job_id?: string | null }
  | { status: "failed"; error?: string }
  | { status: "ready"; language: LessonLang; requested: LessonLang; approved: boolean; version: string; notice?: string; lesson: LessonData };

export interface BadgeInfo { id: string; emoji: string; name: string; description: string }
export interface Badge extends BadgeInfo { earned: boolean }
export interface HomeTopic { id: string; title: string; state: "done" | "open" | "locked"; score: number | null }
export interface HomeSubject { id: string; name: string; icon: string; done: number; total: number; topics: HomeTopic[] }
export interface StudentHome { warning: { reason: string; created_at: string } | null; class: string; subjects: HomeSubject[]; stats: { completed: number; total: number; average: number | null }; badges: Badge[] }
export interface QuizResult {
  score: number; passed: boolean; pass_mark: number; right: number; total: number; completed_now: boolean;
  results: { correct: boolean; correct_index: number; explanation: string }[]; new_badges: BadgeInfo[];
}
export type TestKind = "weekly" | "monthly";
export interface TestAvail { available: boolean; resume: boolean; reason: string | null; next_at: string | null; last: { score: number; taken_at: string } | null }
export interface TestStatus { weekly: TestAvail; monthly: TestAvail; history: { kind: TestKind; score: number; taken_at: string }[] }
export interface TestPaper { session_id: string; kind: TestKind; questions: { topic: string; question: string; options: string[] }[] }
export interface TestResult { score: number; right: number; total: number; results: { correct: boolean; correct_index: number; explanation: string }[]; new_badges: BadgeInfo[] }
export type HelperMode = "ask" | "translate" | "grammar";
export interface HelperReply { mode: HelperMode; answer?: string; translation?: string; is_correct?: boolean; corrected?: string; explanation?: string }

const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const api = {
  me: () => call<{ user: User }>("/api/me"),
  login: (username: string, password: string) => call<{ user: User }>("/api/login", post({ username, password })),
  logout: () => call<{ ok: true }>("/api/logout", post({})),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<{ ok: true }>("/api/change-password", post({ currentPassword, newPassword })),

  classes: () => call<{ classes: ClassRow[] }>("/api/classes"),
  addClass: (name: string) => call<{ class: ClassRow }>("/api/classes", post({ name })),
  renameClass: (id: string, name: string) => call<{ class: ClassRow }>(`/api/classes/${id}`, send("PATCH", { name })),
  deleteClass: (id: string) => call<{ ok: true }>(`/api/classes/${id}`, send("DELETE")),
  activity: (filter: ActivityFilter, before?: number) =>
    call<{ items: ActivityItem[]; next: number | null }>(`/api/activity?filter=${filter}${before ? `&before=${before}` : ""}`),
  restoreActivity: (id: number) => call<{ ok: true }>(`/api/activity/${id}/restore`, post({})),
  users: (q: UserQuery) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) sp.set(k, String(v));
    return call<UserPage>(`/api/users?${sp}`);
  },
  exportUsersUrl: (q: UserQuery) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v && k !== "page" && k !== "pageSize") sp.set(k, String(v));
    return `/api/users/export?${sp}`;
  },
  unlockUser: (id: string) => call<{ ok: true }>(`/api/users/${id}/unlock`, post({})),
  moderate: (id: string, action: ModAction, b: { reason: string; days?: number; report_id?: string }) =>
    call<{ ok: true; until: string | null }>(`/api/moderation/${id}/${action}`, post(b)),
  adminStats: () => call<AdminStats>("/api/admin/stats"),
  studentActivity: (id: string) => call<StudentActivity>(`/api/admin/students/${id}/activity`),
  reports: (status: string, page: number) => call<{ reports: ReportRow[]; total: number; page: number; pageSize: number }>(`/api/reports?${status ? `status=${status}&` : ""}page=${page}`),
  reviewReport: (id: string, status: Exclude<ReportStatus, "open">, note?: string) => call<{ report: { id: string } }>(`/api/reports/${id}`, send("PATCH", { status, note })),
  sendReport: (b: { category: ReportCategory; details: string; reported_username?: string }) => call<{ ok: true }>("/api/reports", post(b)),
  createUser: (b: { name: string; username: string; role: Role; class_id: string | null }) =>
    call<{ user: Person; tempPassword: string }>("/api/users", post(b)),
  updateUser: (id: string, b: { name?: string; class_id?: string | null; role?: Role; is_active?: boolean }) =>
    call<{ user: Person }>(`/api/users/${id}`, send("PATCH", b)),
  deleteUser: (id: string, reason: string) => call<{ ok: true }>(`/api/users/${id}`, send("DELETE", { reason })),
  resetPassword: (id: string) => call<{ tempPassword: string }>(`/api/users/${id}/reset-password`, post({})),
  importUsers: (csv: string, dryRun: boolean) => call<ImportResult>("/api/users/import", post({ csv, dryRun })),
  syllabus: (classId: string) => call<{ subjects: Subject[] }>(`/api/syllabus?class_id=${classId}`),
  addSubject: (class_id: string, name: string, icon?: string) => call<{ subject: Subject }>("/api/subjects", post({ class_id, name, icon })),
  editSubject: (id: string, b: { name?: string; icon?: string; is_active?: boolean }) => call<{ subject: Subject }>(`/api/subjects/${id}`, send("PATCH", b)),
  deleteSubject: (id: string) => call<{ ok: true }>(`/api/subjects/${id}`, send("DELETE")),
  reorderSubjects: (class_id: string, ids: string[]) => call<{ ok: true }>("/api/subjects/reorder", post({ class_id, ids })),
  addTopic: (subject_id: string, title: string) => call<{ topic: Topic }>("/api/topics", post({ subject_id, title })),
  editTopic: (id: string, b: { title?: string; is_active?: boolean }) => call<{ topic: Topic }>(`/api/topics/${id}`, send("PATCH", b)),
  deleteTopic: (id: string) => call<{ ok: true }>(`/api/topics/${id}`, send("DELETE")),
  reorderTopics: (subject_id: string, ids: string[]) => call<{ ok: true }>("/api/topics/reorder", post({ subject_id, ids })),
  copySyllabus: (from_class_id: string, to_class_id: string) => call<CopyResult>("/api/syllabus/copy", post({ from_class_id, to_class_id })),
  extensions: (topicId: string) => call<ExtList>(`/api/extensions?topic_id=${topicId}`),
  addExtension: (b: { topic_id: string; kind: Exclude<ExtKind, "file">; content: string; language: ExtLang }) =>
    call<{ extension: Extension }>("/api/extensions", post(b)),
  editExtension: (id: string, b: { content?: string; language?: ExtLang }) =>
    call<{ extension: Extension }>(`/api/extensions/${id}`, send("PATCH", b)),
  deleteExtension: (id: string) => call<{ ok: true }>(`/api/extensions/${id}`, send("DELETE")),
  uploadExtension: async (topic_id: string, language: ExtLang, file: File) => {
    const fd = new FormData(); // browser sets the multipart Content-Type itself
    fd.set("topic_id", topic_id); fd.set("language", language); fd.set("file", file);
    const res = await fetch("/api/extensions/upload", { method: "POST", body: fd, credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || "Upload failed.", data.code);
    return data as { extension: Extension; truncated: boolean };
  },
  previewExtensions: (topicId: string, language: "en" | "te" | "hi") =>
    call<ExtPreview>(`/api/extensions/preview?topic_id=${topicId}&language=${language}`),
  lessonState: (topic_id: string, language: LessonLang) => call<LessonState>(`/api/lesson?topic_id=${topic_id}&language=${language}`),
  lessonStart: (topic_id: string, language: LessonLang) => call<LessonState>("/api/lesson", post({ topic_id, language })),
  lessonRegenerate: (topic_id: string) => call<LessonState>("/api/lesson/regenerate", post({ topic_id })),
  lessonApprove: (topic_id: string) => call<{ ok: true }>("/api/lesson/approve", post({ topic_id })),

  studentHome: () => call<StudentHome>("/api/student/home"),
  submitQuiz: (b: { topic_id: string; language: LessonLang; version: string; answers: number[] }) => call<QuizResult>("/api/student/quiz", post(b)),
  testStatus: () => call<TestStatus>("/api/tests"),
  testStart: (kind: TestKind, language: LessonLang) => call<TestPaper>("/api/tests/start", post({ kind, language })),
  testSubmit: (session_id: string, answers: (number | null)[]) => call<TestResult>("/api/tests/submit", post({ session_id, answers })),
  helper: (b: { mode: HelperMode; text: string; language: LessonLang; topic_id?: string }) => call<HelperReply>("/api/helper", post(b)),
};
