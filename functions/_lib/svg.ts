import { Parser } from "htmlparser2";

/**
 * SVG sanitizer for AI-written pictures. It does NOT try to remove bad parts from the input. It parses the
 * input and REBUILDS a new SVG using only allow-listed elements and attributes with strictly validated values.
 * Anything not on the lists (script, style, foreignObject, image, use, a, animate, set, event handlers,
 * href/xlink:href, external urls, namespaces) simply never makes it into the output.
 * The browser also shows the result through an <img> tag, where scripts cannot run even if one slipped through.
 */

const ELEMENTS = new Set([
  "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "text", "tspan",
  "defs", "linearGradient", "radialGradient", "stop",
]);

const NUM = /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?(%|px)?$/i;
const COLOR = /^(none|currentColor|transparent|#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|rgba|hsl|hsla)\([0-9.,%\s]{3,40}\)|url\(#[A-Za-z][A-Za-z0-9_-]{0,39}\))$/i;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const TRANSFORM_FN = new Set(["translate", "rotate", "scale", "skewX", "skewY", "matrix"]);

const isNum = (v: string) => NUM.test(v);
const oneOf = (...vals: string[]) => (v: string) => vals.includes(v);
const VALIDATORS: Record<string, (v: string) => boolean> = {
  x: isNum, y: isNum, cx: isNum, cy: isNum, r: isNum, rx: isNum, ry: isNum, x1: isNum, y1: isNum, x2: isNum, y2: isNum,
  fx: isNum, fy: isNum, width: isNum, height: isNum, offset: isNum, "font-size": isNum,
  "stroke-width": isNum, opacity: isNum, "fill-opacity": isNum, "stroke-opacity": isNum, "stop-opacity": isNum,
  fill: (v) => COLOR.test(v), stroke: (v) => COLOR.test(v), "stop-color": (v) => COLOR.test(v),
  d: (v) => v.length <= 4000 && /^[MmLlHhVvCcSsQqTtAaZz0-9eE\s,.+-]+$/.test(v),
  points: (v) => v.length <= 2000 && /^[0-9eE\s,.+-]+$/.test(v),
  transform: (v) => v.length <= 200 && /^[a-zA-Z0-9\s,.()+-]+$/.test(v) && [...v.matchAll(/([a-zA-Z]+)\s*\(/g)].every((m) => TRANSFORM_FN.has(m[1])),
  gradientTransform: (v) => VALIDATORS.transform(v),
  "stroke-linecap": oneOf("butt", "round", "square"),
  "stroke-linejoin": oneOf("miter", "round", "bevel"),
  "text-anchor": oneOf("start", "middle", "end"),
  "dominant-baseline": oneOf("auto", "middle", "central", "hanging", "alphabetic"),
  "font-weight": (v) => /^(normal|bold|[1-9]00)$/.test(v),
  "font-family": (v) => /^[A-Za-z0-9 ,'-]{1,60}$/.test(v),
  gradientUnits: oneOf("userSpaceOnUse", "objectBoundingBox"),
  id: (v) => ID.test(v),
};
const VIEWBOX = /^-?[\d.]+[\s,]+-?[\d.]+[\s,]+[\d.]+[\s,]+[\d.]+$/;

const MAX_NODES = 400;
const MAX_DEPTH = 12;
const MAX_OUT = 20_000;
const MAX_TEXT = 40;

interface Node { name: string; attrs: Record<string, string>; kids: (Node | string)[] }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Returns a safe SVG string, or null if the input is not a usable SVG. */
export function sanitizeSvg(input: string): string | null {
  if (typeof input !== "string" || input.length > 100_000) return null;

  const root: Node = { name: "#root", attrs: {}, kids: [] };
  const stack: Node[] = [root];
  let skip = 0; // >0 while inside a dropped element
  let nodes = 0;
  let svgSeen = false;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (skip > 0) { skip++; return; }
        const isRoot = stack.length === 1 && name === "svg" && !svgSeen;
        if (!isRoot && !ELEMENTS.has(name)) { skip = 1; return; }
        if (!isRoot && stack.length === 1) { skip = 1; return; } // content outside the <svg> root
        if (++nodes > MAX_NODES || stack.length > MAX_DEPTH) { skip = 1; return; }
        if (isRoot) svgSeen = true;
        const attrs: Record<string, string> = {};
        for (const [k, raw] of Object.entries(attribs)) {
          const v = raw.trim();
          if (isRoot && k === "viewBox") { if (VIEWBOX.test(v)) attrs.viewBox = v.replace(/,/g, " "); continue; }
          const ok = VALIDATORS[k];
          if (ok && v.length <= 4000 && ok(v)) attrs[k] = v;
        }
        const node: Node = { name, attrs, kids: [] };
        stack[stack.length - 1].kids.push(node);
        stack.push(node);
      },
      ontext(text) {
        if (skip > 0) return;
        const top = stack[stack.length - 1];
        if (top.name !== "text" && top.name !== "tspan") return;
        // Text arrives in chunks (entities split it), so join chunks now and trim when the element closes.
        const t = text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
        const last = top.kids[top.kids.length - 1];
        if (typeof last === "string") top.kids[top.kids.length - 1] = last + t;
        else top.kids.push(t);
      },
      onclosetag() {
        if (skip > 0) { skip--; return; }
        const done = stack[stack.length - 1];
        if (done.name === "text" || done.name === "tspan")
          done.kids = done.kids.map((k) => (typeof k === "string" ? k.trim().slice(0, MAX_TEXT) : k)).filter((k) => k !== "");
        if (stack.length > 1) stack.pop();
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  try { parser.write(input); parser.end(); } catch { return null; }

  const svg = root.kids.find((k): k is Node => typeof k !== "string" && k.name === "svg");
  if (!svg) return null;

  const render = (n: Node, top = false): string => {
    const a = { ...n.attrs };
    if (top) { a.viewBox ||= "0 0 200 200"; }
    const attrStr = Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
    const inner = n.kids.map((k) => (typeof k === "string" ? esc(k) : render(k))).join("");
    return top
      ? `<svg xmlns="http://www.w3.org/2000/svg"${attrStr}>${inner}</svg>`
      : inner ? `<${n.name}${attrStr}>${inner}</${n.name}>` : `<${n.name}${attrStr}/>`;
  };
  const out = render(svg, true);
  return out.length <= MAX_OUT && svg.kids.length > 0 ? out : null;
}
