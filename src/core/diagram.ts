// 図解を、短い書き方から描く(2026-12-09 利用者「簡単に図解を作れる仕組み」)。
// AI は DOT や SVG を手で書かず、行で書いた中身と種類を渡すだけ。外のサービスには何も送らない。
// ここは SVG を作るだけ(純粋な関数)。JPG にするのは画面の側(renderer/ai.ts)。
import dagre from "@dagrejs/dagre";

export const DIAGRAM_KINDS = ["flow", "tree", "cycle", "table", "venn", "bars"] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

export interface DiagramSpec {
  kind?: DiagramKind;
  text: string;
  title?: string;
  /** flow・tree の向き。TB = 上から下、LR = 左から右 */
  direction?: "TB" | "LR";
  /** 図の下に小さく書く注記(出典、「数値は仮」など) */
  note?: string;
}

export interface Diagram {
  kind: DiagramKind;
  svg: string;
  width: number;
  height: number;
}

/** 文字の幅(px)。画面で測れれば測り、無ければ見積もる */
export type Measure = (s: string, px: number) => number;

export const estimateWidth: Measure = (s, px) => {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) w += /[A-Z0-9]/.test(ch) ? 0.66 : /[ il.,:;'|!]/.test(ch) ? 0.32 : 0.56;
    else if (c >= 0xff61 && c <= 0xff9f) w += 0.55;
    else w += 1;
  }
  return w * px;
};

const FONT = `'Noto Sans CJK JP','Noto Sans JP','Hiragino Sans','Yu Gothic','Meiryo',sans-serif`;
const C = {
  bg: "#ffffff", text: "#1f2933", sub: "#52606d",
  box: "#edf3fa", boxLine: "#7294b5", head: "#d9e6f3",
  edge: "#8793a0", accent: ["#7294b5", "#c98a4b", "#6aa37a", "#a678b8", "#c46b6b", "#4b9fa8"],
};
const FS = 16; // 本文の文字
const LH = 1.35;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 折り返し。日本語はどこでも切れ、英単語は語の切れ目で切る */
export function wrap(s: string, maxW: number, px: number, m: Measure): string[] {
  const out: string[] = [];
  for (const para of s.split(/\\n|\n/)) {
    const tokens = para.match(/[A-Za-z0-9'’.,:;!?%()\-_/+]+\s*|\s+|./gu) ?? [""];
    let line = "";
    for (const t of tokens) {
      if (line && m(line + t, px) > maxW) {
        out.push(line.trimEnd());
        line = t.trimStart();
        // 1 語だけで幅を超えるときは、文字で切る
        while (m(line, px) > maxW && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && m(line.slice(0, k), px) > maxW) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else line += t;
    }
    out.push(line.trimEnd());
  }
  // 行頭に閉じ括弧・句読点を置かない(前の行へ寄せる)
  for (let i = 1; i < out.length; i++) {
    while (out[i] && /^[)）」』】〕〉》、。，．,.!?！？ー・：:]/u.test(out[i])) {
      out[i - 1] += out[i][0];
      out[i] = out[i].slice(1);
    }
  }
  return out.filter((l, i) => l || i === 0);
}

function textBlock(lines: string[], cx: number, top: number, px: number, opts: { bold?: boolean; color?: string; anchor?: "middle" | "start" } = {}): string {
  const anchor = opts.anchor ?? "middle";
  return lines
    .map((l, i) => `<text x="${r(cx)}" y="${r(top + px * LH * i + px * 1.02)}" font-size="${px}" text-anchor="${anchor}"${opts.bold ? ' font-weight="bold"' : ""} fill="${opts.color ?? C.text}">${esc(l)}</text>`)
    .join("");
}
const r = (n: number) => Math.round(n * 10) / 10;

/** 書き方から種類を推す */
export function guessKind(text: string): DiagramKind {
  const lines = text.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
  if (lines.some((l) => /->|→|<->|↔|\s--\s/.test(l))) return "flow";
  if (lines.filter((l) => l.includes("|")).length >= 2) return "table";
  if (lines.length && lines.every((l) => /^\s*[^:：]+[:：]\s*-?[\d.,]+\s*[^\s]*\s*$/.test(l))) return "bars";
  if (lines.some((l) => /^[^:：]+(&[^:：]+)+[:：]/.test(l.trim()))) return "venn";
  if (lines.some((l) => /^(\s|　)+\S/.test(l))) return "tree";
  return "flow";
}

export function renderDiagram(spec: DiagramSpec, measure: Measure = estimateWidth): Diagram {
  const kind = spec.kind ?? guessKind(spec.text);
  const body = { flow, tree, cycle, table, venn, bars }[kind](spec, measure);
  return frame(kind, body, spec, measure);
}

type Body = { svg: string; w: number; h: number };

/** 題と注記を付け、白い地に載せる */
function frame(kind: DiagramKind, b: Body, spec: DiagramSpec, m: Measure): Diagram {
  const pad = 28;
  const titleLines = spec.title ? wrap(spec.title, Math.max(b.w, 360), 21, m) : [];
  const noteLines = spec.note ? wrap(spec.note, Math.max(b.w, 360), 13, m) : [];
  const tH = titleLines.length ? titleLines.length * 21 * LH + 14 : 0;
  const nH = noteLines.length ? noteLines.length * 13 * LH + 10 : 0;
  const innerW = Math.max(b.w, ...titleLines.map((l) => m(l, 21)), ...noteLines.map((l) => m(l, 13)));
  const W = Math.ceil(innerW + pad * 2);
  const H = Math.ceil(b.h + tH + nH + pad * 2);
  const parts = [
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    titleLines.length ? textBlock(titleLines, W / 2, pad, 21, { bold: true }) : "",
    `<g transform="translate(${r(pad + (innerW - b.w) / 2)},${r(pad + tH)})">${b.svg}</g>`,
    noteLines.length ? textBlock(noteLines, pad, pad + tH + b.h + 10, 13, { color: C.sub, anchor: "start" }) : "",
  ];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}">` +
    `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${C.edge}"/></marker></defs>` +
    parts.join("") +
    `</svg>`;
  return { kind, svg, width: W, height: H };
}

// ---------- 箱 ----------
type Box = { id: string; label: string; lines: string[]; w: number; h: number; emph: boolean };
function box(id: string, label: string, m: Measure, maxW = 220): Box {
  const emph = /^\*.*\*$/.test(label) && label.length > 2;
  const text = emph ? label.slice(1, -1) : label;
  const lines = wrap(text, maxW, FS, m);
  const w = Math.max(56, ...lines.map((l) => m(l, FS))) + 28;
  const h = lines.length * FS * LH + 20;
  return { id, label: text, lines, w, h, emph };
}
function drawBox(b: Box, cx: number, cy: number): string {
  return (
    `<rect x="${r(cx - b.w / 2)}" y="${r(cy - b.h / 2)}" width="${r(b.w)}" height="${r(b.h)}" rx="9" fill="${b.emph ? "#fdf1dc" : C.box}" stroke="${b.emph ? "#c98a4b" : C.boxLine}" stroke-width="${b.emph ? 2.2 : 1.5}"/>` +
    textBlock(b.lines, cx, cy - b.h / 2 + 10, FS, { bold: b.emph })
  );
}

// ---------- 流れ・因果・網(flow) ----------
// 書き方: 「A -> B」「A -> B -> C」「A -> B : ラベル」「A <-> B」「A -- B」。矢印の無い行は箱だけ。*強調*
type Edge = { from: string; to: string; label?: string; head: "end" | "both" | "none" };
export function parseFlow(text: string): { nodes: string[]; edges: Edge[] } {
  const nodes: string[] = [];
  const edges: Edge[] = [];
  const add = (n: string) => {
    if (n && !nodes.includes(n)) nodes.push(n);
    return n;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s*(<->|↔|->|→|\s--\s)\s*/);
    if (parts.length === 1) {
      add(line);
      continue;
    }
    // 最後の箱の後ろの「: ラベル」は線のラベル
    let label: string | undefined;
    const last = parts[parts.length - 1];
    const lm = /^(.*?)\s+[:：]\s*(.+)$/.exec(last) ?? /^(.*?)[：]\s*(.+)$/.exec(last);
    if (lm) {
      parts[parts.length - 1] = lm[1].trim();
      label = lm[2].trim();
    }
    for (let i = 1; i < parts.length; i += 2) {
      const op = parts[i].trim();
      const from = add(parts[i - 1].trim()), to = add(parts[i + 1]?.trim() ?? "");
      if (!from || !to) continue;
      edges.push({ from, to, label: i === parts.length - 2 ? label : undefined, head: op === "<->" || op === "↔" ? "both" : op === "--" ? "none" : "end" });
    }
  }
  // 矢印の無いただの並び(手順)は、上から順につなぐ
  if (!edges.length && nodes.length > 1) for (let i = 1; i < nodes.length; i++) edges.push({ from: nodes[i - 1], to: nodes[i], head: "end" });
  return { nodes, edges };
}

function flow(spec: DiagramSpec, m: Measure): Body {
  const { nodes, edges } = parseFlow(spec.text);
  return layered(nodes.map((n, i) => box("n" + i, n, m)), edges.map((e) => ({ ...e, from: "n" + nodes.indexOf(e.from), to: "n" + nodes.indexOf(e.to) })), spec.direction ?? "TB", m);
}

function layered(boxes: Box[], edges: Edge[], dir: "TB" | "LR", m: Measure): Body {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: dir, nodesep: dir === "LR" ? 22 : 34, ranksep: dir === "LR" ? 70 : 58, edgesep: 16, marginx: 4, marginy: 4 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const b of boxes) g.setNode(b.id, { width: b.w, height: b.h });
  edges.forEach((e, i) => {
    const lw = e.label ? m(e.label, 13) + 10 : 0;
    g.setEdge(e.from, e.to, e.label ? { width: lw, height: 22, labelpos: "c" } : {}, "e" + i);
  });
  dagre.layout(g);
  const pos = new Map(boxes.map((b) => [b.id, g.node(b.id) as { x: number; y: number }]));
  let out = "";
  edges.forEach((e, i) => {
    const ed = g.edge({ v: e.from, w: e.to, name: "e" + i }) as { points: { x: number; y: number }[]; x?: number; y?: number };
    const pts = ed.points;
    {
      const d = curve(pts);
      const ms = e.head === "both" ? ' marker-start="url(#ah)" marker-end="url(#ah)"' : e.head === "end" ? ' marker-end="url(#ah)"' : "";
      out += `<path d="${d}" fill="none" stroke="${C.edge}" stroke-width="1.7"${ms}/>`;
    }
    if (e.label && ed.x !== undefined && ed.y !== undefined) {
      const w = m(e.label, 13) + 10;
      out += `<rect x="${r(ed.x - w / 2)}" y="${r(ed.y - 11)}" width="${r(w)}" height="22" rx="4" fill="#ffffff" opacity="0.92"/>` + textBlock([e.label], ed.x, ed.y - 9, 13, { color: C.sub });
    }
  });
  for (const b of boxes) {
    const p = pos.get(b.id)!;
    out += drawBox(b, p.x, p.y);
  }
  const gr = g.graph();
  return { svg: out, w: gr.width ?? 0, h: gr.height ?? 0 };
}

function curve(p: { x: number; y: number }[]): string {
  if (p.length < 3) return `M${p.map((q) => `${r(q.x)},${r(q.y)}`).join(" L")}`;
  let d = `M${r(p[0].x)},${r(p[0].y)}`;
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i].x + p[i + 1].x) / 2, my = (p[i].y + p[i + 1].y) / 2;
    d += ` Q${r(p[i].x)},${r(p[i].y)} ${r(mx)},${r(my)}`;
  }
  const z = p[p.length - 1];
  return d + ` L${r(z.x)},${r(z.y)}`;
}

// ---------- 階層・構造(tree) ----------
// 書き方: 字下げ(空白・タブ・全角空白)か「- 」の入れ子。一番上の行が根(根が複数でもよい)
export function parseTree(text: string): { nodes: string[]; edges: [number, number][] } {
  const nodes: string[] = [];
  const edges: [number, number][] = [];
  const stack: { depth: number; i: number }[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const ind = /^[\s　]*/.exec(raw)![0].replace(/\t/g, "    ").replace(/　/g, "  ").length;
    const label = raw.trim().replace(/^[-*・]\s+/, "");
    const i = nodes.push(label) - 1;
    while (stack.length && stack[stack.length - 1].depth >= ind) stack.pop();
    if (stack.length) edges.push([stack[stack.length - 1].i, i]);
    stack.push({ depth: ind, i });
  }
  return { nodes, edges };
}

function tree(spec: DiagramSpec, m: Measure): Body {
  const { nodes, edges } = parseTree(spec.text);
  const dir = spec.direction ?? "LR";
  const kids = nodes.map(() => [] as number[]);
  const hasParent = new Set<number>();
  for (const [a, b] of edges) (kids[a].push(b), hasParent.add(b));
  const roots = nodes.map((_, i) => i).filter((i) => !hasParent.has(i));
  const depth = new Array<number>(nodes.length).fill(0);
  const setDepth = (i: number, d: number) => ((depth[i] = d), kids[i].forEach((k) => setDepth(k, d + 1)));
  roots.forEach((i) => setDepth(i, 0));
  const boxes = nodes.map((n, i) => {
    const b = box("n" + i, n, m, dir === "LR" ? 200 : 150);
    if (depth[i] === 0) b.emph = true;
    return b;
  });
  // 書いた順を保つ、素直な木の配置。主軸 = 深さ、横軸 = 葉を順に積む
  const LR = dir === "LR";
  const main = (b: Box) => (LR ? b.w : b.h), cross = (b: Box) => (LR ? b.h : b.w);
  const levels = Math.max(0, ...depth) + 1;
  const levelSize = Array.from({ length: levels }, (_, d) => Math.max(0, ...boxes.filter((_, i) => depth[i] === d).map(main)));
  const gapMain = LR ? 64 : 52, gapCross = LR ? 14 : 22;
  const levelAt: number[] = [];
  let acc = 0;
  for (let d = 0; d < levels; d++) ((levelAt[d] = acc + levelSize[d] / 2), (acc += levelSize[d] + gapMain));
  const pos = new Array<{ a: number; c: number }>(nodes.length);
  let next = 0;
  const place = (i: number): number => {
    let c: number;
    if (!kids[i].length) {
      c = next + cross(boxes[i]) / 2;
      next += cross(boxes[i]) + gapCross;
    } else {
      const cs = kids[i].map(place);
      c = (cs[0] + cs[cs.length - 1]) / 2;
      // 親が子より大きいときは、重ならないよう次の位置を押し出す
      next = Math.max(next, c + cross(boxes[i]) / 2 + gapCross);
    }
    pos[i] = { a: levelAt[depth[i]], c };
    return c;
  };
  roots.forEach((i) => (place(i), (next += gapCross)));
  const xy = (i: number) => (LR ? { x: pos[i].a, y: pos[i].c } : { x: pos[i].c, y: pos[i].a });
  let out = "";
  for (const [a, b] of edges) {
    const p = xy(a), q = xy(b);
    let pts: { x: number; y: number }[];
    if (LR) {
      const x0 = p.x + boxes[a].w / 2, x1 = q.x - boxes[b].w / 2, xm = x0 + Math.min(28, (x1 - x0) / 2);
      pts = [{ x: x0, y: p.y }, { x: xm, y: p.y }, { x: xm, y: q.y }, { x: x1, y: q.y }];
    } else {
      const y0 = p.y + boxes[a].h / 2, y1 = q.y - boxes[b].h / 2, ym = (y0 + y1) / 2;
      pts = [{ x: p.x, y: y0 }, { x: p.x, y: ym }, { x: q.x, y: ym }, { x: q.x, y: y1 }];
    }
    out += `<polyline points="${pts.map((t) => `${r(t.x)},${r(t.y)}`).join(" ")}" fill="none" stroke="${C.edge}" stroke-width="1.6"/>`;
  }
  boxes.forEach((b, i) => {
    const p = xy(i);
    out += drawBox(b, p.x, p.y);
  });
  const crossTotal = Math.max(0, next - 2 * gapCross);
  return LR ? { svg: out, w: acc - gapMain, h: crossTotal } : { svg: out, w: crossTotal, h: acc - gapMain };
}

// ---------- 循環(cycle) ----------
// 書き方: 1 行に 1 段階。順に回って最初に戻る。「中心: 言葉」の行があれば、輪の真ん中に書く
function cycle(spec: DiagramSpec, m: Measure): Body {
  let center = "";
  const steps: string[] = [];
  for (const raw of spec.text.split("\n")) {
    const l = raw.trim().replace(/^[-*・]\s+/, "").replace(/^\d+[.)．]\s*/, "");
    if (!l || l.startsWith("#")) continue;
    const c = /^(中心|center)\s*[:：]\s*(.+)$/i.exec(l);
    if (c) center = c[2];
    else steps.push(l);
  }
  const boxes = steps.map((s, i) => box("n" + i, s, m, 170));
  const n = Math.max(boxes.length, 1);
  const maxW = Math.max(80, ...boxes.map((b) => b.w)), maxH = Math.max(40, ...boxes.map((b) => b.h));
  const R = Math.max(110, (n * (Math.max(maxW, maxH) + 34)) / (2 * Math.PI));
  const cx = R + maxW / 2, cy = R + maxH / 2;
  const at = (i: number) => ({ x: cx + R * Math.sin((2 * Math.PI * i) / n), y: cy - R * Math.cos((2 * Math.PI * i) / n) });
  let out = "";
  if (n > 1)
    for (let i = 0; i < n; i++) {
      // 箱の外側から次の箱の外側まで、輪に沿った弧
      const gap = (Math.max(boxes[i].w, boxes[i].h) / 2 + 10) / R;
      const gap2 = (Math.max(boxes[(i + 1) % n].w, boxes[(i + 1) % n].h) / 2 + 12) / R;
      const a0 = (2 * Math.PI * i) / n + Math.min(gap, Math.PI / n - 0.05), a1 = (2 * Math.PI * (i + 1)) / n - Math.min(gap2, Math.PI / n - 0.05);
      const p0 = { x: cx + R * Math.sin(a0), y: cy - R * Math.cos(a0) }, p1 = { x: cx + R * Math.sin(a1), y: cy - R * Math.cos(a1) };
      out += `<path d="M${r(p0.x)},${r(p0.y)} A${r(R)},${r(R)} 0 0 1 ${r(p1.x)},${r(p1.y)}" fill="none" stroke="${C.edge}" stroke-width="1.8" marker-end="url(#ah)"/>`;
    }
  if (center) {
    const lines = wrap(center, R * 1.1, 18, m);
    out += textBlock(lines, cx, cy - (lines.length * 18 * LH) / 2, 18, { bold: true, color: C.sub });
  }
  boxes.forEach((b, i) => {
    const p = at(i);
    out += drawBox(b, p.x, p.y);
  });
  return { svg: out, w: cx * 2, h: cy * 2 };
}

// ---------- 比較・表(table) ----------
// 書き方: 「|」で区切った行。1 行目が見出し。「|---|」の行は無視
export function parseTable(text: string): string[][] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !/^\|?\s*:?-{2,}/.test(l))
    .map((l) => l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
}

function table(spec: DiagramSpec, m: Measure): Body {
  const rows = parseTable(spec.text);
  const nc = Math.max(1, ...rows.map((x) => x.length));
  const maxCol = nc <= 2 ? 320 : nc <= 4 ? 220 : 160;
  const cells = rows.map((row, ri) => Array.from({ length: nc }, (_, ci) => wrap(row[ci] ?? "", maxCol, FS, m)).map((ls) => ({ ls, head: ri === 0 })));
  const colW = Array.from({ length: nc }, (_, ci) => Math.max(48, ...cells.map((row) => Math.max(...row[ci].ls.map((l) => m(l, FS))))) + 24);
  const rowH = cells.map((row) => Math.max(...row.map((c) => c.ls.length)) * FS * LH + 18);
  const W = colW.reduce((a, b) => a + b, 0), H = rowH.reduce((a, b) => a + b, 0);
  let out = "", y = 0;
  cells.forEach((row, ri) => {
    let x = 0;
    if (ri === 0) out += `<rect x="0" y="0" width="${r(W)}" height="${r(rowH[0])}" fill="${C.head}"/>`;
    else if (ri % 2 === 0) out += `<rect x="0" y="${r(y)}" width="${r(W)}" height="${r(rowH[ri])}" fill="#f6f8fb"/>`;
    row.forEach((c, ci) => {
      const left = ci === 0 && ri > 0;
      out += textBlock(c.ls, left ? x + 12 : x + colW[ci] / 2, y + 9, FS, { bold: c.head || (ci === 0 && nc > 1), anchor: left ? "start" : "middle" });
      x += colW[ci];
    });
    y += rowH[ri];
    out += `<line x1="0" y1="${r(y)}" x2="${r(W)}" y2="${r(y)}" stroke="#c5d0db" stroke-width="1"/>`;
  });
  let x = 0;
  for (let ci = 0; ci < nc - 1; ci++) {
    x += colW[ci];
    out += `<line x1="${r(x)}" y1="0" x2="${r(x)}" y2="${r(H)}" stroke="#c5d0db" stroke-width="1"/>`;
  }
  out += `<rect x="0" y="0" width="${r(W)}" height="${r(H)}" fill="none" stroke="${C.boxLine}" stroke-width="1.5" rx="2"/>`;
  return { svg: out, w: W, h: H };
}

// ---------- 重なり(venn) ----------
// 書き方: 「A: 要素, 要素」で集合(2 つか 3 つ)、「A&B: 要素」で重なり、「A&B&C: 要素」で 3 つ全部の重なり
function venn(spec: DiagramSpec, m: Measure): Body {
  const sets: string[] = [];
  const items = new Map<string, string[]>();
  for (const raw of spec.text.split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const mm = /^([^:：]+)[:：]\s*(.*)$/.exec(l);
    const key = (mm ? mm[1] : l).split("&").map((s) => s.trim()).filter(Boolean);
    for (const k of key) if (!sets.includes(k)) sets.push(k);
    const list = mm ? mm[2].split(/[,、，]/).map((s) => s.trim()).filter(Boolean) : [];
    const id = key.slice().sort((a, b) => sets.indexOf(a) - sets.indexOf(b)).join("&");
    items.set(id, [...(items.get(id) ?? []), ...list]);
  }
  const S = sets.slice(0, 3);
  const R = 150;
  const centers =
    S.length === 3
      ? [{ x: R + 10, y: R + 40 }, { x: R * 2.15 + 10, y: R + 40 }, { x: R * 1.575 + 10, y: R * 1.95 + 40 }]
      : [{ x: R + 10, y: R + 40 }, { x: R * 2.25 + 10, y: R + 40 }];
  const W = (S.length === 3 ? R * 3.15 : R * 3.25) + 20, H = S.length === 3 ? R * 2.95 + 50 : R * 2 + 60;
  let out = "";
  S.forEach((s, i) => {
    const c = centers[i];
    out += `<circle cx="${r(c.x)}" cy="${r(c.y)}" r="${R}" fill="${C.accent[i]}" fill-opacity="0.16" stroke="${C.accent[i]}" stroke-width="2"/>`;
    const ly = S.length === 3 && i === 2 ? c.y + R + 24 : c.y - R - 12;
    out += textBlock([s], c.x, ly - 16, 17, { bold: true, color: C.accent[i] });
  });
  // 各領域の、文字を置く中心
  const regionCenter = (keys: string[]): { x: number; y: number } => {
    const idx = keys.map((k) => S.indexOf(k)).filter((i) => i >= 0);
    if (!idx.length) return { x: W / 2, y: H - 20 };
    const avg = (f: (p: { x: number; y: number }) => number) => idx.reduce((a, i) => a + f(centers[i]), 0) / idx.length;
    const all = { x: centers.slice(0, S.length).reduce((a, p) => a + p.x, 0) / S.length, y: centers.slice(0, S.length).reduce((a, p) => a + p.y, 0) / S.length };
    const p = { x: avg((q) => q.x), y: avg((q) => q.y) };
    if (idx.length === S.length) return all;
    // 自分だけの部分・2 つの重なりは、全体の中心から外へずらす
    const k = idx.length === 1 ? 0.55 : S.length === 3 ? 0.5 : 0;
    return { x: p.x + (p.x - all.x) * k, y: p.y + (p.y - all.y) * k };
  };
  for (const [id, list] of items) {
    if (!list.length) continue;
    const c = regionCenter(id.split("&"));
    const lines = list.flatMap((t) => wrap(t, id.includes("&") ? 90 : 120, 14, m));
    out += textBlock(lines, c.x, c.y - (lines.length * 14 * LH) / 2, 14);
  }
  return { svg: out, w: W, h: H };
}

// ---------- 量(bars) ----------
// 書き方: 「ラベル: 数」1 行に 1 本。単位を数の後ろに書いてよい(例「睡眠: 7.5 時間」)
function bars(spec: DiagramSpec, m: Measure): Body {
  const rows: { label: string; v: number; unit: string }[] = [];
  for (const raw of spec.text.split("\n")) {
    const mm = /^\s*([^:：]+)[:：]\s*(-?[\d.,]+)\s*(.*)$/.exec(raw);
    if (mm) rows.push({ label: mm[1].trim(), v: Number(mm[2].replace(/,/g, "")), unit: mm[3].trim() });
  }
  const lw = Math.max(40, ...rows.map((x) => m(x.label, FS))) + 14;
  const max = Math.max(1e-9, ...rows.map((x) => Math.abs(x.v)));
  const BW = 360, rowH = 34;
  let out = "";
  rows.forEach((x, i) => {
    const y = i * rowH;
    const w = (Math.abs(x.v) / max) * BW;
    out += textBlock([x.label], lw - 10, y + 6, FS, { anchor: "start" }).replace('text-anchor="start"', 'text-anchor="end"');
    out += `<rect x="${r(lw)}" y="${r(y + 6)}" width="${r(Math.max(2, w))}" height="${rowH - 12}" rx="3" fill="${C.accent[0]}"/>`;
    out += textBlock([`${x.v}${x.unit ? " " + x.unit : ""}`], lw + w + 8, y + 7, 14, { anchor: "start", color: C.sub });
  });
  const vw = Math.max(0, ...rows.map((x) => m(`${x.v} ${x.unit}`, 14)));
  return { svg: out, w: lw + BW + vw + 16, h: rows.length * rowH };
}
