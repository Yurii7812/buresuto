// 整理(2026-11-30 修正19。利用者「整理の仕方がクソ」→ 試し場 https://claude.ai/artifact/K38gc2Lk1tGWdgqsyndrxE で「いいかんじ」)。
// 隙間をまんべんなくそろえつつ、少しばらつきを残す。次のことを同時に少しずつ直す:
// - つながっている物は寄せ、つながっていない物は均等に離す(縦は詰まりにくく)
// - 1 つのノードから出る線の向きを散らす(線どうしが同じ向きで重なると、どれがどれか分からない)
// - 線どうしが同じ向きで近いなら離す。交わるなら浅い角度でなく、立てて交差させる
// - 線が文字の上を通らない。文字どうしは重ならない
// 動かすのは movable だけ。fixed(選んでいない物・バックリンクのときのボードの物)は動かさず、よけるだけ。
import { rectsOverlap, segHitsRect, separateRect, type Rect } from "./placement";

export interface TidyItem {
  id: string;
  r: Rect;
}
export interface TidyLabel {
  from: string;
  to: string;
  w: number;
  h: number;
  at?: number;
}
export interface TidyOptions {
  /** 線でつながっている物どうしの隙間(px) */
  gap: number;
  /** つながっていない物どうしの隙間(px。2026-11-30 修正20 利用者「別に指定したい」) */
  freeGap: number;
  /** ばらつき(0〜1)。組ごとに隙間を ±この割合ずらす */
  jitter: number;
  /** ばらつきの出方を変える数 */
  seed: number;
  iterations?: number;
  labels?: TidyLabel[];
  /** false = つながりから形を作らず、今の並びから直す(バックリンクの札など。初めの置き場所を決めてあるとき) */
  structure?: boolean;
  /** false = 木の形(放射状)を試さない(比べるときの内部用) */
  tree?: boolean;
}
export const TIDY_DEFAULTS: TidyOptions = { gap: 34, freeGap: 34, jitter: 0.3, seed: 1 };

type Box = { id: string; x: number; y: number; w: number; h: number };
type P2 = { x: number; y: number };

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}
const C = (n: Box): P2 => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
/** 枠と枠の隙間。重なっていれば負(浅い方の重なり)と、その向き */
function rectGap(a: Box, b: Box): { d: number; ax: "x" | "y" | null; gx: number; gy: number } {
  const dx = Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) - (a.w + b.w) / 2;
  const dy = Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) - (a.h + b.h) / 2;
  if (dx < 0 && dy < 0) return { d: Math.max(dx, dy), ax: dx > dy ? "x" : "y", gx: 0, gy: 0 };
  const gx = Math.max(0, dx), gy = Math.max(0, dy);
  return { d: Math.hypot(gx, gy), ax: null, gx, gy };
}
/** 線の端は枠の縁で切る(画面の線と同じ) */
function clip(A: Box, B: Box): P2 {
  const a = C(A), b = C(B), dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.min((A.w / 2 + CLIP_PAD) / Math.max(1e-6, Math.abs(dx)), (A.h / 2 + CLIP_PAD) / Math.max(1e-6, Math.abs(dy)), 1);
  return { x: a.x + dx * t, y: a.y + dy * t };
}
const edgeKey = (a: string, b: string) => a < b ? a + "|" + b : b + "|" + a;
const labelAt = (l: TidyLabel) => Math.min(0.85, Math.max(0.15, l.at ?? 0.5));
const LABEL_PAD = 12;
const CLIP_PAD = 4;

export function estimateTidyLabel(from: string, to: string, label: string, size = 15, at?: number): TidyLabel {
  // 漢字・かなは 1em、英数字はおよそ 0.6em。画面に見えているときは実測値を使う。
  const width = Array.from(label).reduce((sum, ch) => sum + (/^[\x00-\x7f]$/.test(ch) ? 0.62 : 1), 0);
  return { from, to, w: width * size + 14, h: size * 1.2 + 6, at };
}

/** この向きでラベルと両端の物が重ならない最小の中心間距離 */
function labelDistance(a: Box, b: Box, label: TidyLabel, ux: number, uy: number): number {
  const radius = (w: number, h: number) => Math.min(w / Math.abs(ux), h / Math.abs(uy));
  const ca = radius(a.w / 2 + CLIP_PAD, a.h / 2 + CLIP_PAD);
  const cb = radius(b.w / 2 + CLIP_PAD, b.h / 2 + CLIP_PAD);
  const extentA = radius((a.w + label.w) / 2 + LABEL_PAD, (a.h + label.h) / 2 + LABEL_PAD);
  const extentB = radius((b.w + label.w) / 2 + LABEL_PAD, (b.h + label.h) / 2 + LABEL_PAD);
  const at = labelAt(label);
  return ca + cb + Math.max(0, (extentA - ca) / at, (extentB - cb) / (1 - at));
}

function labelBox(a: Box, b: Box, l: TidyLabel): Box {
  const p = clip(a, b), q = clip(b, a), t = labelAt(l);
  return { id: edgeKey(l.from, l.to), x: p.x + (q.x - p.x) * t - l.w / 2, y: p.y + (q.y - p.y) * t - l.h / 2, w: l.w, h: l.h };
}

function collisionPush(a: Box, b: Box): P2 | undefined {
  const A = C(a), B = C(b);
  const dx = A.x - B.x, dy = A.y - B.y;
  const x = (a.w + b.w) / 2 + 6 - Math.abs(dx);
  const y = (a.h + b.h) / 2 + 6 - Math.abs(dy);
  if (x <= 0 || y <= 0) return undefined;
  return x < y
    ? { x: (Math.sign(dx) || 1) * Math.min(32, x), y: 0 }
    : { x: 0, y: (Math.sign(dy) || 1) * Math.min(32, y) };
}

/** 丸めたあと、まだ重なる物だけを空いている最も近い側へ出す。固定物は動かさない。 */
function finishPositions(movable: Box[], fixed: Box[], positions: Map<string, P2>): Map<string, P2> {
  const rounded = movable.map((box) => {
    const pos = positions.get(box.id) ?? box;
    return { ...box, x: Math.round(pos.x), y: Math.round(pos.y) };
  });
  const obstacles = [...fixed, ...rounded];
  for (const box of rounded) {
    const others = obstacles.filter((other) => other !== box);
    if (!others.some((other) => rectsOverlap(box, other))) continue;
    const { x, y } = separateRect(box, others, 2);
    box.x = x;
    box.y = y;
  }
  return new Map(rounded.map(({ id, x, y }) => [id, { x, y }]));
}

function segInter(p: P2, q: P2, r: P2, s: P2): boolean {
  const d = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / d;
  const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / d;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}
function ptSeg(c: P2, p: P2, q: P2): { d: number; x: number; y: number; t: number } {
  const dx = q.x - p.x, dy = q.y - p.y, L = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / L));
  const x = p.x + t * dx, y = p.y + t * dy;
  return { d: Math.hypot(c.x - x, c.y - y), x, y, t };
}
function hitsBox(p: P2, q: P2, r: Box, m: number): boolean {
  return segHitsRect(p.x, p.y, q.x, q.y, r, m);
}
const ang = (p: P2, q: P2) => Math.atan2(q.y - p.y, q.x - p.x);
/** 2 本の線の向きの違い(0〜90°をラジアンで) */
const angDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
};

const CROSS = 25; // 交わっている線どうしを離す強さ
const THRU = 0.5; // 線の上の文字を離す強さ
const VERT = 1.8; // 縦は離れて感じる(縦に詰まらせない)
const ANCHOR = 0.05; // 最初の形へ戻す強さ
const HUB = 6; // 線がこれ以上の物は、つながっている物が全員まわりに並べる長さで(× 0.65)
const DENSE = 0.55; // 三角形が多い所に足す余白は、箱の幅でなく隙間の設定に比例させる
const CROSS_PASSES = true; // 交差を減らす仕上げ
const INFLATE = 1.0; // 詰まった所を広げるときの余白(つながっていない物の隙間 × この割合)

/**
 * 最初の形(2026-11-30 作り直し 2): ストレス最小化(Graphviz の neato と同じ考え)。
 * 線でたどった近さ(線の長さの和)を、画面の上の距離にする。網の目のようにつながったボードでも、木とみなさないので
 * 余った線が画面を横切らない。出発点は今の並び(左上の物は左上のまま、向きが残る)。
 * 選んでいない物(fixed)も、動かない目印として形に入れる(一部だけ選んで整理したとき、選ばなかった物への線が
 * 画面を横切らないように。2026-11-30 利用者「こっちは変わんない」)。
 * かたまり(線でつながった物の集まり)ごとに解き、動かない物を含まないかたまりは、重ならないように離す。
 */
function stressSeed(movable: Box[], fixed: Box[], E: [string, string][], gap: number, freeGap: number, jitter: number, seed: number): Map<string, P2> {
  const nodes = [...movable, ...fixed];
  const nm = movable.length, n = nodes.length;
  const isMov = (i: number) => i < nm;
  const idx = new Map(nodes.map((b, i) => [b.id, i]));
  // 線の長さ: 2 つの物の大きさ(横に長い文字は横に半分だけ数える) + 隙間
  const edgeLen = (a: Box, b: Box, g = gap) => (a.w + b.w) / 4 + (a.h + b.h) / 2 + g * 1.4;
  const nb: number[][] = nodes.map(() => []);
  const pairs: [number, number, string][] = [];
  for (const [a, b] of E) {
    const i = idx.get(a), j = idx.get(b);
    if (i === undefined || j === undefined || i === j || (!isMov(i) && !isMov(j))) continue;
    nb[i].push(j);
    nb[j].push(i);
    pairs.push([i, j, a + b]);
  }
  // 線の多い物(子が多い真ん中など)は、つながっている物が全員まわりに並べるだけの長さにする
  const ring = nb.map((ns) => (ns.length < HUB ? 0 : (ns.reduce((t, k) => t + nodes[k].w * 0.55 + nodes[k].h + freeGap * 0.7, 0) / (Math.PI * 2)) * 0.65));
  const adj: { j: number; L: number }[][] = nodes.map(() => []);
  for (const [i, j, key] of pairs) {
    // 込み入った集まり(線の両端に、同じ物がつながっている = 三角形が多い所)ほど線を長く。
    // 互いにつながり合った物が、全員同じ距離に固まらないように(2026-11-30 利用者「密集しすぎ」)
    const common = nb[i].filter((k) => nb[j].includes(k)).length;
    const extra = DENSE * Math.sqrt(common) * gap;
    const L = Math.max(edgeLen(nodes[i], nodes[j]) + extra, ring[i], ring[j]) * (1 + jitter * 0.3 * (hash(key + seed) * 2 - 1));
    adj[i].push({ j, L });
    adj[j].push({ j: i, L });
  }
  // かたまり(動く物を含むものだけ)
  const comp = new Array<number>(n).fill(-1);
  const comps: number[][] = [];
  for (let s0 = 0; s0 < nm; s0++) {
    if (comp[s0] >= 0) continue;
    const c: number[] = [], q = [s0];
    comp[s0] = comps.length;
    while (q.length) {
      const v = q.pop()!;
      c.push(v);
      for (const { j } of adj[v]) if (comp[j] < 0) (comp[j] = comps.length, q.push(j));
    }
    comps.push(c);
  }
  const X = nodes.map((b) => C(b).x), Y = nodes.map((b) => C(b).y);
  const anchored = comps.map((c) => c.some((v) => !isMov(v)));
  for (const [ci, c] of comps.entries()) {
    if (c.length < 2) continue;
    const m = c.length, local = new Map(c.map((v, k) => [v, k]));
    // 線でたどった近さ(ダイクストラ)
    const D: Float64Array[] = c.map(() => new Float64Array(m).fill(Infinity));
    for (let k = 0; k < m; k++) {
      const d = D[k];
      d[k] = 0;
      const done = new Uint8Array(m);
      for (;;) {
        let u = -1, best = Infinity;
        for (let t = 0; t < m; t++) if (!done[t] && d[t] < best) (best = d[t], (u = t));
        if (u < 0) break;
        done[u] = 1;
        for (const { j, L } of adj[c[u]]) {
          const t = local.get(j)!;
          if (d[u] + L < d[t]) d[t] = d[u] + L;
        }
      }
    }
    const cx = c.reduce((t, v) => t + X[v], 0) / m, cy = c.reduce((t, v) => t + Y[v], 0) / m;
    // 動かない物がないかたまりは、今の並びを線の長さにだいたい合う大きさにしてから始める(向きは残る)
    let scale = 1;
    if (!anchored[ci]) {
      let sumNow = 0, cnt = 0;
      for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) (sumNow += Math.hypot(X[c[a]] - X[c[b]], Y[c[a]] - Y[c[b]]) / D[a][b], cnt++);
      scale = sumNow > 0 ? cnt / sumNow : 1;
    }
    const x = c.map((v) => (isMov(v) ? cx + (X[v] - cx) * scale + (hash("x" + v + seed) - 0.5) : X[v]));
    const y = c.map((v) => (isMov(v) ? cy + (Y[v] - cy) * scale + (hash("y" + v + seed) - 0.5) : Y[v]));
    // ストレス最小化(SMACOF の 1 点ずつの更新)。動く物だけを動かす
    for (let it = 0; it < 200; it++) {
      for (let a = 0; a < m; a++) {
        if (!isMov(c[a])) continue;
        let nx = 0, ny = 0, ws = 0;
        for (let b = 0; b < m; b++) {
          if (a === b) continue;
          const d = D[a][b], w = 1 / (d * d);
          const dx = x[a] - x[b], dy = y[a] - y[b], L = Math.hypot(dx, dy) || 1e-3;
          nx += w * (x[b] + (d * dx) / L);
          ny += w * (y[b] + (d * dy) / L);
          ws += w;
        }
        x[a] = nx / ws;
        y[a] = ny / ws;
      }
    }
    if (anchored[ci]) c.forEach((v, k) => isMov(v) && ((X[v] = x[k]), (Y[v] = y[k])));
    else {
      // 真ん中は今の場所のまま
      const nx0 = x.reduce((t, v) => t + v, 0) / m, ny0 = y.reduce((t, v) => t + v, 0) / m;
      c.forEach((v, k) => ((X[v] = x[k] - nx0 + cx), (Y[v] = y[k] - ny0 + cy)));
    }
  }
  // 詰まった所を広げる: 文字の箱を余白つきで考えて、重なりを外す(Graphviz の overlap removal と同じ考え)。
  // 動く物どうしは半分ずつ、動かない物とは動く物だけが離れる
  const mx = freeGap * INFLATE, my = freeGap * INFLATE * 0.75 + 6;
  for (let pass = 0; pass < 300; pass++) {
    let moved = false;
    for (let a = 0; a < nm; a++)
      for (let b = a + 1; b < n; b++) {
        const A = nodes[a], B = nodes[b];
        const linked = nb[a].includes(b);
        const sx = linked ? gap : mx, sy = linked ? gap * 0.75 + 6 : my;
        const ox = (A.w + B.w) / 2 + sx - Math.abs(X[a] - X[b]), oy = (A.h + B.h) / 2 + sy - Math.abs(Y[a] - Y[b]);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const sa = isMov(b) ? 0.5 : 1, sb = isMov(b) ? 0.5 : 0;
        if (ox / (A.w + B.w) < (oy / (A.h + B.h)) * VERT) {
          const s = (X[a] >= X[b] ? 1 : -1) * (ox + 1);
          X[a] += s * sa; X[b] -= s * sb;
        } else {
          const s = (Y[a] >= Y[b] ? 1 : -1) * (oy + 1);
          Y[a] += s * sa; Y[b] -= s * sb;
        }
      }
    if (!moved) break;
  }
  // 動かない物を含まないかたまりどうしが重なっていたら、小さい方を離す
  const free = comps.map((_, k) => k).filter((k) => !anchored[k]);
  const bb = new Map(free.map((k) => {
    const c = comps[k];
    return [k, {
      x0: Math.min(...c.map((v) => X[v] - nodes[v].w / 2)), x1: Math.max(...c.map((v) => X[v] + nodes[v].w / 2)),
      y0: Math.min(...c.map((v) => Y[v] - nodes[v].h / 2)), y1: Math.max(...c.map((v) => Y[v] + nodes[v].h / 2)),
    }];
  }));
  const order = free.sort((a, b) => comps[b].length - comps[a].length);
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let ai = 0; ai < order.length; ai++)
      for (let bi = ai + 1; bi < order.length; bi++) {
        const A = bb.get(order[ai])!, B = bb.get(order[bi])!, k = order[bi]; // B(小さい方)を動かす
        const ox = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) + freeGap, oy = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0) + freeGap;
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const bcx = (B.x0 + B.x1) / 2 - (A.x0 + A.x1) / 2, bcy = (B.y0 + B.y1) / 2 - (A.y0 + A.y1) / 2;
        let dx = 0, dy = 0;
        if (ox < oy) dx = (bcx >= 0 ? 1 : -1) * ox;
        else dy = (bcy >= 0 ? 1 : -1) * oy;
        for (const v of comps[k]) (X[v] += dx, (Y[v] += dy));
        (B.x0 += dx), (B.x1 += dx), (B.y0 += dy), (B.y1 += dy);
      }
    if (!moved) break;
  }
  return new Map(movable.map((b, i) => [b.id, { x: X[i] - b.w / 2, y: Y[i] - b.h / 2 }]));
}

/** 交差を減らす(上の説明)。P の動く物の左上を直す */
function reduceCrossings(P: Map<string, Box>, movIds: string[], allIds: string[], E: [string, string][], gap: number, freeGap: number, labels: TidyLabel[]): void {
  const mov = new Set(movIds);
  const inc = new Map<string, number[]>(allIds.map((id) => [id, []]));
  E.forEach(([a, b], k) => (inc.get(a)?.push(k), inc.get(b)?.push(k)));
  const nbr = new Map<string, string[]>(allIds.map((id) => [id, []]));
  for (const [a, b] of E) (nbr.get(a)?.push(b), nbr.get(b)?.push(a));
  const seg = (k: number): [P2, P2] => {
    const A = P.get(E[k][0])!, B = P.get(E[k][1])!;
    return [clip(A, B), clip(B, A)];
  };
  const mx = Math.max(10, freeGap * 0.6), my = Math.max(10, freeGap * 0.45);
  // 物 ids のまわりの悪さ: その物の線の交差(浅いほど重く) + 線が文字の上 + 重なり
  const cost = (ids: string[]): number => {
    let c = 0;
    const mine = new Set(ids.flatMap((id) => inc.get(id)!));
    for (const k of mine) {
      const [p, q] = seg(k);
      const [a, b] = E[k];
      for (let j = 0; j < E.length; j++) {
        if (j === k || (mine.has(j) && j < k)) continue;
        const [c2, d2] = E[j];
        if (a === c2 || a === d2 || b === c2 || b === d2) continue;
        const [r, t] = seg(j);
        if (segInter(p, q, r, t)) c += 10 + (angDiff(ang(p, q), ang(r, t)) < 0.52 ? 6 : 0);
      }
      for (const id of allIds) if (id !== a && id !== b && hitsBox(p, q, P.get(id)!, 3)) c += 14;
    }
    for (const id of ids) {
      const A = P.get(id)!;
      for (const o of allIds) {
        if (o === id || (ids.includes(o) && o < id)) continue;
        const B = P.get(o)!;
        const ox = (A.w + B.w) / 2 + mx - Math.abs(C(A).x - C(B).x), oy = (A.h + B.h) / 2 + my - Math.abs(C(A).y - C(B).y);
        if (ox > 0 && oy > 0) c += 30 + Math.min(ox, oy) * 0.5;
      }
      // 線の長さが大きく伸びすぎないように、少しだけ
      for (const k of inc.get(id)!) {
        const o = E[k][0] === id ? E[k][1] : E[k][0];
        c += rectGap(A, P.get(o)!).d * 0.004;
      }
    }
    const labelRects = labels.map((l) => ({ l, r: labelBox(P.get(l.from)!, P.get(l.to)!, l) }));
    const moving = ({ l }: (typeof labelRects)[number]) => ids.includes(l.from) || ids.includes(l.to);
    for (const [i, label] of labelRects.entries()) {
      const moves = moving(label);
      for (const id of moves ? allIds : ids) {
        if (rectsOverlap(label.r, P.get(id)!, 5)) c += 14;
      }
      for (const other of labelRects.slice(i + 1)) {
        if ((moves || moving(other)) && rectsOverlap(label.r, other.r, 5)) c += 18;
      }
    }
    return c;
  };
  const crossingNodes = (): string[] => {
    const hit = new Set<string>();
    for (let i = 0; i < E.length; i++)
      for (let j = i + 1; j < E.length; j++) {
        const [a, b] = E[i], [c2, d2] = E[j];
        if (a === c2 || a === d2 || b === c2 || b === d2) continue;
        const [p, q] = seg(i), [r, t] = seg(j);
        if (segInter(p, q, r, t)) for (const id of [a, b, c2, d2]) if (mov.has(id)) hit.add(id);
      }
    return [...hit];
  };
  const place = (id: string, cx: number, cy: number) => {
    const B = P.get(id)!;
    B.x = cx - B.w / 2;
    B.y = cy - B.h / 2;
  };
  // 回数で止める(時間で止めると、パソコンの込み具合で結果が変わる)
  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    for (const v of crossingNodes()) {
      const V = P.get(v)!, cv = C(V);
      let bestGain = 0.5, bestDo: (() => void) | null = null;
      // 1. 近くの動く物と入れ替える
      for (const u of movIds) {
        if (u === v) continue;
        const U = P.get(u)!, cu = C(U);
        if (Math.hypot(cu.x - cv.x, cu.y - cv.y) > 420) continue;
        const before = cost([v, u]);
        place(v, cu.x, cu.y);
        place(u, cv.x, cv.y);
        const gain = before - cost([v, u]);
        place(v, cv.x, cv.y);
        place(u, cu.x, cu.y);
        if (gain > bestGain) (bestGain = gain, (bestDo = () => (place(v, cu.x, cu.y), place(u, cv.x, cv.y))));
      }
      // 2. つながっている物の真ん中のまわりへ移す
      const ns = nbr.get(v)!.map((o) => C(P.get(o)!));
      if (ns.length) {
        const bx = ns.reduce((t, p) => t + p.x, 0) / ns.length, by = ns.reduce((t, p) => t + p.y, 0) / ns.length;
        // 移す先は、今つながっている物との距離くらい(隙間のつまみで縮めない。集まりを縮めないように)
        const r = Math.max((V.w + V.h) / 2 + gap * 1.6, ns.reduce((t, p) => t + Math.hypot(p.x - cv.x, p.y - cv.y), 0) / ns.length);
        const base = cost([v]);
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          for (const rr of [r * 0.85, r * 1.15]) {
            const nx = bx + Math.cos(a) * rr, ny = by + Math.sin(a) * rr * 0.7;
            place(v, nx, ny);
            const gain = base - cost([v]);
            if (gain > bestGain) (bestGain = gain, (bestDo = () => place(v, nx, ny)));
          }
        }
        place(v, cv.x, cv.y);
      }
      if (bestDo) {
        bestDo();
        improved = true;
      }
    }
    if (!improved) break;
  }
}

/**
 * 木の形(2026-12-02 利用者「数珠の周辺知識を参考にして整理機能を作って」「放射状にはなっていてほしい」)。
 * 線のつながりがほぼ木(輪がほとんどない)なら、力で押し合わせずに、真ん中(線でたどって一番多くに届く物)のまわりに
 * 放射状に並べる。枝ごとに扇形を分け、子は親の扇の中の外側へ。扇が重ならないので線は交わらない。
 * 真ん中は今の場所のまま。かたまりどうし・選ばなかった物とは、重ならないように離す。
 * 当てはまらない(網の目・選ばなかった物とつながっている・つながりが 1 本もない)ときは null。
 */
function treeLayout(movable: Box[], fixed: Box[], links: [string, string][], o: { gap: number; freeGap: number; jitter: number; seed: number; labels: Map<string, TidyLabel> }): Map<string, P2> | null {
  const B = new Map(movable.map((b) => [b.id, b]));
  const fixedIds = new Set(fixed.map((b) => b.id));
  const out = new Map<string, string[]>(movable.map((b) => [b.id, []]));
  const und = new Map<string, Set<string>>(movable.map((b) => [b.id, new Set()]));
  for (const [a, b] of links) {
    if (a === b) continue;
    const ia = B.has(a), ib = B.has(b);
    if (ia && ib) {
      if (und.get(a)!.has(b)) continue;
      out.get(a)!.push(b);
      und.get(a)!.add(b);
      und.get(b)!.add(a);
    } else if ((ia && fixedIds.has(b)) || (ib && fixedIds.has(a))) return null;
  }
  // かたまり
  const comps: string[][] = [];
  const seen = new Set<string>();
  for (const b of movable) {
    if (seen.has(b.id)) continue;
    const c: string[] = [], q = [b.id];
    seen.add(b.id);
    while (q.length) {
      const v = q.pop()!;
      c.push(v);
      for (const t of und.get(v)!) if (!seen.has(t)) (seen.add(t), q.push(t));
    }
    comps.push(c);
  }
  if (!comps.some((c) => c.length >= 2)) return null;
  for (const c of comps) {
    const e = c.reduce((t, v) => t + und.get(v)!.size, 0) / 2;
    if (e - (c.length - 1) > Math.max(2, Math.floor(c.length * 0.25))) return null; // 網の目は今までの整理で
  }
  const cen = (id: string) => C(B.get(id)!);
  const jit = (k: string, amt: number) => 1 + o.jitter * amt * (hash(o.seed + "|" + k) * 2 - 1);
  const G = Math.max(16, o.gap * 0.8); // 輪に沿った隙間
  const HG = Math.max(30, 24 + o.gap * 1.2); // 親と子の間
  const X = new Map<string, number>(), Y = new Map<string, number>(); // 左上
  for (const c of comps) {
    if (c.length === 1) {
      const b = B.get(c[0])!;
      X.set(b.id, b.x);
      Y.set(b.id, b.y);
      continue;
    }
    // 真ん中: 線の向きでたどって一番多くに届く物(同じなら線の多い物、今のかたまりの真ん中に近い物)
    const reach = (s: string) => {
      const vis = new Set([s]), q = [s];
      while (q.length) for (const t of out.get(q.pop()!)!) if (!vis.has(t)) (vis.add(t), q.push(t));
      return vis.size;
    };
    const mx = c.reduce((t, v) => t + cen(v).x, 0) / c.length, my = c.reduce((t, v) => t + cen(v).y, 0) / c.length;
    const score = new Map(c.map((v) => [v, reach(v) * 1e6 + und.get(v)!.size * 1e3 - Math.min(999, Math.hypot(cen(v).x - mx, cen(v).y - my) / 10)]));
    const root = [...c].sort((a, b) => score.get(b)! - score.get(a)! || (a < b ? -1 : 1))[0];
    // 木(線でたどって近い順)
    const ch = new Map<string, string[]>(c.map((v) => [v, []]));
    const vis = new Set([root]);
    let layer = [root];
    while (layer.length) {
      const next: string[] = [];
      for (const v of layer)
        for (const t of [...und.get(v)!].sort((a, b) => cen(a).y - cen(b).y || (a < b ? -1 : 1)))
          if (!vis.has(t)) (vis.add(t), ch.get(v)!.push(t), next.push(t));
      layer = next;
    }
    // 放射状(2026-12-02 利用者「並べ方は放射状にはなっていてほしい」)。風船の形(balloon tree):
    // 枝を丸ごと円で囲み(下の枝から順に大きさを決める)、子の円を親のまわりに、互いに重ならない距離で並べる。
    // 真ん中の子は一周、それより先は親の外向き(親の親から親への向き)を中心にした扇に。
    // 円どうしが重ならないので、文字は重ならず、線も交わらない
    const rc = cen(root);
    const TAU = Math.PI * 2;
    const norm = (a: number) => a - TAU * Math.round(a / TAU); // -π〜π に(atan2 より軽い)
    const ang0 = (id: string, from: P2) => Math.atan2(cen(id).y - from.y, cen(id).x - from.x);
    const FAN = Math.PI * 1.15; // 根元以外の扇の広さの上限(約 200°)
    const par = new Map<string, string>();
    for (const [v, k] of ch) for (const x of k) par.set(x, v);
    const rot = (q: P2, t: number): P2 => ({ x: q.x * Math.cos(t) - q.y * Math.sin(t), y: q.x * Math.sin(t) + q.y * Math.cos(t) });
    const ext = (n: string, t: number) => {
      const b = B.get(n)!;
      return (b.w * Math.abs(Math.cos(t)) + b.h * Math.abs(Math.sin(t))) / 2;
    };
    // 枝の形 = 枝の中の物の中心の位置(枝の元の物からの差)。まず外向きを 0° とした「見積もり」を下の枝から作り、
    // 本番は上から、実際の向きで作り直す(文字の箱は回らないので、回しただけの形はずれる)
    type Shape = { m: Map<string, P2>; base: number }; // base = この形を作ったときの外向き
    const est = new Map<string, Shape>();
    // 枝を、親から距離 d・向き t に置いたとき、親から見た角度の範囲(文字の四隅 + 隙間で)
    const span = (sh: Shape, d: number, t: number): [number, number] => {
      let lo = Infinity, hi = -Infinity;
      const ox = d * Math.cos(t), oy = d * Math.sin(t);
      for (const [v, q] of sh.m) {
        const r = rot(q, t - sh.base), b = B.get(v)!, w = b.w / 2 + G / 2, h = b.h / 2 + G / 2;
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const a = t + norm(Math.atan2(oy + r.y + sy * h, ox + r.x + sx * w) - t);
          if (a < lo) lo = a;
          if (a > hi) hi = a;
        }
      }
      return [lo, hi];
    };
    // 子を扇に詰める(t0 から角度の増える向きへ順に)。e = 全員を親からさらに遠ざける距離
    const pack = (n: string, k: string[], sh: (x: string) => Shape, t0: number, e: number, gapA = 0) => {
      const ts: number[] = [], ds: number[] = [];
      let cur = t0;
      k.forEach((x, i) => {
        if (i) cur += gapA;
        const d = ext(n, 0) + ext(x, 0) + HG * jit("d" + x, 0.2) + e;
        let t = cur;
        for (let it = 0; it < 4; it++) t += cur - span(sh(x), d, t)[0];
        // まだ前の子の範囲にかかっていれば、かからなくなるまで進める
        for (let it = 0; it < 60; it++) {
          const lo = span(sh(x), d, t)[0];
          if (lo >= cur - 1e-4) break;
          t += Math.max(0.004, cur - lo);
        }
        ts.push(t);
        ds.push(d);
        cur = span(sh(x), d, t)[1];
      });
      return { ts, ds, used: cur - t0 };
    };
    const fanOut = (n: string, k: string[], sh: (x: string) => Shape, t0: number, lim: number, gapA = 0) => {
      let lo = 0, hi = 0;
      if (pack(n, k, sh, t0, 0, gapA).used > lim) {
        hi = 40;
        while (pack(n, k, sh, t0, hi, gapA).used > lim && hi < 1e5) hi *= 1.6;
        for (let i = 0; i < 16 && hi - lo > 1; i++) {
          const m = (lo + hi) / 2;
          if (pack(n, k, sh, t0, m, gapA).used <= lim) hi = m;
          else lo = m;
        }
      }
      return pack(n, k, sh, t0, hi, gapA);
    };
    const outNow = (n: string) => (par.has(n) ? ang0(n, cen(par.get(n)!)) : 0);
    for (const n of c) {
      const o0 = outNow(n);
      ch.get(n)!.sort((a, b) => norm(ang0(a, cen(n)) - o0) - norm(ang0(b, cen(n)) - o0) || (a < b ? -1 : 1));
    }
    // 子の向きを決める(外向き out を真ん中にした扇。狭すぎる扇は少し広げる)
    // 文字の箱は回らないので、親から見た角度の幅は向きで変わる。扇は実際の向きで詰める(始まりを決め直して数回)
    const directions = (n: string, out: number, sh: (x: string) => Shape) => {
      const k = ch.get(n)!;
      let f = fanOut(n, k, sh, out, FAN), gapA = 0;
      for (let it = 0; it < 4; it++) {
        const want = Math.min(FAN, Math.max(f.used, (k.length - 1) * 0.45));
        gapA = k.length > 1 ? Math.max(0, want - f.used) / (k.length - 1) : 0;
        const t0 = out - (f.used + gapA * (k.length - 1)) / 2;
        f = fanOut(n, k, sh, t0, FAN + 1e-6, gapA);
        f = { ...f, used: f.used - gapA * (k.length - 1) };
      }
      return k.map((_, i) => ({ t: f.ts[i], d: f.ds[i] }));
    };
    const place = (n: string, out: number, sh: (x: string) => Shape): Shape => {
      const m = new Map<string, P2>([[n, { x: 0, y: 0 }]]);
      const k = ch.get(n)!;
      if (k.length) {
        const dirs = directions(n, out, sh);
        k.forEach((x, i) => {
          const { t, d } = dirs[i], s2 = sh(x), c0 = { x: d * Math.cos(t), y: d * Math.sin(t) };
          for (const [v, q] of s2.m) {
            const r = rot(q, t - s2.base);
            m.set(v, { x: c0.x + r.x, y: c0.y + r.y });
          }
        });
      }
      return { m, base: out };
    };
    const buildEst = (n: string) => {
      ch.get(n)!.forEach(buildEst);
      est.set(n, place(n, 0, (x) => est.get(x)!));
    };
    ch.get(root)!.forEach(buildEst);
    // 本番: 上から。子の向きは見積もりで決め、子の枝はその向きで作り直してから、もう一度詰め直す
    // 作り直しは回数を限る(深い鎖で、作り直しが下の段で掛け算になって終わらなくなった。2026-12-03)。
    // 限りを越えたら、作った形を回して使う(少しずれても、仕上げで重なり・線を直す)
    let rebuilds = 0;
    const REBUILDS = c.length * 6;
    const real = (n: string, out: number): Shape => {
      const k = ch.get(n)!;
      if (!k.length) return { m: new Map([[n, { x: 0, y: 0 }]]), base: out };
      const first = directions(n, out, (x) => est.get(x)!);
      const got = new Map(k.map((x, i) => [x, real(x, first[i].t)]));
      // 詰め直して向きが変わった枝は、その向きで作り直す(回すと文字の箱の向きがずれるので)
      for (let it = 0; it < 3; it++) {
        const dirs = directions(n, out, (x) => got.get(x)!);
        let again = false;
        k.forEach((x, i) => {
          if (rebuilds < REBUILDS && Math.abs(dirs[i].t - got.get(x)!.base) > 0.01) (rebuilds++, got.set(x, real(x, dirs[i].t)), (again = true));
        });
        if (!again) break;
      }
      return place(n, out, (x) => got.get(x)!);
    };
    // 真ん中: 一周に詰めて、余りは間に均等に。向きは今の並びから
    const P = new Map<string, P2>([[root, rc]]);
    {
      const k = ch.get(root)!;
      k.sort((a, b) => ang0(a, rc) - ang0(b, rc) || (a < b ? -1 : 1));
      const start = ang0(k[0], rc);
      const lay = (sh: (x: string) => Shape) => {
        let f = fanOut(root, k, sh, start, Math.PI * 2);
        for (let it = 0; it < 4; it++) {
          const pad = Math.max(0, (Math.PI * 2 - f.used) / k.length);
          const used = f.used;
          f = fanOut(root, k, sh, start, Math.PI * 2 - pad + 1e-6, pad);
          f = { ...f, used: f.used - pad * (k.length - 1) };
          if (Math.abs(f.used - used) < 1e-3) break;
        }
        return k.map((_, i) => ({ t: f.ts[i], d: f.ds[i] }));
      };
      const first = lay((x) => est.get(x)!);
      const got = new Map(k.map((x, i) => [x, real(x, first[i].t)]));
      let fin = lay((x) => got.get(x)!);
      for (let it = 0; it < 3; it++) {
        let again = false;
        k.forEach((x, i) => {
          if (rebuilds < REBUILDS && Math.abs(fin[i].t - got.get(x)!.base) > 0.01) (rebuilds++, got.set(x, real(x, fin[i].t)), (again = true));
        });
        if (!again) break;
        fin = lay((x) => got.get(x)!);
      }
      k.forEach((x, i) => {
        const { t, d } = fin[i], s2 = got.get(x)!, c0 = { x: rc.x + d * Math.cos(t), y: rc.y + d * Math.sin(t) };
        for (const [v, q] of s2.m) {
          const r = rot(q, t - s2.base);
          P.set(v, { x: c0.x + r.x, y: c0.y + r.y });
        }
      });
    }
    // 仕上げ: 重なる文字・線が上を通る文字は、深い方の枝を、その親から遠ざける向きへ少しずつ(向きは変えないので交差は増えない)
    {
      const depth = new Map<string, number>([[root, 0]]);
      const sub = new Map<string, number>();
      const walk = (n: string): number => {
        let t = 1;
        for (const x of ch.get(n)!) (depth.set(x, depth.get(n)! + 1), (t += walk(x)));
        sub.set(n, t);
        return t;
      };
      walk(root);
      const branches = new Map<string, string[]>();
      const desc = (n: string): string[] => {
        const cached = branches.get(n);
        if (cached) return cached;
        const ids = [n, ...ch.get(n)!.flatMap(desc)];
        branches.set(n, ids);
        return ids;
      };
      const push = (v: string, amt: number) => {
        const pp = P.get(par.get(v)!)!, q = P.get(v)!;
        const L = Math.hypot(q.x - pp.x, q.y - pp.y) || 1, ux = (q.x - pp.x) / L, uy = (q.y - pp.y) / L;
        for (const d of desc(v)) {
          const z = P.get(d)!;
          P.set(d, { x: z.x + ux * amt, y: z.y + uy * amt });
        }
      };
      const deeper = (a: string, b: string) => (depth.get(a)! !== depth.get(b)! ? (depth.get(a)! > depth.get(b)! ? a : b) : sub.get(a)! <= sub.get(b)! ? a : b);
      const box = (v: string): Box => ({ id: v, x: P.get(v)!.x - B.get(v)!.w / 2, y: P.get(v)!.y - B.get(v)!.h / 2, w: B.get(v)!.w, h: B.get(v)!.h });
      const edges = [...par].map(([x, pa]) => [pa, x] as [string, string]);
      const labels = [...o.labels.values()].filter((l) => P.has(l.from) && P.has(l.to));
      const labelLength = (a: string, b: string): number => {
        const l = o.labels.get(edgeKey(a, b));
        if (!l) return 0;
        const A = P.get(l.from)!, B = P.get(l.to)!;
        const dx = B.x - A.x, dy = B.y - A.y, length = Math.hypot(dx, dy);
        return length ? labelDistance(box(l.from), box(l.to), l, dx / length, dy / length) - length : 0;
      };
      for (const [a, b] of edges) {
        const shortfall = labelLength(a, b);
        if (shortfall > 0) push(b, shortfall + 2);
      }
      for (let pass = 0; pass < 60; pass++) {
        let moved = false;
        for (let i = 0; i < c.length; i++)
          for (let j = i + 1; j < c.length; j++) {
            const A = box(c[i]), Bb = box(c[j]);
            const ox = Math.min(A.x + A.w, Bb.x + Bb.w) - Math.max(A.x, Bb.x) + G / 2, oy = Math.min(A.y + A.h, Bb.y + Bb.h) - Math.max(A.y, Bb.y) + G / 2;
            if (ox <= 0 || oy <= 0) continue;
            const m = deeper(c[i], c[j]);
            if (m === root) continue;
            push(m, Math.min(ox, oy) + 2);
            moved = true;
          }
        for (const [a, b] of edges) {
          const A = box(a), Bb = box(b), s0 = clip(A, Bb), s1 = clip(Bb, A);
          for (const v of c) {
            if (v === a || v === b || !hitsBox(s0, s1, box(v), 3)) continue;
            const m = v === root ? b : deeper(v, b) === v ? v : b;
            push(m, 14);
            moved = true;
          }
        }
        if (!moved) break;
      }
      // 寄せる(2026-12-03 利用者「離れすぎでしょ？」): 真ん中の子は同じ輪に並ぶので、大きい枝に合わせて小さい枝まで遠い。
      // 深い枝から順に、枝を丸ごと親の方へ、重なり・交差・線が文字の上を通る手前まで引き寄せる(向きは変えない)
      const segBox = (p: P2, q: P2, r: Box, m: number) => {
        const L = r.x - m, R = r.x + r.w + m, T = r.y - m, Bt = r.y + r.h + m;
        if (Math.max(p.x, q.x) <= L || Math.min(p.x, q.x) >= R || Math.max(p.y, q.y) <= T || Math.min(p.y, q.y) >= Bt) return false; // 先に外枠で
        // 線分と箱(Liang–Barsky)
        let t0 = 0, t1 = 1;
        const dx = q.x - p.x, dy = q.y - p.y;
        for (const [pp, qq] of [[-dx, p.x - L], [dx, R - p.x], [-dy, p.y - T], [dy, Bt - p.y]]) {
          if (Math.abs(pp) < 1e-9) {
            if (qq < 0) return false;
            continue;
          }
          const r = qq / pp;
          if (pp < 0) t0 = Math.max(t0, r);
          else t1 = Math.min(t1, r);
          if (t0 > t1) return false;
        }
        return true;
      };
      let bx: Map<string, Box> | null = null; // ok() の中だけ: 箱は 1 回だけ作る
      const bb = (v: string) => bx?.get(v) ?? box(v);
      const allE: [string, string][] = c.flatMap((a) => [...und.get(a)!].filter((b) => a < b).map((b) => [a, b] as [string, string]));
      // inner = 枝の中どうしも見る(回すと文字の箱は回らないので、枝の中の隙間も変わる)
      const ok = (S: Set<string>, top: string, inner = false): boolean => {
        bx = new Map(c.map((v) => [v, box(v)]));
        try {
          return okIn(S, top, inner);
        } finally {
          bx = null;
        }
      };
      const okIn = (S: Set<string>, top: string, inner: boolean) => {
        const pa = par.get(top)!;
        const gp = rectGap(bb(pa), bb(top));
        if (gp.ax !== null || gp.d < HG * 0.7 || (o.labels.has(edgeKey(pa, top)) && labelLength(pa, top) > -1)) return false;
        if (labels.length) {
          const laid = labels.map((l) => ({ l, r: labelBox(bb(l.from), bb(l.to), l) }));
          for (const [i, a] of laid.entries()) {
            const moves = S.has(a.l.from) || S.has(a.l.to);
            if (c.some((id) => (moves || S.has(id)) && rectsOverlap(a.r, bb(id), 3))) return false;
            for (const b of laid.slice(i + 1)) {
              if ((moves || S.has(b.l.from) || S.has(b.l.to)) && rectsOverlap(a.r, b.r, 3)) return false;
            }
          }
        }
        const inS = [...S], out = c.filter((v) => !S.has(v));
        if (inner)
          for (let i = 0; i < inS.length; i++)
            for (let j = i + 1; j < inS.length; j++) {
              const g2 = rectGap(bb(inS[i]), bb(inS[j]));
              if (g2.ax !== null || g2.d < G) return false;
            }
        for (const v of inS) {
          const A = bb(v);
          for (const u of out) {
            const U = bb(u);
            if (U.x > A.x + A.w + G || A.x > U.x + U.w + G || U.y > A.y + A.h + G || A.y > U.y + U.h + G) continue; // 遠い
            const g2 = rectGap(A, U);
            if (g2.ax !== null || g2.d < G) return false;
          }
        }
        const mv = allE.filter(([a, b]) => S.has(a) || S.has(b));
        const st = inner ? allE : allE.filter(([a, b]) => !(S.has(a) && S.has(b)));
        // 配置を一度検査する間は、各線の端点は同じ。交差の組み合わせごとの再計算を避ける。
        const segments = new Map<[string, string], [P2, P2]>();
        const ends = (edge: [string, string]): [P2, P2] => {
          const cached = segments.get(edge);
          if (cached) return cached;
          const A = bb(edge[0]), B = bb(edge[1]);
          const segment: [P2, P2] = [clip(A, B), clip(B, A)];
          segments.set(edge, segment);
          return segment;
        };
        for (const edge of mv) {
          const [a, b] = edge, [p, q] = ends(edge);
          for (const other of st) {
            const [x, y] = other;
            if (x === a || x === b || y === a || y === b) continue;
            const [r, s] = ends(other);
            if (segInter(p, q, r, s)) return false;
          }
          for (const u of c) if (u !== a && u !== b && segBox(p, q, bb(u), 4)) return false;
        }
        for (const edge of allE) {
          const [x, y] = edge;
          if (S.has(x) || S.has(y)) continue;
          const [r, s] = ends(edge);
          for (const v of inS) if (segBox(r, s, bb(v), 4)) return false;
        }
        return true;
      };
      const order = c.filter((v) => v !== root).sort((a, b) => depth.get(a)! - depth.get(b)! || (a < b ? -1 : 1));
      // 枝 v を丸ごと親の方へ、できるところまで。寄せた距離を返す
      const pull = (v: string, S: Set<string>): number => {
        const pp = P.get(par.get(v)!)!, q = P.get(v)!;
        const L = Math.hypot(q.x - pp.x, q.y - pp.y);
        if (L < 1) return 0;
        const ux = (q.x - pp.x) / L, uy = (q.y - pp.y) / L;
        const mvBy = (a: number) => S.forEach((d) => P.set(d, { x: P.get(d)!.x + ux * a, y: P.get(d)!.y + uy * a }));
        let step = L / 2, left = L, got = 0;
        while (step > 4) {
          if (step >= left) {
            step /= 2;
            continue;
          }
          mvBy(-step);
          if (ok(S, v)) (got += step), (left -= step);
          else mvBy(step), (step /= 2);
        }
        return got;
      };
      // 浅い枝から(大きく寄せる)と深い枝から(葉を寄せる)を交互に
      for (let round = 0; round < 4; round++) {
        let gain = 0;
        for (const v of round % 2 ? [...order].reverse() : order) gain += pull(v, new Set(desc(v)));
        if (gain < 20) break;
      }
      // 回して寄せる(2026-12-03 利用者「なんかうまい方法ない？」): 隣の枝が邪魔で寄せられない枝は、親のまわりで少し回して
      // 空いている方へずらしてから寄せる。寄せられた分(枝の大きさを掛けて)が得なら残す。向きは最初から ±0.5 rad まで(放射状のまま)
      const a0 = new Map(order.map((v) => [v, ang0(v, P.get(par.get(v)!)!)]));
      const turn = (S: Set<string>, o: P2, t: number) =>
        S.forEach((d) => {
          const z = P.get(d)!, r = rot({ x: z.x - o.x, y: z.y - o.y }, t);
          P.set(d, { x: o.x + r.x, y: o.y + r.y });
        });
      for (let round = 0; round < 6; round++) {
        let gain = 0;
        for (const v of order) {
          const gp0 = rectGap(box(par.get(v)!), box(v));
          if (gp0.ax === null && gp0.d < HG * 1.1) continue; // もう十分近い
          const S = new Set(desc(v)), o = P.get(par.get(v)!)!;
          let best = 0, bestT = 0;
          const save = new Map([...S].map((d) => [d, P.get(d)!]));
          const restore = () => save.forEach((z, d) => P.set(d, z));
          for (const t of [0.2, -0.2, 0.1, -0.1, 0.05, -0.05]) {
            const a = ang0(v, o) + t;
            if (Math.abs(norm(a - a0.get(v)!)) > 0.5) continue;
            turn(S, o, t);
            if (ok(S, v, true)) {
              const g = pull(v, S) * Math.sqrt(S.size);
              if (g > best + 1) (best = g), (bestT = t);
            }
            restore();
          }
          if (bestT) {
            turn(S, o, bestT);
            pull(v, S);
            gain += best;
          }
        }
        if (gain < 30) break;
        for (const v of [...order].reverse()) pull(v, new Set(desc(v)));
      }
    }
    for (const v of c) (X.set(v, P.get(v)!.x - B.get(v)!.w / 2), Y.set(v, P.get(v)!.y - B.get(v)!.h / 2));
  }

  // かたまりどうし・選ばなかった物と重ならないように(大きいかたまりは動かさず、小さい方を離す)
  const bb = comps.map((c) => ({
    c,
    x0: Math.min(...c.map((v) => X.get(v)!)), x1: Math.max(...c.map((v) => X.get(v)! + B.get(v)!.w)),
    y0: Math.min(...c.map((v) => Y.get(v)!)), y1: Math.max(...c.map((v) => Y.get(v)! + B.get(v)!.h)),
  }));
  bb.sort((a, b) => b.c.length - a.c.length || (a.c[0] < b.c[0] ? -1 : 1));
  const shift = (A: (typeof bb)[number], dx: number, dy: number) => {
    for (const v of A.c) (X.set(v, X.get(v)! + dx), Y.set(v, Y.get(v)! + dy));
    (A.x0 += dx), (A.x1 += dx), (A.y0 += dy), (A.y1 += dy);
  };
  const g = o.freeGap;
  for (let pass = 0; pass < 200; pass++) {
    let moved = false;
    for (let bi = 0; bi < bb.length; bi++) {
      const Bx = bb[bi];
      const others = [...bb.slice(0, bi).map((a) => ({ x0: a.x0, x1: a.x1, y0: a.y0, y1: a.y1 })), ...fixed.map((f) => ({ x0: f.x, x1: f.x + f.w, y0: f.y, y1: f.y + f.h }))];
      for (const A of others) {
        const ox = Math.min(A.x1, Bx.x1) - Math.max(A.x0, Bx.x0) + g, oy = Math.min(A.y1, Bx.y1) - Math.max(A.y0, Bx.y0) + g;
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const bcx = (Bx.x0 + Bx.x1) / 2 - (A.x0 + A.x1) / 2, bcy = (Bx.y0 + Bx.y1) / 2 - (A.y0 + A.y1) / 2;
        if (ox < oy) shift(Bx, (bcx >= 0 ? 1 : -1) * ox, 0);
        else shift(Bx, 0, (bcy >= 0 ? 1 : -1) * oy);
      }
    }
    if (!moved) break;
  }
  return new Map(movable.map((b) => [b.id, { x: X.get(b.id)!, y: Y.get(b.id)! }]));
}

/** 動く物どうしの線に輪があるか */
function hasCycle(movable: Box[], links: [string, string][]): boolean {
  const ids = new Set(movable.map((b) => b.id));
  const par = new Map<string, string>(movable.map((b) => [b.id, b.id]));
  const find = (x: string): string => (par.get(x) === x ? x : (par.set(x, find(par.get(x)!)), par.get(x)!));
  const seen = new Set<string>();
  for (const [a, b] of links) {
    if (a === b || !ids.has(a) || !ids.has(b)) continue;
    const k = a < b ? a + "|" + b : b + "|" + a;
    if (seen.has(k)) continue;
    seen.add(k);
    const ra = find(a), rb = find(b);
    if (ra === rb) return true;
    par.set(ra, rb);
  }
  return false;
}

/** 新しい左上を返す(movable の全部) */
export function tidyLayout(movable: TidyItem[], fixed: TidyItem[], links: [string, string][], opts: Partial<TidyOptions> = {}): Map<string, P2> {
  const first = tidyOnce(movable, fixed, links, opts);
  const gap = opts.gap ?? TIDY_DEFAULTS.gap;
  // 小さな網を詰めるときは、別の初期配置も試して、空白と交差の少ない案を選ぶ。
  if (!opts.labels?.length || gap >= TIDY_DEFAULTS.gap || opts.structure === false || fixed.length ||
      movable.length < 4 || movable.length > 24 || links.length <= movable.length) return first;
  const labels = opts.labels;
  const score = (positions: Map<string, P2>) => {
    const items = movable.map(({ id, r }) => ({ id, r: { ...r, ...positions.get(id) } }));
    const k = tidyMetrics(items, links);
    const boxes = new Map(items.map(({ id, r }) => [id, { id, ...r }]));
    const w = Math.max(...items.map(({ r }) => r.x + r.w)) - Math.min(...items.map(({ r }) => r.x));
    const h = Math.max(...items.map(({ r }) => r.y + r.h)) - Math.min(...items.map(({ r }) => r.y));
    const gaps = links.filter(([a, b]) => boxes.has(a) && boxes.has(b)).map(([a, b]) => rectGap(boxes.get(a)!, boxes.get(b)!).d);
    const rects = labels.filter((l) => boxes.has(l.from) && boxes.has(l.to)).map((l) => labelBox(boxes.get(l.from)!, boxes.get(l.to)!, l));
    const blocked = rects.reduce((n, r, i) => n + items.filter(({ r: item }) => rectsOverlap(r, item, 5)).length
      + rects.slice(i + 1).filter((other) => rectsOverlap(r, other, 5)).length, 0);
    return Math.sqrt(w * h) * 0.55 + gaps.reduce((sum, d) => sum + d, 0) / Math.max(1, gaps.length)
      + k.cross * 18 + k.shallow * 12 + k.parallel * 12 + k.through * 36 + blocked * 38 + k.overlap * 1000;
  };
  let best = first;
  let cost = score(first);
  for (const offset of [3, 6]) {
    const candidate = tidyOnce(movable, fixed, links, { ...opts, seed: (opts.seed ?? TIDY_DEFAULTS.seed) + offset });
    const next = score(candidate);
    if (next < cost) {
      cost = next;
      best = candidate;
    }
  }
  return best;
}

function tidyOnce(movableIn: TidyItem[], fixedIn: TidyItem[], links: [string, string][], opts: Partial<TidyOptions>): Map<string, P2> {
  const { gap, freeGap, jitter, seed } = { ...TIDY_DEFAULTS, ...opts };
  const wide = Math.max(gap, freeGap);
  const iters = opts.iterations ?? 250;
  const movable: Box[] = movableIn.map(({ id, r }) => ({ id, ...r }));
  if (!movable.length) return new Map();
  const allFixed = fixedIn.map(({ id, r }) => ({ id, ...r }));
  const labels = new Map((opts.labels ?? []).map((l) => [edgeKey(l.from, l.to), l]));
  // ほぼ木のつながりなら、真ん中から放射状に(2026-12-02)
  if (opts.structure !== false && opts.tree !== false) {
    const t = treeLayout(movable, allFixed, links, { gap, freeGap, jitter, seed, labels });
    if (t) {
      const tree = finishPositions(movable, allFixed, t);
      // 輪が少しある木は、今までの整理と比べて、線の交差などが少ない方にする
      if (!hasCycle(movable, links)) return tree;
      const force = tidyOnce(movableIn, fixedIn, links, { ...opts, tree: false });
      const bad = (m: Map<string, P2>) => {
        const its = [...movableIn.map(({ id, r }) => ({ id, r: { ...r, ...m.get(id) } })), ...fixedIn];
        const k = tidyMetrics(its, links);
        const boxes = new Map(its.map(({ id, r }) => [id, { id, ...r }]));
        const labelRects = [...labels.values()].filter((l) => boxes.has(l.from) && boxes.has(l.to))
          .map((l) => labelBox(boxes.get(l.from)!, boxes.get(l.to)!, l));
        const labelCollisions = labelRects.reduce((n, r, i) =>
          n + its.filter(({ r: box }) => rectsOverlap(r, box, 3)).length + labelRects.slice(i + 1).filter((box) => rectsOverlap(r, box, 3)).length, 0);
        return k.cross * 10 + k.shallow * 5 + k.through * 6 + k.parallel * 4 + k.overlap * 20 + labelCollisions * 15;
      };
      return bad(tree) <= bad(force) ? tree : force;
    }
  }
  // 遠い fixed は関係ないので外す(速さのため)
  const bx0 = Math.min(...movable.map((n) => n.x)), by0 = Math.min(...movable.map((n) => n.y));
  const bx1 = Math.max(...movable.map((n) => n.x + n.w)), by1 = Math.max(...movable.map((n) => n.y + n.h));
  const reach = 500 + wide * 6;
  const selectedIds = new Set(movable.map((n) => n.id));
  const fixedNeighbors = new Set(links.flatMap(([a, b]) => selectedIds.has(a) ? [b] : selectedIds.has(b) ? [a] : []));
  const fixed = allFixed.filter((n) => fixedNeighbors.has(n.id) ||
    (n.x + n.w > bx0 - reach && n.x < bx1 + reach && n.y + n.h > by0 - reach && n.y < by1 + reach));
  const all = [...movable, ...fixed];
  const mov = new Set(movable.map((n) => n.id));
  const P = new Map<string, Box>(all.map((n) => [n.id, { ...n }]));
  const seen = new Set<string>();
  const E: [string, string][] = [];
  for (const [a, b] of links) {
    const k = a < b ? a + "|" + b : b + "|" + a;
    if (a === b || !P.has(a) || !P.has(b) || seen.has(k)) continue;
    seen.add(k);
    E.push([a, b]);
  }
  const visibleLabels = [...labels.values()].filter((l) => P.has(l.from) && P.has(l.to));
  const adj = new Map<string, string[]>(all.map((n) => [n.id, []]));
  for (const [a, b] of E) (adj.get(a)!.push(b), adj.get(b)!.push(a));
  const jit = (k: string) => 1 + jitter * (hash(k + ":" + seed) * 2 - 1);
  const seg = (a: string, b: string): [P2, P2] => {
    const A = P.get(a)!, B = P.get(b)!;
    return [clip(A, B), clip(B, A)];
  };
  // 最初の形は、線のつながりから作る(今の散らかった並びからは始めない)
  const seedPos = opts.structure === false ? new Map(movable.map((n) => [n.id, { x: n.x, y: n.y }])) : stressSeed(movable.map((n) => P.get(n.id)!), fixed.map((n) => P.get(n.id)!), E, gap, freeGap, jitter, seed);
  for (const [id, p] of seedPos) {
    const b = P.get(id)!;
    b.x = p.x;
    b.y = p.y;
  }
  // 最初の形の間隔を目安にする。ただし、隙間のつまみで小さくできるよう上限を設ける。
  const rest = new Map<string, number>();
  for (const [a, b] of E) rest.set(a + ">" + b, Math.min(rectGap(P.get(a)!, P.get(b)!).d, gap * 3));
  const c0 = movable.reduce((s, n) => ({ x: s.x + C(n).x / movable.length, y: s.y + C(n).y / movable.length }), { x: 0, y: 0 });
  const span = Math.sqrt(movable.reduce((s, n) => s + (n.w + wide * 2) * (n.h + wide * 3), 0));
  // 動く物が関わる線だけで力を見る(どちらの端も fixed の線は、よける相手としてだけ使う)
  const movingEdge = (e: [string, string]) => mov.has(e[0]) || mov.has(e[1]);
  for (let it = 0; it < iters; it++) {
    const T = 1 - it / iters, step = 4 + 26 * T * T;
    const F = new Map<string, P2>(movable.map((n) => [n.id, { x: 0, y: 0 }]));
    const add = (id: string, x: number, y: number) => {
      const f = F.get(id);
      if (f) (f.x += x, f.y += y);
    };
    // 1. 反発(枠と枠の隙間で)
    for (const m of movable) {
      const A = P.get(m.id)!;
      for (const o of all) {
        if (o.id === m.id || (mov.has(o.id) && o.id < m.id)) continue; // 動く物どうしは 1 回だけ
        const B = P.get(o.id)!;
        const r = rectGap(A, B), ca = C(A), cb = C(B);
        let ux = ca.x - cb.x, uy = (ca.y - cb.y) * VERT;
        const L = Math.hypot(ux, uy) || 1;
        ux /= L; uy /= L;
        if (!ux && !uy) ux = hash(A.id + B.id) - 0.5;
        const key = A.id < B.id ? A.id + "|" + B.id : B.id + "|" + A.id;
        const want = (seen.has(key) ? gap : freeGap) * jit(key) * (1 + 0.8 * uy * uy);
        const d = Math.max(r.d, -40);
        if (d >= want * 2) continue; // 遠い物どうしは押し合わない(つながっていない物が飛んでいかないように)
        const f = d < want ? (want - d) * 0.6 + 2 : (want * want) / (d * d + 1);
        add(A.id, ux * f, uy * f);
        add(B.id, -ux * f, -uy * f);
      }
    }
    // 2. ばね(つながっている物を、隙間 1.6×gap くらいに)
    for (const [a, b] of E) {
      if (!mov.has(a) && !mov.has(b)) continue;
      const A = P.get(a)!, B = P.get(b)!, r = rectGap(A, B), ca = C(A), cb = C(B);
      const L = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1, ux = (cb.x - ca.x) / L, uy = (cb.y - ca.y) / L;
      const want = Math.max(gap * 1.6 * jit(a + ">" + b) * (1 + 0.6 * uy * uy), (rest.get(a + ">" + b) ?? 0) * 0.95);
      const l = labels.get(edgeKey(a, b));
      const f = l && (ux || uy)
        ? (L - Math.max(L - r.d + gap * 1.6, labelDistance(P.get(l.from)!, P.get(l.to)!, l, ux, uy))) * 0.18
        : (r.d - want) * 0.2;
      add(a, ux * f, uy * f);
      add(b, -ux * f, -uy * f);
    }
    // 3. 1 つのノードから出る線の向きを散らす
    for (const n of all) {
      const nb = adj.get(n.id)!;
      if (nb.length < 2 || !(mov.has(n.id) || nb.some((m) => mov.has(m)))) continue;
      const c = C(P.get(n.id)!);
      const list = nb.map((m) => ({ m, a: ang(c, C(P.get(m)!)) })).sort((p, q) => p.a - q.a);
      const minA = Math.min(0.9, ((Math.PI * 2) / nb.length) * 0.7);
      for (let i = 0; i < list.length; i++) {
        const p = list[i], q = list[(i + 1) % list.length];
        let d = q.a - p.a;
        if (i === list.length - 1) d += Math.PI * 2;
        if (d >= minA) continue;
        const push = (minA - d) * 18;
        for (const [o, s] of [[p, -1], [q, 1]] as const) {
          const a = o.a + Math.PI / 2;
          add(o.m, Math.cos(a) * push * s, Math.sin(a) * push * s);
        }
      }
    }
    // 4. 線が文字の上を通るなら、文字を線から離す
    if (it % 2 === 0)
      for (const e of E) {
        const [a, b] = e;
        const s = seg(a, b), moving = movingEdge(e);
        for (const n of all) {
          if (n.id === a || n.id === b || (!moving && !mov.has(n.id))) continue;
          const N = P.get(n.id)!, c = C(N), h = ptSeg(c, s[0], s[1]);
          if (h.t <= 0 || h.t >= 1 || !hitsBox(s[0], s[1], N, 6)) continue;
          const dx = s[1].x - s[0].x, dy = s[1].y - s[0].y, length = Math.hypot(dx, dy) || 1;
          const sign = (c.x - h.x) * -dy + (c.y - h.y) * dx < 0 ? -1 : 1;
          const ux = -dy * sign / length, uy = dx * sign / length;
          const need = Math.abs(ux) * N.w / 2 + Math.abs(uy) * N.h / 2 + 6;
          const f = Math.min(40, need - h.d) * THRU;
          add(n.id, ux * f, uy * f);
          add(a, -ux * f * 0.3, -uy * f * 0.3);
          add(b, -ux * f * 0.3, -uy * f * 0.3);
        }
      }
    // 5. 線と線: 同じ向きで近い・交わっているなら離す
    if (it % 2 === 1)
      for (let i = 0; i < E.length; i++)
        for (let j = i + 1; j < E.length; j++) {
          if (!movingEdge(E[i]) && !movingEdge(E[j])) continue;
          const [a, b] = E[i], [c, d] = E[j];
          if (a === c || a === d || b === c || b === d) continue;
          const s = seg(a, b), t = seg(c, d), da = angDiff(ang(s[0], s[1]), ang(t[0], t[1]));
          const ms = { x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 }, mt = { x: (t[0].x + t[1].x) / 2, y: (t[0].y + t[1].y) / 2 };
          const x = segInter(s[0], s[1], t[0], t[1]);
          const near = Math.min(ptSeg(ms, t[0], t[1]).d, ptSeg(mt, s[0], s[1]).d);
          if (!x && !(da < 0.5 && near < gap)) continue;
          let ux = ms.x - mt.x, uy = ms.y - mt.y;
          const L = Math.hypot(ux, uy) || 1;
          ux /= L; uy /= L;
          const f = (da < 0.5 ? (gap - Math.min(near, gap)) * 0.25 : 0) + (x ? CROSS : 0);
          add(a, ux * f, uy * f); add(b, ux * f, uy * f);
          add(c, -ux * f, -uy * f); add(d, -ux * f, -uy * f);
        }
    // 線の文字が別のノードや文字に乗るときは、文字の位置を決める両端へ力を分ける。
    const labelRects = visibleLabels.map((l) => ({ l, r: labelBox(P.get(l.from)!, P.get(l.to)!, l) }));
    const moveLabel = (l: TidyLabel, x: number, y: number) => {
      const t = labelAt(l);
      add(l.from, x * (1 - t), y * (1 - t));
      add(l.to, x * t, y * t);
    };
    for (const [i, { l, r }] of labelRects.entries()) {
      for (const id of P.keys()) {
        if (id === l.from || id === l.to) continue;
        const shove = collisionPush(r, P.get(id)!);
        if (!shove) continue;
        moveLabel(l, shove.x, shove.y);
        add(id, -shove.x * 0.7, -shove.y * 0.7);
      }
      for (const other of labelRects.slice(i + 1)) {
        const shove = collisionPush(r, other.r);
        if (!shove) continue;
        moveLabel(l, shove.x, shove.y);
        moveLabel(other.l, -shove.x, -shove.y);
      }
    }
    // 6. 最初の形(つながりから作った形)へ弱く戻す。形がくずれないように
    for (const n of movable) {
      const sp = seedPos.get(n.id)!, p = P.get(n.id)!;
      const anchor = opts.structure === false ? ANCHOR : ANCHOR * Math.min(1, gap / TIDY_DEFAULTS.gap);
      add(n.id, (sp.x - p.x) * anchor, (sp.y - p.y) * anchor);
    }
    for (const n of movable) {
      const f = F.get(n.id)!, p = P.get(n.id)!, L = Math.hypot(f.x, f.y);
      const k = L > step ? step / L : 1;
      p.x += f.x * k;
      p.y += f.y * k;
    }
  }
  // 交差を減らす(2026-11-30 利用者「この辺がごちゃついてる」: 網の目の集まりの中の線が 16 か所も交わっていた)。
  // 交差に関わる物を、近くの物と入れ替える・つながっている物の真ん中のまわりへ移す、を試し、良くなるときだけ採る
  if (CROSS_PASSES) reduceCrossings(P, movable.map((n) => n.id), all.map((n) => n.id), E, gap, freeGap, visibleLabels);
  // 仕上げ: 線の上の文字を線の外へ出し、文字どうしの重なりをなくす
  for (let it = 0; it < 80; it++) {
    let moved = false; // 線から外した・重なりを外した、のどちらかがあれば、もう一回
    for (const [a, b] of E) {
      const s = seg(a, b);
      for (const n of movable) {
        if (n.id === a || n.id === b) continue;
        const N = P.get(n.id)!;
        if (!hitsBox(s[0], s[1], N, 4)) continue;
        moved = true;
        const c = C(N), h = ptSeg(c, s[0], s[1]);
        let ux = -(s[1].y - s[0].y), uy = s[1].x - s[0].x;
        const M = Math.hypot(ux, uy) || 1;
        ux /= M; uy /= M;
        if ((c.x - h.x) * ux + (c.y - h.y) * uy < 0) (ux = -ux, uy = -uy);
        const out = Math.abs(ux) * (N.w / 2) + Math.abs(uy) * (N.h / 2) + 6;
        const off = (c.x - h.x) * ux + (c.y - h.y) * uy;
        N.x += ux * (out - off);
        N.y += uy * (out - off);
      }
    }
    for (const m of movable) {
      for (const o of all) {
        if (o.id === m.id || (mov.has(o.id) && o.id < m.id)) continue;
        const A = P.get(m.id)!, B = P.get(o.id)!;
        const r = rectGap(A, B), ax = r.ax ?? (r.gx > r.gy ? "x" : "y");
        const need = ax === "y" ? Math.max(18, gap * 0.6) : 12; // 縦に並ぶ物は、行がくっついて見えないように広めに
        if (r.d >= need) continue;
        moved = true;
        const ca = C(A), cb = C(B);
        const push = (need - r.d) / 2 + 0.5;
        const sa = mov.has(B.id) ? 1 : 2, sb = mov.has(B.id) ? 1 : 0;
        if (ax === "x") {
          const s = Math.sign(ca.x - cb.x) || 1;
          A.x += s * push * sa; B.x -= s * push * sb;
        } else {
          const s = Math.sign(ca.y - cb.y) || 1;
          A.y += s * push * sa; B.y -= s * push * sb;
        }
      }
    }
    if (!moved) break;
  }
  // 最後: まだ線にかかっている文字(2 本の線の間に挟まれて、片方から外すともう片方に乗る)は、
  // まわりの近い場所を順に試し、線にも ほかの文字にもかからない、いちばん近い所へ
  const hitsAt = (id: string, N: Box): number => {
    let h = 0;
    for (const [a, b] of E) {
      if (a === id || b === id) {
        // 自分の線が、ほかの文字の上を通らないか
        const o = P.get(a === id ? b : a)!, me = a === id;
        const p = me ? clip(N, o) : clip(o, N), q = me ? clip(o, N) : clip(N, o);
        for (const x of all) if (x.id !== a && x.id !== b && hitsBox(p, q, P.get(x.id)!, 3)) h += 3;
        // 自分の線の交差も数える(線から外すために交差を増やさない)
        for (const [c2, d2] of E) {
          if (c2 === a || c2 === b || d2 === a || d2 === b) continue;
          const t = seg(c2, d2);
          if (segInter(p, q, t[0], t[1])) h += 1;
        }
        continue;
      }
      const s = seg(a, b);
      if (hitsBox(s[0], s[1], N, 4)) h += 3;
    }
    for (const x of all) {
      if (x.id === id) continue;
      const B = P.get(x.id)!;
      const r = rectGap(N, B);
      if (r.d < (r.ax === "y" || (!r.ax && r.gy > r.gx) ? 14 : 8)) h += 3;
    }
    return h;
  };
  for (const n of movable) {
    const N = P.get(n.id)!;
    if (!E.some(([a, b]) => a !== n.id && b !== n.id && hitsBox(...seg(a, b), N, 4))) continue;
    const x0 = N.x, y0 = N.y;
    let best = hitsAt(n.id, N), bx = x0, by = y0;
    for (const d of [16, 28, 44, 64, 90, 120]) {
      for (let k = 0; k < 16 && best > 0; k++) {
        const t = (k / 16) * Math.PI * 2;
        N.x = x0 + Math.cos(t) * d * 1.6;
        N.y = y0 + Math.sin(t) * d;
        const h = hitsAt(n.id, N);
        if (h < best) (best = h, (bx = N.x), (by = N.y));
      }
      if (best === 0) break;
    }
    N.x = bx;
    N.y = by;
  }
  return finishPositions(movable, allFixed, P);
}

/** 確かめ用: 線どうしが同じ向きで重なる数・交差の数・浅い交差の数・線が文字の上を通る数・文字の重なりの数 */
export function tidyMetrics(items: TidyItem[], links: [string, string][]): { parallel: number; cross: number; shallow: number; through: number; overlap: number } {
  const P = new Map<string, Box>(items.map(({ id, r }) => [id, { id, ...r }]));
  const S = links.filter(([a, b]) => P.has(a) && P.has(b)).map(([a, b]) => ({ a, b, s: [clip(P.get(a)!, P.get(b)!), clip(P.get(b)!, P.get(a)!)] as [P2, P2] }));
  let parallel = 0, cross = 0, shallow = 0, through = 0, overlap = 0;
  for (let i = 0; i < S.length; i++)
    for (let j = i + 1; j < S.length; j++) {
      const A = S[i], B = S[j];
      const share = A.a === B.a || A.a === B.b || A.b === B.a || A.b === B.b;
      const da = angDiff(ang(A.s[0], A.s[1]), ang(B.s[0], B.s[1]));
      if (da < 0.26 && [0.25, 0.5, 0.75].some((t) => ptSeg({ x: A.s[0].x + (A.s[1].x - A.s[0].x) * t, y: A.s[0].y + (A.s[1].y - A.s[0].y) * t }, B.s[0], B.s[1]).d < 8)) {
        parallel++;
        continue;
      }
      if (!share && segInter(A.s[0], A.s[1], B.s[0], B.s[1])) (cross++, da < 0.52 && shallow++);
    }
  const boxes = [...P.values()];
  for (const e of S) for (const n of boxes) if (n.id !== e.a && n.id !== e.b && hitsBox(e.s[0], e.s[1], n, 2)) through++;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (rectGap(boxes[i], boxes[j]).d < 4) overlap++;
  return { parallel, cross, shallow, through, overlap };
}
