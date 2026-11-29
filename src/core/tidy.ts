// 整理(2026-11-30 修正19。利用者「整理の仕方がクソ」→ 試し場 https://claude.ai/artifact/K38gc2Lk1tGWdgqsyndrxE で「いいかんじ」)。
// 隙間をまんべんなくそろえつつ、少しばらつきを残す。次のことを同時に少しずつ直す:
// - つながっている物は寄せ、つながっていない物は均等に離す(縦は詰まりにくく)
// - 1 つのノードから出る線の向きを散らす(線どうしが同じ向きで重なると、どれがどれか分からない)
// - 線どうしが同じ向きで近いなら離す。交わるなら浅い角度でなく、立てて交差させる
// - 線が文字の上を通らない。文字どうしは重ならない
// 動かすのは movable だけ。fixed(選んでいない物・バックリンクのときのボードの物)は動かさず、よけるだけ。
import type { Rect } from "./placement";

export interface TidyItem {
  id: string;
  r: Rect;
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
  /** false = つながりから形を作らず、今の並びから直す(バックリンクの札など。初めの置き場所を決めてあるとき) */
  structure?: boolean;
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
  const t = Math.min((A.w / 2 + 3) / Math.max(1e-6, Math.abs(dx)), (A.h / 2 + 3) / Math.max(1e-6, Math.abs(dy)), 1);
  return { x: a.x + dx * t, y: a.y + dy * t };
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
  const L = r.x - m, R = r.x + r.w + m, T = r.y - m, B = r.y + r.h + m;
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
    if (x > L && x < R && y > T && y < B) return true;
  }
  return false;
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
const BEND = 0.45; // 孫から先の伸びる向きを、縦へ寄せる割合

/**
 * 線のつながりから、最初の形を作る(2026-11-30。利用者のボード「ブレストのメリット・用途」で、
 * 散らかった並びから力だけで直すと、30 本の線が出る中心のまわりに子が詰まり、線が交差したままだった)。
 * - つながりのかたまりごとに、線が一番多い物を真ん中に。子はまわりの輪に、孫はその外の輪に(BFS の木)
 * - 輪の大きさは、その輪の物の数と大きさから(横に長い文字は、左右に来ると縦に、上下に来ると横に場所を取る)
 * - 子の順番は、今の並びでの向き(整理しても向きは大きく変わらない)
 * - かたまりは、大きい物から 今の真ん中に、残りはその下に横に並べる
 */
function structureSeed(movable: Box[], E: [string, string][], gap: number, freeGap: number, jitter: number, seed: number): Map<string, P2> {
  const ids = new Set(movable.map((n) => n.id));
  const box = new Map(movable.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>(movable.map((n) => [n.id, []]));
  for (const [a, b] of E) if (ids.has(a) && ids.has(b)) (adj.get(a)!.push(b), adj.get(b)!.push(a));
  const jit = (k: string) => 1 + jitter * 0.35 * (hash(k + "#" + seed) * 2 - 1);
  // かたまり
  const comps: string[][] = [];
  const seenC = new Set<string>();
  for (const n of movable) {
    if (seenC.has(n.id)) continue;
    const q = [n.id], c: string[] = [];
    seenC.add(n.id);
    while (q.length) {
      const v = q.shift()!;
      c.push(v);
      for (const w of adj.get(v)!) if (!seenC.has(w)) (seenC.add(w), q.push(w));
    }
    comps.push(c);
  }
  const center0 = (c: string[]) => {
    const xs = c.map((i) => C(box.get(i)!));
    return { x: xs.reduce((s, p) => s + p.x, 0) / xs.length, y: xs.reduce((s, p) => s + p.y, 0) / xs.length };
  };
  const layoutComp = (c: string[]): Map<string, P2> => {
    const out = new Map<string, P2>(); // 真ん中の座標(かたまりの真ん中を 0,0)
    if (c.length === 1) return out.set(c[0], { x: 0, y: 0 });
    const mid = center0(c);
    const root = [...c].sort((a, b) => adj.get(b)!.length - adj.get(a)!.length || Math.hypot(C(box.get(a)!).x - mid.x, C(box.get(a)!).y - mid.y) - Math.hypot(C(box.get(b)!).x - mid.x, C(box.get(b)!).y - mid.y))[0];
    // BFS の木。子は今の並びでの向きの順
    const parent = new Map<string, string>(), depth = new Map<string, number>([[root, 0]]), kids = new Map<string, string[]>(c.map((i) => [i, []]));
    const q = [root];
    while (q.length) {
      const v = q.shift()!;
      const cv = C(box.get(v)!);
      const nb = adj.get(v)!.filter((w) => !depth.has(w));
      nb.sort((a, b) => Math.atan2(C(box.get(a)!).y - cv.y, C(box.get(a)!).x - cv.x) - Math.atan2(C(box.get(b)!).y - cv.y, C(box.get(b)!).x - cv.x));
      for (const w of nb) (depth.set(w, depth.get(v)! + 1), parent.set(w, v), kids.get(v)!.push(w), q.push(w));
    }
    const radial = (n: Box, a: number) => Math.abs(Math.cos(a)) * n.w / 2 + Math.abs(Math.sin(a)) * n.h / 2; // その向きでの半分の長さ
    const tangent = (n: Box, a: number) => Math.abs(Math.sin(a)) * n.w + Math.abs(Math.cos(a)) * n.h; // 輪に沿った長さ
    // 子の孫の数を少しだけ広さに足す(枝の多い子のまわりを少し空ける)
    const desc = new Map<string, number>();
    const D = (v: string): number => {
      const k = kids.get(v)!.reduce((t, w) => t + 1 + D(w), 0);
      desc.set(v, k);
      return k;
    };
    D(root);
    out.set(root, { x: 0, y: 0 });
    const r0 = C(box.get(root)!);
    const rk = kids.get(root)!;
    if (rk.length) {
      // 真ん中の子の輪(2026-11-30「広すぎ」で作り直し): 横長の楕円(縦は横の K 倍。文字は横に長いので)。
      // 内と外の 2 段に交互に置く形も試したが、外の段への線が内の段の文字の上を通るのでやめた
      const K = 0.6;
      const f = (a: number) => Math.sqrt(Math.sin(a) ** 2 + (K * Math.cos(a)) ** 2) || 1e-3; // 楕円の、その向きでの長さの伸び
      const first = C(box.get(rk[0])!);
      const start = Math.atan2(first.y - r0.y, first.x - r0.x);
      const need = (k: string, a: number) => tangent(box.get(k)!, a) + freeGap * 0.7 + Math.sqrt(desc.get(k)!) * gap * 0.3;
      let angles = rk.map((_, i) => start + (i * Math.PI * 2) / rk.length);
      let R = 0;
      for (let pass = 0; pass < 4; pass++) {
        const w = rk.map((k, i) => need(k, angles[i]) / f(angles[i])); // 角度に直した広さ(R をかける前)
        const tot = w.reduce((t, x) => t + x, 0);
        R = tot / (Math.PI * 2);
        let a = start - (w[0] / tot) * Math.PI;
        angles = w.map((x) => {
          const da = (x / tot) * Math.PI * 2;
          const mid = a + da / 2;
          a += da;
          return mid;
        });
      }
      const hub = box.get(root)!;
      rk.forEach((k, i) => {
        const a = angles[i] + (hash(k + seed) - 0.5) * 0.1 * jitter;
        const n = box.get(k)!;
        // 真ん中から gap×1.6 は離す
        let r = Math.max(R, (radial(hub, a) + radial(n, a) + gap * 1.6) / Math.max(0.35, Math.hypot(Math.cos(a), K * Math.sin(a))));
        r *= jit(k);
        out.set(k, { x: Math.cos(a) * r, y: K * Math.sin(a) * r });
      });
      // 孫から先: 親の外側の向きに、扇形に広げる
      const queue = [...rk];
      while (queue.length) {
        const v = queue.shift()!;
        const ks = kids.get(v)!;
        if (!ks.length) continue;
        const pv = out.get(v)!, pp = out.get(parent.get(v)!)!;
        // 外側の向き。少し縦に寄せる(文字は横に長いので、横に伸ばすとすぐ広くなる)
        const raw = Math.atan2(pv.y - pp.y, pv.x - pp.x);
        const vert = raw >= 0 ? Math.PI / 2 : -Math.PI / 2;
        const out0 = raw + (vert - raw) * BEND;
        let L = Math.max(...ks.map((k) => radial(box.get(v)!, out0) + radial(box.get(k)!, out0))) + gap * 1.6;
        const widths = ks.map((k) => tangent(box.get(k)!, out0) + freeGap * 0.8 + Math.sqrt(desc.get(k)!) * gap * 0.3);
        const sum = widths.reduce((t, x) => t + x, 0);
        L = Math.max(L, sum / (Math.PI * 0.9)); // 扇は 160° まで
        let a = out0 - sum / L / 2;
        ks.forEach((k, i) => {
          const da = widths[i] / L;
          const ang = a + da / 2;
          a += da;
          const r = Math.max(L, radial(box.get(v)!, ang) + radial(box.get(k)!, ang) + gap * 1.6) * jit(k);
          out.set(k, { x: pv.x + Math.cos(ang) * r, y: pv.y + Math.sin(ang) * r });
          queue.push(k);
        });
      }
    }
    return out;
  };
  // かたまりを置く: 一番大きいかたまりを今の真ん中に、残りは下に横並び
  comps.sort((a, b) => b.length - a.length || center0(a).y - center0(b).y);
  const res = new Map<string, P2>();
  const all0 = center0(movable.map((n) => n.id));
  let shelfX = 0, shelfY = 0, rowH = 0, rowW = 0, shelfStart = 0;
  for (const [k, c] of comps.entries()) {
    const lay = layoutComp(c);
    const bb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const [v, p] of lay) {
      const n = box.get(v)!;
      bb.x0 = Math.min(bb.x0, p.x - n.w / 2); bb.x1 = Math.max(bb.x1, p.x + n.w / 2);
      bb.y0 = Math.min(bb.y0, p.y - n.h / 2); bb.y1 = Math.max(bb.y1, p.y + n.h / 2);
    }
    let ox: number, oy: number;
    if (k === 0) {
      const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
      ox = all0.x - cx; oy = all0.y - cy;
      shelfX = all0.x - (bb.x1 - bb.x0) / 2; shelfY = all0.y + (bb.y1 - bb.y0) / 2 + freeGap * 2;
      rowW = Math.max(bb.x1 - bb.x0, 600); rowH = 0;
      shelfStart = shelfX;
    } else {
      if (shelfX + (bb.x1 - bb.x0) > shelfStart + rowW && shelfX > shelfStart) (shelfX = shelfStart, shelfY += rowH + freeGap, rowH = 0);
      ox = shelfX - bb.x0; oy = shelfY - bb.y0;
      shelfX += bb.x1 - bb.x0 + freeGap;
      rowH = Math.max(rowH, bb.y1 - bb.y0);
    }
    for (const [v, p] of lay) {
      const n = box.get(v)!;
      res.set(v, { x: p.x + ox - n.w / 2, y: p.y + oy - n.h / 2 });
    }
  }
  return res;
}

/** 新しい左上を返す(movable の全部) */
export function tidyLayout(movableIn: TidyItem[], fixedIn: TidyItem[], links: [string, string][], opts: Partial<TidyOptions> = {}): Map<string, { x: number; y: number }> {
  const { gap, freeGap, jitter, seed } = { ...TIDY_DEFAULTS, ...opts };
  const wide = Math.max(gap, freeGap);
  const iters = opts.iterations ?? 250;
  const movable: Box[] = movableIn.map(({ id, r }) => ({ id, ...r }));
  if (!movable.length) return new Map();
  // 遠い fixed は関係ないので外す(速さのため)
  const bx0 = Math.min(...movable.map((n) => n.x)), by0 = Math.min(...movable.map((n) => n.y));
  const bx1 = Math.max(...movable.map((n) => n.x + n.w)), by1 = Math.max(...movable.map((n) => n.y + n.h));
  const reach = 500 + wide * 6;
  const fixed: Box[] = fixedIn
    .map(({ id, r }) => ({ id, ...r }))
    .filter((n) => n.x + n.w > bx0 - reach && n.x < bx1 + reach && n.y + n.h > by0 - reach && n.y < by1 + reach);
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
  const adj = new Map<string, string[]>(all.map((n) => [n.id, []]));
  for (const [a, b] of E) (adj.get(a)!.push(b), adj.get(b)!.push(a));
  const jit = (k: string) => 1 + jitter * (hash(k + ":" + seed) * 2 - 1);
  const seg = (a: string, b: string): [P2, P2] => {
    const A = P.get(a)!, B = P.get(b)!;
    return [clip(A, B), clip(B, A)];
  };
  // 最初の形は、線のつながりから作る(今の散らかった並びからは始めない)
  const seedPos = opts.structure === false ? new Map(movable.map((n) => [n.id, { x: n.x, y: n.y }])) : structureSeed(movable.map((n) => P.get(n.id)!), E, gap, freeGap, jitter, seed);
  for (const [id, p] of seedPos) {
    const b = P.get(id)!;
    b.x = p.x;
    b.y = p.y;
  }
  // 線の長さは、最初の形での長さを下回らない(子の多い真ん中に、子が引き寄せられて詰まらないように)
  const rest = new Map<string, number>();
  for (const [a, b] of E) rest.set(a + ">" + b, rectGap(P.get(a)!, P.get(b)!).d);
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
      const f = (r.d - want) * 0.12;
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
          const need = Math.hypot(N.w / 2, N.h / 2) * 0.75 + 10;
          if (h.d >= need || h.t <= 0 || h.t >= 1) continue;
          let ux = c.x - h.x, uy = c.y - h.y;
          const L = Math.hypot(ux, uy);
          if (L < 1e-3) {
            ux = -(s[1].y - s[0].y); uy = s[1].x - s[0].x;
            const M = Math.hypot(ux, uy) || 1;
            ux /= M; uy /= M;
          } else (ux /= L, uy /= L);
          const f = (need - h.d) * THRU;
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
    // 6. 最初の形(つながりから作った形)へ弱く戻す。形がくずれないように
    for (const n of movable) {
      const sp = seedPos.get(n.id)!, p = P.get(n.id)!;
      add(n.id, (sp.x - p.x) * ANCHOR, (sp.y - p.y) * ANCHOR);
    }
    for (const n of movable) {
      const f = F.get(n.id)!, p = P.get(n.id)!, L = Math.hypot(f.x, f.y);
      const k = L > step ? step / L : 1;
      p.x += f.x * k;
      p.y += f.y * k;
    }
  }
  // 仕上げ: 線の上の文字を線の外へ出し、文字どうしの重なりをなくす
  for (let it = 0; it < 80; it++) {
    for (const [a, b] of E) {
      const s = seg(a, b);
      for (const n of movable) {
        if (n.id === a || n.id === b) continue;
        const N = P.get(n.id)!;
        if (!hitsBox(s[0], s[1], N, 4)) continue;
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
    let moved = false;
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
  return new Map(movable.map((n) => [n.id, { x: Math.round(P.get(n.id)!.x), y: Math.round(P.get(n.id)!.y) }]));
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
