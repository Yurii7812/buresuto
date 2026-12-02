// 日記の「今日、意識したいこと」の引き継ぎ(2026-12-03 修正21)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ATTENTION_TITLE, attentionItems, attentionOf, carryAttention, ensureAttention, previousAttentionDay, setAttention } from "../src/core/attention";
import { ROOT_ID } from "../src/core/types";
import type { Vault } from "../src/core/vault";
import { openVault, tempDir } from "./helpers";

let t: ReturnType<typeof tempDir>;
let v: Vault;
beforeEach(async () => {
  t = tempDir();
  ({ v } = await openVault(t.dir));
});
afterEach(() => t.cleanup());

const mkDay = (date: string) => v.create({ type: "group", title: date, group: ROOT_ID, x: 0, y: 0 }).id;

describe("意識したいことの引き継ぎ", () => {
  it("新しい日の見出しを置くと、直前の日の意識項目が、引用と線ごと写る。過去の日は、あとの変更で変わらない。元のノードは複製も変更もしない", () => {
    const theme = v.create({ type: "group", title: "テーマ", group: ROOT_ID, x: 0, y: 0 }).id;
    const a = v.create({ type: "text", title: "呼吸を意識する", group: theme, x: 0, y: 0 }).id;
    const b = v.create({ type: "text", title: "言い切らない", group: theme, x: 0, y: 50 }).id;
    const c = v.create({ type: "text", title: "ゆっくり話す", group: theme, x: 0, y: 100 }).id;
    const d1 = mkDay("2026-12-01"), d2 = mkDay("2026-12-02");
    const days = [{ id: d1, date: "2026-12-01" }, { id: d2, date: "2026-12-02" }];
    expect(setAttention(v, d1, a, true, days)).toBe(true);
    setAttention(v, d1, b, true, days);
    expect(attentionItems(v, d1).sort()).toEqual([a, b].sort());
    expect(v.get(attentionOf(v, d1)!)!.title).toBe(ATTENTION_TITLE);
    // 新しい日
    const h2 = ensureAttention(v, d2, days);
    expect(attentionItems(v, d2).sort()).toEqual([a, b].sort());
    expect(v.isRefIn(d2, a)).toBe(true);
    expect(v.get(h2)!.links.map((l) => l.to).sort()).toEqual([a, b].sort());
    // 今日の変更(c を足す・a を外す)は、過去の日に響かない。次の日は今日のものを引き継ぐ
    setAttention(v, d2, c, true, days);
    setAttention(v, d2, a, false, days);
    expect(attentionItems(v, d2).sort()).toEqual([b, c].sort());
    expect(attentionItems(v, d1).sort()).toEqual([a, b].sort());
    expect(v.isRefIn(d1, a)).toBe(true);
    expect(v.isRefIn(d2, a)).toBe(false);
    const d3 = mkDay("2026-12-05"); // 3〜4 日は空白
    const days3 = [...days, { id: d3, date: "2026-12-05" }];
    ensureAttention(v, d3, days3);
    expect(attentionItems(v, d3).sort()).toEqual([b, c].sort());
    // 元のノードは 1 つのまま・線も付いていない(線は見出しの側)
    expect(v.get(a)!.links).toEqual([]);
    expect([...v.nodes.values()].filter((n) => n.title === "呼吸を意識する")).toHaveLength(1);
  });

  it("その日に書いた「どう意識したか」の記録は引き継がない。見出しの無い日・同じ日は飛ばす", () => {
    const a = v.create({ type: "text", title: "呼吸を意識する", group: ROOT_ID, x: 0, y: 0 }).id;
    const d1 = mkDay("2026-12-01"), d2 = mkDay("2026-12-02"), d3 = mkDay("2026-12-03");
    const days = [{ id: d1, date: "2026-12-01" }, { id: d2, date: "2026-12-02" }, { id: d3, date: "2026-12-03" }];
    setAttention(v, d1, a, true, days);
    // 記録 = 項目へ線をつないだ文字(線は記録の側から)
    const note = v.create({ type: "text", title: "朝、少しできた", group: d1, x: 0, y: 300 }).id;
    v.addLink(note, a, "line");
    // d2 は見出しなし(別の記録だけ)。d3 は d1 から引き継ぐ
    v.create({ type: "text", title: "別の記録", group: d2, x: 0, y: 0 });
    expect(previousAttentionDay(v, days, "2026-12-03", d3)).toBe(d1);
    ensureAttention(v, d3, days);
    expect(attentionItems(v, d3)).toEqual([a]);
    expect(v.itemsOf(d3).some((i) => v.get(i.id)?.title === "朝、少しできた")).toBe(false);
    expect(carryAttention(v, d1, d3)).toBe(0); // 二度写さない
  });

  it("引用の色(その日だけの色)も写る。外すと、その日の引用と線がなくなる", () => {
    const a = v.create({ type: "text", title: "言い切らない", group: ROOT_ID, x: 0, y: 0 }).id;
    const d1 = mkDay("2026-12-01"), d2 = mkDay("2026-12-02");
    const days = [{ id: d1, date: "2026-12-01" }, { id: d2, date: "2026-12-02" }];
    setAttention(v, d1, a, true, days);
    v.setRefLook(d1, a, { fill: 3 });
    ensureAttention(v, d2, days);
    expect(v.get(d2)!.refs.find((r) => r.id === a)!.fill).toBe(3);
    setAttention(v, d2, a, false, days);
    expect(v.get(d2)!.refs).toHaveLength(0);
    expect(v.get(attentionOf(v, d2)!)!.links).toHaveLength(0);
    expect(attentionItems(v, d1)).toEqual([a]);
    // 1 回の Ctrl+Z で戻る
    v.undo();
    expect(attentionItems(v, d2)).toEqual([a]);
  });
});
