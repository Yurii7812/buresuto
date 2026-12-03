// 島を詰める(2026-12-04 修正23「実況が一列に伸びる(2026-12-04 のボードは横に約 18000px)」)。
// 線でつながった固まり(島)の中の形は変えず、島ごとに動かして、読む順(元の位置の上から下・左から右)のまま
// 横幅を決めた棚に左から詰めていく。つながっていない物が遠くに散らばったり、横一列に伸びたりしないように。
import type { Rect } from "./placement";

export interface PackItem {
  id: string;
  r: Rect;
}
export interface PackOptions {
  /** 島どうしの隙間(px) */
  gap: number;
  /** 棚の横幅の目安(px)。無ければ全体の面積から縦横 1:1.6 くらいに */
  rowWidth?: number;
}

interface Island {
  ids: string[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function islandsOf(items: PackItem[], links: [string, string][]): Island[] {
  const parent = new Map(items.map((i) => [i.id, i.id]));
  const find = (a: string): string => {
    let p = parent.get(a)!;
    while (p !== parent.get(p)) p = parent.get(p)!;
    parent.set(a, p);
    return p;
  };
  for (const [a, b] of links) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const by = new Map<string, Island>();
  for (const it of items) {
    const k = find(it.id);
    const g = by.get(k) ?? by.set(k, { ids: [], x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }).get(k)!;
    g.ids.push(it.id);
    g.x0 = Math.min(g.x0, it.r.x);
    g.y0 = Math.min(g.y0, it.r.y);
    g.x1 = Math.max(g.x1, it.r.x + it.r.w);
    g.y1 = Math.max(g.y1, it.r.y + it.r.h);
  }
  return [...by.values()];
}

/** 島を詰めた位置(左上)。動かない物は入れない */
export function packIslands(items: PackItem[], links: [string, string][], o: PackOptions): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (items.length < 2) return out;
  const isl = islandsOf(items, links);
  if (isl.length < 2) return out;
  const W = (g: Island) => g.x1 - g.x0, H = (g: Island) => g.y1 - g.y0;
  // 読む順: 元の位置で、上下に重なる島は同じ段とみなし、段の中は左から
  const sorted = [...isl].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const bands: Island[][] = [];
  let bandBottom = -Infinity;
  for (const g of sorted) {
    if (bands.length && g.y0 < bandBottom) {
      bands[bands.length - 1].push(g);
      bandBottom = Math.max(bandBottom, g.y1);
    } else {
      bands.push([g]);
      bandBottom = g.y1;
    }
  }
  const order = bands.flatMap((b) => b.sort((a, c) => a.x0 - c.x0));
  const area = isl.reduce((s, g) => s + (W(g) + o.gap) * (H(g) + o.gap), 0);
  const widest = Math.max(...isl.map(W));
  const rowW = Math.max(widest, o.rowWidth ?? Math.sqrt(area * 1.6));
  // 始まりは、今いちばん大きい島の左上の段の左端(全体が遠くへ飛ばないように)
  const x0 = Math.min(...isl.map((g) => g.x0)), y0 = Math.min(...isl.map((g) => g.y0));
  let x = x0, y = y0, rowH = 0;
  for (const g of order) {
    if (x > x0 && x - x0 + W(g) > rowW) {
      x = x0;
      y += rowH + o.gap;
      rowH = 0;
    }
    const dx = x - g.x0, dy = y - g.y0;
    if (Math.round(dx) || Math.round(dy)) for (const id of g.ids) {
      const r = items.find((i) => i.id === id)!.r;
      out.set(id, { x: Math.round(r.x + dx), y: Math.round(r.y + dy) });
    }
    x += W(g) + o.gap;
    rowH = Math.max(rowH, H(g));
  }
  return out;
}
