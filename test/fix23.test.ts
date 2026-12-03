// 修正23: 長い文の折り返しの見積もりと、島を詰める
import { describe, expect, it } from "vitest";
import { isLongText, wrappedSize, WRAP_W } from "../src/core/textwrap";
import { packIslands } from "../src/core/pack";

describe("折り返し(修正23)", () => {
  it("短い文はそのまま、長い文は 480px で折り返して行が増える", () => {
    expect(isLongText("短い")).toBe(false);
    const long = "あ".repeat(100);
    expect(isLongText(long)).toBe(true);
    const s = wrappedSize(long);
    expect(s.w).toBeLessThanOrEqual(WRAP_W);
    expect(s.h).toBeGreaterThan(wrappedSize("あ").h * 3);
  });
  it("改行はそのまま行になる", () => {
    expect(wrappedSize("a\nb\nc").h).toBe(3 * 23 + 6);
  });
});

describe("島を詰める(修正23)", () => {
  const box = (id: string, x: number, y: number) => ({ id, r: { x, y, w: 100, h: 30 } });
  it("横一列に遠く並んだ島を、読む順のまま棚に詰める。島の中の形は変えない", () => {
    const items = [box("a", 0, 0), box("b", 0, 60), ...Array.from({ length: 20 }, (_, i) => box("s" + i, 2000 + i * 3000, 0))];
    const m = packIslands(items, [["a", "b"]], { gap: 40 });
    const at = (id: string) => m.get(id) ?? items.find((i) => i.id === id)!.r;
    const right = Math.max(...items.map((i) => at(i.id).x + 100));
    expect(right).toBeLessThan(2000);
    expect(at("b").y - at("a").y).toBe(60);
    expect(at("a").x - at("b").x).toBe(0);
    // 読む順: s0 は s1 より前(同じ段なら左、次の段なら下)
    const order = Array.from({ length: 20 }, (_, i) => at("s" + i));
    for (let i = 1; i < order.length; i++) expect(order[i].y > order[i - 1].y || order[i].x > order[i - 1].x).toBe(true);
  });
  it("島が 1 つなら動かさない", () => {
    expect(packIslands([box("a", 0, 0), box("b", 500, 0)], [["a", "b"]], { gap: 40 }).size).toBe(0);
  });
});

import { tempDir, openVault } from "./helpers";
import { newVersion, versionOf } from "../src/core/versions";
import { ensureDayBranches, dayBranches, DAY_BRANCHES } from "../src/core/dayboard";
import { ROOT_ID } from "../src/core/types";

describe("版の手順(修正23)", () => {
  it("今の物を「〇〇1」に、同じ物を引用した「〇〇2」を横に作る。前の版の並びは変わらない", async () => {
    const t = tempDir();
    try {
      const { v } = await openVault(t.dir);
      const g = v.create({ type: "group", title: "数珠", group: ROOT_ID, x: 0, y: 0 }).id;
      const a = v.create({ type: "text", title: "a", group: g, x: 10, y: 20 }).id;
      const b = v.create({ type: "text", title: "b", group: g, x: 300, y: 20 }).id;
      v.addLink(a, b);
      const r = newVersion(v, ROOT_ID, g);
      expect(v.get(g)!.title).toBe("数珠1");
      expect(r.group.title).toBe("数珠2");
      expect(v.itemPos(ROOT_ID, r.group.id)).toBeTruthy();
      expect(v.itemPos(g, r.group.id)).toBeNull();
      expect(v.isRefIn(r.group.id, a) && v.isRefIn(r.group.id, b)).toBe(true);
      expect(v.itemPos(r.group.id, a)).toMatchObject({ x: 10, y: 20 });
      v.move(r.group.id, [{ id: a, x: 999, y: 999 }]);
      expect(v.itemPos(g, a)).toMatchObject({ x: 10, y: 20 });
      expect(v.findLine(g, r.group.id)?.link.kind).toBe("arrow");
      expect(r.changes.title).toBe("何が変わったか:");
      // 次は 3
      expect(newVersion(v, ROOT_ID, r.group.id).group.title).toBe("数珠3");
      // 末尾が数字の題・日付ボード
      const f = v.create({ type: "group", title: "修正22", group: ROOT_ID, x: 0, y: 300 }).id;
      v.create({ type: "text", title: "x", group: f, x: 0, y: 0 });
      expect(newVersion(v, ROOT_ID, f).group.title).toBe("修正22（版2）");
      expect(v.get(f)!.title).toBe("修正22（版1）");
      const d = v.create({ type: "group", title: "2026-12-04", group: ROOT_ID, x: 0, y: 600 }).id;
      v.create({ type: "text", title: "y", group: d, x: 0, y: 0 });
      const d2 = newVersion(v, ROOT_ID, d).group;
      expect(d2.title).toBe("2026-12-04");
      expect(v.get(d)!.title).toBe("2026-12-04（版1）");
      expect(versionOf(v, d2.id)).toEqual({ base: "2026-12-04", n: 2 });
      const d3 = newVersion(v, ROOT_ID, d2.id).group;
      expect(d3.title).toBe("2026-12-04");
      expect(v.get(d2.id)!.title).toBe("2026-12-04（版2）");
    } finally {
      t.cleanup();
    }
  });
});

describe("日付ボードの 5 つの枝(修正23)", () => {
  it("中心(日付)から 5 つの枝。2 回目は増やさない", async () => {
    const t = tempDir();
    try {
      const { v } = await openVault(t.dir);
      const day = v.create({ type: "group", title: "2026-12-05", group: ROOT_ID, x: 0, y: 0 }).id;
      const c = ensureDayBranches(v, day)!;
      expect(v.get(c)!.title).toBe("12月5日(土)");
      const br = dayBranches(v, day)!;
      expect(Object.keys(br.branches).sort()).toEqual([...DAY_BRANCHES].sort());
      expect(ensureDayBranches(v, day)).toBe(c);
      expect(v.itemsOf(day).length).toBe(6);
    } finally {
      t.cleanup();
    }
  });
});
