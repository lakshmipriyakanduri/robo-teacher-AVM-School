import { randomInt } from "node:crypto";
import type { Role, SessionUser } from "./auth";

export const USERNAME = /^[a-z0-9._-]{3,32}$/;
export const USER_COLS =
  "id,name,username,role,class_id,is_active,must_change_password,created_at,deleted_at,suspended_until,status_reason,last_login_at";

export type AccountStatus = "active" | "suspended" | "deactivated" | "deleted";
/** One rule for "what state is this account in", used by the API and the exports. */
export function statusOf(u: { is_active: boolean; deleted_at?: string | null; suspended_until?: string | null }, now = new Date()): AccountStatus {
  if (u.deleted_at) return "deleted";
  if (!u.is_active) return "deactivated";
  if (u.suspended_until && new Date(u.suspended_until) > now) return "suspended";
  return "active";
}

/** One CSV cell. Quotes it, and neutralises spreadsheet formulas (= + - @ tab CR) so an exported name cannot run in Excel. */
export const csvCell = (v: unknown) => {
  const t = v === null || v === undefined ? "" : String(v);
  return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`;
};
export const toCsv = (header: string[], rows: unknown[][]) =>
  [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");

// No 0/o/1/l/i so children and teachers can read it from paper.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const tempPassword = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** THE permission rule: admins manage everyone; teachers manage students only. */
export const canManage = (actor: SessionUser, targetRole: Role) =>
  actor.role === "admin" || (actor.role === "teacher" && targetRole === "student");

/** Names: strip control characters and angle brackets; reject spreadsheet-formula starts. */
export const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();
export const badNameStart = (s: string) => /^[=+\-@]/.test(s);

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const d = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  const endRow = () => {
    row.push(cur);
    cur = "";
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === d) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; endRow(); }
    else cur += c;
  }
  endRow();
  return rows;
}
