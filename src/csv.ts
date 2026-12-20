// Browser-side CSV helpers. parseCsv mirrors netlify/functions/_lib/people.ts (the server re-validates everything anyway).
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

const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
export const rowsToCsv = (rows: string[][]) => rows.map((r) => r.map(q).join(",")).join("\n");

/** Drops a header row (any cell reading "username"). */
export const withoutHeader = (rows: string[][]) =>
  rows.length && rows[0].some((c) => c.trim().toLowerCase() === "username") ? rows.slice(1) : rows;

/** Neutralise spreadsheet formulas when credentials are opened in Excel. */
export const safeCell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;
