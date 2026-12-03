// 整理(2026-11-30 修正19): 散らかった並びを整えると、線と文字の重なりが減る
import { describe, expect, it } from "vitest";
import { tidyLayout, tidyMetrics, type TidyItem } from "../src/core/tidy";

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};
const messy = (n: number, seed: number): TidyItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: "n" + i, r: { x: 280 + hash("x" + i + seed) * 560, y: 120 + hash("y" + i + seed) * 330, w: 70 + hash("w" + i) * 110, h: 26 } }));
const LINKS: [string, string][] = [["n0", "n1"], ["n0", "n2"], ["n0", "n3"], ["n3", "n4"], ["n0", "n5"], ["n6", "n7"], ["n6", "n8"], ["n6", "n9"], ["n7", "n10"], ["n11", "n12"], ["n11", "n13"], ["n11", "n14"], ["n0", "n6"], ["n2", "n11"]];
const apply = (items: TidyItem[], m: Map<string, { x: number; y: number }>) => items.map((i) => ({ id: i.id, r: { ...i.r, ...(m.get(i.id) ?? {}) } }));

describe("整理", () => {
  it("重なりをなくし、線が文字の上を通る所と、平行に重なる線を減らす", () => {
    let before = { parallel: 0, through: 0, overlap: 0, shallow: 0 }, after = { ...before };
    for (let seed = 1; seed <= 8; seed++) {
      const items = messy(17, seed);
      const b = tidyMetrics(items, LINKS), a = tidyMetrics(apply(items, tidyLayout(items, [], LINKS, { seed })), LINKS);
      for (const k of Object.keys(before) as (keyof typeof before)[]) (before[k] += b[k], after[k] += a[k]);
    }
    expect(after.overlap).toBe(0);
    expect(after.through).toBeLessThan(before.through / 4);
    expect(after.parallel).toBeLessThanOrEqual(Math.max(1, before.parallel / 3));
    expect(after.shallow).toBeLessThanOrEqual(2);
  });
  it("動かさない物は動かさず、重ならないようよける", () => {
    const items = messy(8, 3);
    const wall: TidyItem = { id: "wall", r: { x: 500, y: 250, w: 160, h: 30 } };
    const m = tidyLayout(items, [wall], LINKS, {});
    expect(m.has("wall")).toBe(false);
    const after = apply(items, m);
    const sep = (a: TidyItem["r"], b: TidyItem["r"]) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
    for (const it of after) expect(sep(it.r, wall.r)).toBe(true);
  });
  it("同じ並び・同じつまみなら、いつも同じ結果。seed を変えると別の並び", () => {
    const items = messy(10, 5);
    const a = tidyLayout(items, [], LINKS, { seed: 1 }), b = tidyLayout(items, [], LINKS, { seed: 1 }), c = tidyLayout(items, [], LINKS, { seed: 2 });
    expect([...a]).toEqual([...b]);
    expect([...a]).not.toEqual([...c]);
  });
});

import { arrangeInOrder, stackInOrder } from "../src/core/arrange";
import { parseNode, serializeNode } from "../src/core/frontmatter";

describe("修正20", () => {
  it("つながっていない物の隙間を広げると、つながっていない物どうしが離れる", () => {
    const items = messy(10, 7);
    const L: [string, string][] = [["n0", "n1"], ["n1", "n2"]];
    const near = (m: Map<string, { x: number; y: number }>) => {
      const a = apply(items, m).filter((i) => !["n0", "n1", "n2"].includes(i.id));
      const g = (p: TidyItem["r"], q: TidyItem["r"]) => Math.hypot(Math.max(0, Math.max(p.x, q.x) - Math.min(p.x + p.w, q.x + q.w)), Math.max(0, Math.max(p.y, q.y) - Math.min(p.y + p.h, q.y + q.h)));
      return a.reduce((s, x) => s + Math.min(...a.filter((y) => y !== x).map((y) => g(x.r, y.r))), 0) / a.length;
    };
    expect(near(tidyLayout(items, [], L, { freeGap: 120 }))).toBeGreaterThan(near(tidyLayout(items, [], L, { freeGap: 20 })) + 30);
  });
  it("並べ替え: 指定の順に、左上から縦一列", () => {
    const items: TidyItem[] = [{ id: "a", r: { x: 50, y: 300, w: 40, h: 20 } }, { id: "b", r: { x: 10, y: 100, w: 60, h: 30 } }, { id: "c", r: { x: 200, y: 50, w: 30, h: 20 } }];
    const m = stackInOrder(items, ["c", "a", "b"]);
    expect(m.get("c")).toEqual({ x: 10, y: 50 });
    expect(m.get("a")).toEqual({ x: 10, y: 82 });
    expect(m.get("b")).toEqual({ x: 10, y: 114 });
  });
  it("並べ替え: 四角は、マスをそろえて上から下へ詰め、列ごとに右へ", () => {
    const items: TidyItem[] = Array.from({ length: 7 }, (_, i) => ({ id: "n" + i, r: { x: 500 - i * 10, y: 300 + i * 7, w: 100 + (i % 3) * 20, h: 30 } }));
    const m = arrangeInOrder(items, items.map((i) => i.id), "grid", 16, 12);
    const cols = new Set([...m.values()].map((p) => p.x));
    expect(cols.size).toBeGreaterThan(1);
    const rows = Math.ceil(7 / cols.size);
    expect(m.get("n1")).toEqual({ x: m.get("n0")!.x, y: m.get("n0")!.y + 42 });
    expect(m.get("n" + rows)!.x).toBe(m.get("n0")!.x + 140 + 16);
  });
  it("引用の、このボードだけの色はファイルに残る", () => {
    const src = "---\nid: aaaaaaaaaa\ntitle: 箱\ntype: group\nmembers: []\nrefs:\n  - { id: bbbbbbbbbb, x: 1, y: 2, color: 3, fill: 5 }\n---\n";
    const n = parseNode(src, "aaaaaaaaaa");
    expect(n.refs[0]).toMatchObject({ id: "bbbbbbbbbb", color: 3, fill: 5 });
    expect(serializeNode(n)).toContain("color: 3");
    expect(parseNode(serializeNode(n), "aaaaaaaaaa").refs[0]).toMatchObject({ color: 3, fill: 5 });
  });
});

describe("修正23", () => {
  it("子が 30 ある真ん中: 整理すると、文字が縦に詰まらず、重ならず、線が文字の上をほとんど通らない", () => {
    const items: TidyItem[] = [{ id: "hub", r: { x: 500, y: 300, w: 160, h: 28 } }];
    const L: [string, string][] = [];
    for (let i = 0; i < 30; i++) {
      items.push({ id: "c" + i, r: { x: 300 + hash("x" + i) * 500, y: 200 + hash("y" + i) * 300, w: 90 + hash("w" + i) * 200, h: hash("h" + i) > 0.7 ? 50 : 28 } });
      L.push(["hub", "c" + i]);
      if (i % 5 === 0) (items.push({ id: "g" + i, r: { x: 400 + hash("gx" + i) * 300, y: 250 + hash("gy" + i) * 200, w: 140, h: 28 } }), L.push(["c" + i, "g" + i]));
    }
    const after = apply(items, tidyLayout(items, [], L, {}));
    const crowd = (its: TidyItem[]) => {
      let c = 0;
      for (let i = 0; i < its.length; i++)
        for (let j = i + 1; j < its.length; j++) {
          const a = its[i].r, b = its[j].r;
          if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h) < 16) c++;
        }
      return c;
    };
    const m = tidyMetrics(after, L);
    expect(crowd(after)).toBe(0);
    expect(m.overlap).toBe(0);
    expect(m.through).toBeLessThanOrEqual(3);
    expect(m.shallow).toBeLessThanOrEqual(1);
  });
  it("四角の並べ替え: 1 つだけ長い名前があっても、ほかの列は広がらない", () => {
    const items: TidyItem[] = Array.from({ length: 19 }, (_, i) => ({ id: "n" + i, r: { x: 0, y: i * 40, w: i === 18 ? 600 : 150, h: 56 } }));
    const m = arrangeInOrder(items, items.map((i) => i.id), "grid", 16, 12);
    const xs = [...new Set([...m.values()].map((p) => p.x))].sort((a, b) => a - b);
    expect(xs.length).toBeGreaterThanOrEqual(2);
    for (let k = 1; k < xs.length; k++) expect(xs[k] - xs[k - 1]).toBe(166); // 150 + 16(長いのは最後の列)
  });
});

describe("整理: 放射状(2026-12-02)", () => {
  // 散らかった木: 真ん中 → 5 本 → それぞれ 2〜12 本 → いくつかにさらに子。文字の幅はばらばら、画像のような大きい箱も
  const tree = () => {
    const items: TidyItem[] = [{ id: "hub", r: { x: 400, y: 300, w: 130, h: 30 } }];
    const L: [string, string][] = [];
    const add = (id: string, parent: string, k: number) => {
      const big = hash("b" + id) > 0.85;
      items.push({ id, r: { x: 100 + hash("x" + id) * 800, y: 50 + hash("y" + id) * 600, w: big ? 240 : 60 + hash("w" + id) * 380, h: big ? 190 : 30 } });
      L.push([parent, id]);
      void k;
    };
    for (let i = 0; i < 5; i++) {
      add("a" + i, "hub", 0);
      const n = 2 + Math.floor(hash("n" + i) * 11);
      for (let j = 0; j < n; j++) {
        add("a" + i + "b" + j, "a" + i, 0);
        if (hash("c" + i + j) > 0.6) for (let m = 0; m < 3; m++) add("a" + i + "b" + j + "c" + m, "a" + i + "b" + j, 0);
      }
    }
    return { items, L };
  };
  it("離れすぎない(2026-12-03「離れすぎでしょ？」): 大きい枝があっても、小さい枝・葉は親の近くに", () => {
    // 真ん中 → 大きい枝 5 本(子 12 ずつ) + 葉 8 本。真ん中のまわりが混むので、前は葉まで大きい枝と同じ遠さだった
    const items: TidyItem[] = [{ id: "hub", r: { x: 0, y: 0, w: 120, h: 30 } }];
    const L: [string, string][] = [];
    for (let b = 0; b < 5; b++) {
      items.push({ id: "big" + b, r: { x: 300, y: b * 300, w: 100, h: 30 } });
      L.push(["hub", "big" + b]);
      for (let j = 0; j < 12; j++) (items.push({ id: `bc${b}_${j}`, r: { x: 500, y: b * 300 + j * 40, w: 120 + (j % 4) * 60, h: 30 } }), L.push(["big" + b, `bc${b}_${j}`]));
    }
    for (let j = 0; j < 8; j++) (items.push({ id: "leaf" + j, r: { x: -300, y: j * 40, w: 110, h: 30 } }), L.push(["hub", "leaf" + j]));
    const after = apply(items, tidyLayout(items, [], L, { gap: 12 }));
    const k = tidyMetrics(after, L);
    expect(k.cross + k.overlap + k.through).toBe(0);
    const c = (id: string) => {
      const r = after.find((i) => i.id === id)!.r;
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };
    const h = c("hub");
    const far = Math.max(...[...Array(8)].map((_, j) => Math.hypot(c("leaf" + j).x - h.x, c("leaf" + j).y - h.y)));
    expect(far).toBeLessThan(700); // 前は 875
  });
  it("線は交わらず、文字は重ならず、線が文字の上を通らない。真ん中は動かない", () => {
    const { items, L } = tree();
    const m = tidyLayout(items, [], L, { gap: 12 });
    const after = apply(items, m);
    const k = tidyMetrics(after, L);
    expect(k.cross).toBe(0);
    expect(k.overlap).toBe(0);
    expect(k.through).toBe(0);
    const hub = after.find((i) => i.id === "hub")!.r;
    expect(Math.abs(hub.x + hub.w / 2 - 465)).toBeLessThanOrEqual(1);
    expect(Math.abs(hub.y + hub.h / 2 - 315)).toBeLessThanOrEqual(1);
  });
  it("真ん中の子は、真ん中のまわりを一周する(左右だけでなく上下にも)", () => {
    const { items, L } = tree();
    const after = apply(items, tidyLayout(items, [], L, {}));
    const c = (id: string) => {
      const r = after.find((i) => i.id === id)!.r;
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };
    const h = c("hub");
    const quads = new Set([0, 1, 2, 3, 4].map((i) => {
      const p = c("a" + i);
      return (p.x >= h.x ? 1 : 0) + (p.y >= h.y ? 2 : 0);
    }));
    expect(quads.size).toBeGreaterThanOrEqual(3);
  });
  it("子は親より真ん中から遠い(外へ広がる)", () => {
    const { items, L } = tree();
    const after = apply(items, tidyLayout(items, [], L, {}));
    const c = (id: string) => {
      const r = after.find((i) => i.id === id)!.r;
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };
    const h = c("hub"), d = (id: string) => Math.hypot(c(id).x - h.x, c(id).y - h.y);
    for (const [p, ch] of L) if (p !== "hub") expect(d(ch)).toBeGreaterThan(d(p));
  });
});

describe("整理: 深い鎖でも止まらない(2026-12-03)", () => {
  it("40 段の鎖(各段に枝 2〜3 本)を 3 秒以内に、交差・重なりなしで", () => {
    const items: TidyItem[] = [{ id: "n0", r: { x: 0, y: 0, w: 200, h: 30 } }];
    const L: [string, string][] = [];
    let prev = "n0";
    for (let d = 1; d <= 40; d++) {
      const id = "n" + d;
      items.push({ id, r: { x: d * 30, y: d * 20, w: 160 + (d % 5) * 40, h: 30 } });
      L.push([prev, id]);
      for (let k = 0; k < 2 + (d % 2); k++) {
        const b = `b${d}_${k}`;
        items.push({ id: b, r: { x: d * 30 + k * 10, y: d * 20 + 40, w: 120 + k * 30, h: 30 } });
        L.push([id, b]);
      }
      prev = id;
    }
    const t0 = Date.now();
    const after = apply(items, tidyLayout(items, [], L, { gap: 12 }));
    expect(Date.now() - t0).toBeLessThan(3000);
    const k = tidyMetrics(after, L);
    expect(k.cross).toBe(0);
    expect(k.overlap).toBe(0);
  });
});

describe("線のラベルを含む整理", () => {
  it("長いラベルの線だけに余白を足し、短い線は近くに寄せる", () => {
    const items = [
      { id: "hub", r: { x: 0, y: 0, w: 80, h: 30 } },
      { id: "labeled", r: { x: 900, y: 0, w: 80, h: 30 } },
      { id: "plain", r: { x: -900, y: 0, w: 80, h: 30 } },
    ];
    const links: [string, string][] = [["hub", "labeled"], ["hub", "plain"]];
    const label = { from: "hub", to: "labeled", w: 200, h: 28, at: 0.25 };
    const placed = apply(items, tidyLayout(items, [], links, { gap: 16, labels: [label] }));
    const [hub, related, plain] = placed.map((i) => i.r);
    expect(tidyMetrics(placed, links).overlap).toBe(0);
    expect(Math.hypot(plain.x - hub.x, plain.y - hub.y)).toBeLessThan(180);
    const dx = related.x - hub.x, dy = related.y - hub.y;
    const clip = Math.min(44 / Math.abs(dx), 19 / Math.abs(dy), 1);
    const at = clip + (1 - 2 * clip) * label.at;
    const center = { x: hub.x + hub.w / 2 + dx * at, y: hub.y + hub.h / 2 + dy * at };
    for (const node of [hub, related, plain]) {
      expect(Math.abs(center.x - node.x - node.w / 2) >= (node.w + label.w) / 2 ||
        Math.abs(center.y - node.y - node.h / 2) >= (node.h + label.h) / 2).toBe(true);
    }
    expect(Math.hypot(dx, dy)).toBeLessThan(600);
  });
});

it("短い隙間で幅の大きいノードを含む網を詰めても、文字付きの線がつぶれない", () => {
  const items: TidyItem[] = [
    { id: "jiimonwm8a", r: { x: 321, y: 174, w: 120, h: 43 } },
    { id: "2vee9jvbik", r: { x: -70, y: 470, w: 120, h: 43 } },
    { id: "418168avb4", r: { x: -416, y: 404, w: 221, h: 43 } },
    { id: "7me8hh7isg", r: { x: -184, y: 78, w: 383, h: 28 } },
    { id: "mmmucagej9", r: { x: 212, y: 43, w: 340, h: 28 } },
    { id: "fa328e8dkw", r: { x: 160, y: 276, w: 279, h: 28 } },
    { id: "fotyrthidh", r: { x: -406, y: 18, w: 369, h: 28 } },
    { id: "byzslk2de1", r: { x: -24, y: -461, w: 179, h: 43 } },
    { id: "4zrqmen7ur", r: { x: -827, y: 204, w: 549, h: 28 } },
    { id: "9k9ni9px4z", r: { x: -152, y: 392, w: 459, h: 28 } },
    { id: "4iuw745g7k", r: { x: 388, y: 90, w: 414, h: 28 } },
    { id: "fw20l0o2fx", r: { x: -529, y: -464, w: 429, h: 28 } },
  ];
  const pairs: [number, number][] = [[0, 2], [1, 2], [3, 4], [3, 5], [3, 6], [3, 7], [3, 8], [3, 9], [3, 10], [3, 11], [4, 0], [5, 1], [6, 2], [8, 2], [9, 1], [10, 0], [11, 7]];
  const links: [string, string][] = pairs.map(([a, b]) => [items[a].id, items[b].id]);
  const labels = links.slice(0, 2).map(([from, to], i) => ({ from, to, w: i ? 90 : 149, h: 28 }));
  const after = apply(items, tidyLayout(items, [], links, { gap: 12, labels }));
  const height = (xs: TidyItem[]) => Math.max(...xs.map((x) => x.r.y + x.r.h)) - Math.min(...xs.map((x) => x.r.y));
  expect(height(after)).toBeLessThan(height(items) * 0.72);
  expect(tidyMetrics(after, links)).toMatchObject({ overlap: 0, shallow: 0 });
});
