// Restricted, self-contained SVG for AI-authored explanatory diagrams.
// Reconstruct XML from an allowlist; never load an SVG document into the DOM.
const TAGS = new Set("svg g defs rect circle ellipse line polyline polygon path text tspan title desc marker linearGradient radialGradient stop clipPath".split(" "));
const ATTRS = new Set(("id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy d points transform " +
  "fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity " +
  "font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing textLength lengthAdjust " +
  "marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient preserveAspectRatio " +
  "gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity clip-path clip-rule clipPathUnits").split(" "));
const PAINT = new Set(["fill", "stroke", "stop-color"]);
const REF = new Set(["marker-start", "marker-mid", "marker-end", "clip-path"]);
const local = /^url\(\s*#[A-Za-z_][A-Za-z0-9_.-]*\s*\)$/;
const color = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]+|(?:rgb|rgba|hsl|hsla)\([0-9.,%+\s/-]+\))$/;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fail = (why: string): never => { throw new Error("Invalid diagram SVG: " + why); };

function entities(s: string): string {
  if (/&(?!(?:amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});)/.test(s)) fail("unknown entity");
  return s.replace(/&(?:amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/g, (m) => {
    const fixed: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
    if (fixed[m]) return fixed[m];
    const n = m.startsWith("&#x") ? parseInt(m.slice(3, -1), 16) : Number(m.slice(2, -1));
    if (!Number.isInteger(n) || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n)) || n === 0xfffe || n === 0xffff) fail("invalid character");
    return String.fromCodePoint(n);
  });
}

export function safeDiagramSvg(source: string): { svg: string; width: number; height: number } {
  if (!source.trim() || source.length > 100000) fail("empty or over 100,000 characters");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(source)) fail("invalid character");
  const stack: string[] = [];
  const parts: string[] = [];
  let pos = 0, count = 0, width = 0, height = 0, root = false;
  const tag = /<\s*(\/?)([A-Za-z][A-Za-z0-9]*)([^<>]*?)\s*(\/?)>/y;
  while (pos < source.length) {
    if (source[pos] !== "<") {
      const end = source.indexOf("<", pos);
      const value = source.slice(pos, end < 0 ? source.length : end);
      if (stack.length === 0 && value.trim()) fail("text outside root");
      if (stack.length) parts.push(esc(entities(value)));
      pos += value.length;
      continue;
    }
    tag.lastIndex = pos;
    const m = tag.exec(source);
    if (!m) throw new Error("Invalid diagram SVG: malformed tag, comments, declarations and processing instructions are not supported");
    pos = tag.lastIndex;
    const [, close, name, rest, single] = m;
    if (!TAGS.has(name)) fail("unsupported element " + name);
    if (close) {
      if (rest.trim() || single || stack.pop() !== name) fail("unbalanced tag");
      parts.push("</" + name + ">");
      continue;
    }
    if (++count > 1000 || stack.length > 32) fail("diagram too complex");
    if (!stack.length) {
      if (root || name !== "svg" || single) fail("one SVG root required");
      root = true;
    } else if (name === "svg") fail("nested SVG is unsupported");
    const attrs = new Map<string, string>();
    let i = 0;
    const attr = /\s+([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    while (i < rest.length && rest.slice(i).trim()) {
      attr.lastIndex = i;
      const a = attr.exec(rest);
      if (!a) throw new Error("Invalid diagram SVG: malformed attribute");
      i = attr.lastIndex;
      const key = a[1], value = entities(a[2] ?? a[3]);
      if (attrs.has(key)) fail("duplicate attribute " + key);
      if (key === "xmlns" && name === "svg") {
        if (value !== "http://www.w3.org/2000/svg") fail("invalid namespace");
      } else {
        if (!ATTRS.has(key)) fail("unsupported attribute " + key);
        if (PAINT.has(key) && !color.test(value) && !local.test(value)) fail("unsupported paint");
        if (REF.has(key) && value !== "none" && !local.test(value)) fail("only internal references are allowed");
        if (key === "id" && !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(value)) fail("invalid id");
        if (!PAINT.has(key) && !REF.has(key) && /[\\<>]|url\s*\(/i.test(value)) fail("unsupported attribute value");
      }
      attrs.set(key, value);
    }
    if (name === "svg") {
      const vb = attrs.get("viewBox")?.trim().split(/[\s,]+/).map(Number);
      if (!vb || vb.length !== 4 || !vb.every(Number.isFinite) || vb[2] <= 0 || vb[3] <= 0) fail("valid viewBox required");
      // Native size follows the viewBox aspect ratio, independently of provided width/height.
      const scale = Math.min(1, 1600 / Math.max(vb![2], vb![3]));
      width = Math.round(vb![2] * scale);
      height = Math.round(vb![3] * scale);
      if (width < 16 || height < 16 || vb!.some(n => Math.abs(n) > 100000)) fail("invalid canvas size");
      attrs.set("viewBox", vb!.join(" "));
      attrs.set("xmlns", "http://www.w3.org/2000/svg");
      attrs.set("width", String(width));
      attrs.set("height", String(height));
    }
    const serialized = [...attrs].map(([k, v]) => " " + k + '="' + esc(v) + '"').join("");
    parts.push("<" + name + serialized + (single ? "/>" : ">"));
    if (!single) stack.push(name);
  }
  if (!root || stack.length) fail("unclosed or missing root");
  return { svg: parts.join(""), width, height };
}
