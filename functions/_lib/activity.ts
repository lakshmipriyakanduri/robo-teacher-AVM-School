// What the Activity screen shows. The raw before/after JSON never leaves the server: it can hold things
// (like a username typed into the login box) that nobody should read in a browser.

export const RESTORABLE = new Set(["user_delete", "subject_delete", "topic_delete", "extension_delete", "class_delete"]);
/** Only admins can restore a deleted person (only admins can delete one). */
export const ADMIN_ONLY_RESTORE = new Set(["user_delete", "class_delete"]);

const WORDS: Record<string, string> = {
  login: "Logged in", login_failed: "Failed login", password_change: "Changed own password",
  user_create: "Added a user", user_update: "Edited a user", user_deactivate: "Deactivated a user", user_reactivate: "Reactivated a user",
  user_delete: "Deleted a user", password_reset: "Reset a password", user_import: "Imported students",
  class_create: "Added a class", class_update: "Renamed a class", class_delete: "Deleted a class", restore: "Restored an item",
  subject_create: "Added a subject", subject_update: "Edited a subject", subject_hide: "Hid a subject", subject_show: "Showed a subject",
  subject_delete: "Deleted a subject", subject_reorder: "Reordered subjects",
  topic_create: "Added a topic", topic_update: "Edited a topic", topic_hide: "Hid a topic", topic_show: "Showed a topic",
  topic_delete: "Deleted a topic", topic_reorder: "Reordered topics", syllabus_copy: "Copied a syllabus",
  extension_create: "Added an extension", extension_upload: "Uploaded an extension", extension_update: "Edited an extension", extension_delete: "Deleted an extension",
  lesson_generate: "Started an AI lesson", lesson_approve: "Approved a lesson", lesson_regenerate: "Regenerated a lesson",
  topic_complete: "Student finished a topic", test_submit: "Student finished a test",
  user_warn: "Warned a student", user_suspend: "Suspended a student", user_unsuspend: "Lifted a suspension",
  login_blocked: "Blocked login (suspended or deactivated)", login_unlock: "Unlocked a login lockout",
  report_create: "Student sent a report", report_review: "Reviewed a report",
  users_export: "Exported the student list", activity_export: "Exported an activity report",
};

type J = Record<string, unknown> | null | undefined;
const s = (v: unknown, n = 60) => (typeof v === "string" ? v.slice(0, n) : "");

/** A short human label for the thing the action touched ("Maths", "Anil (anil.k)"), from stored JSON. */
export function detail(action: string, before: J, after: J): string {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  switch (action) {
    case "user_delete": case "user_update": case "user_deactivate": case "user_reactivate":
    case "user_warn": case "user_suspend": case "user_unsuspend":
      return `${s(b.name)} (${s(b.username)})` + (typeof a.reason === "string" ? ` — ${s(a.reason, 80)}` : "");
    case "report_create": return s(a.category).replace(/_/g, " ");
    case "report_review": return `${s(b.status)} → ${s(a.status)}`;
    case "users_export": return `${typeof a.count === "number" ? a.count : "?"} rows`;
    case "user_create": return `${s(a.name)} (${s(a.username)})`;
    case "password_reset": return s(a.username);
    case "user_import": return `${typeof a.count === "number" ? a.count : "?"} students`;
    case "class_create": case "class_update": case "class_delete":
      return s(action === "class_create" ? a.name : b.name) + (action === "class_update" && a.name ? ` → ${s(a.name)}` : "");
    case "subject_delete": return s(((b.subject ?? {}) as Record<string, unknown>).name) + (Array.isArray(b.topics) ? ` (${b.topics.length} topics)` : "");
    case "subject_create": return s(a.name);
    case "subject_update": case "subject_hide": case "subject_show": return s(b.name);
    case "topic_create": return s(a.title);
    case "topic_delete": case "topic_update": case "topic_hide": case "topic_show": return s(b.title);
    case "extension_delete": return `${s(b.kind)}: ${s(b.content, 50)}`;
    case "extension_create": case "extension_upload": return `${s(a.kind)}: ${s(a.content, 50)}`;
    default: return "";
  }
}

export const label = (action: string) => WORDS[action] ?? action.replace(/_/g, " ");
