// 図解(2026-12-09 利用者「簡単に図解を作れる仕組み」): 短い書き方から SVG を描き、add_diagram で画像として置く
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAiTool, type AiHost } from "../src/core/aitools";
import { guessKind, parseFlow, parseTable, parseTree, renderDiagram, type DiagramSpec } from "../src/core/diagram";
import { ROOT_ID } from "../src/core/types";
import type { Vault } from "../src/core/vault";
import { openVault, tempDir } from "./helpers";

const SAMPLES: Record<string, DiagramSpec> = {
  flow: { title: "紙のPKMの流れ", text: "ジャーナリング -> 別紙（IDは後で） : 長くなりそう\nジャーナリング -> T : キーワード\n別紙（IDは後で） -> M : 統合\nT -> M\n*一つの理論* <-> M" },
  tree: { title: "統合のために", text: "統合のために\n  位置づけ\n    自由自在のためにと入れ子\n  問い\n    一つの視点は可能か\n    下位を意識したままか\n  方法\n    紙のPKM\n    - Mの網" },
  cycle: { kind: "cycle", title: "知識の循環", text: "中心: 内在化\n明示化\n比較\n関係づけ\n展開" },
  table: { title: "役割分担", text: "| 場所 | 役割 | 例 |\n|---|---|---|\n| ジャーナリング | 経緯 | A1, A2 |\n| T | 分類 | 習慣 A3 |\n| M | 統合 | 2A-M |" },
  venn: { title: "重なり", text: "自由自在のために: 思考術, 瞑想\n統合のために: 教科書, PKM\n自由自在のために&統合のために: 一つの理論" },
  bars: { title: "例", text: "睡眠: 7.5 時間\n勉強: 3 時間\n散歩: 0.5 時間", note: "例示用の数値" },
};

describe("書き方を読む", () => {
  it("flow: 矢印・連鎖・ラベル・両向き・矢印なし", () => {
    const f = parseFlow("A -> B -> C : 理由\nC <-> D\nD -- E\nF");
    expect(f.nodes).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect(f.edges).toEqual([
      { from: "A", to: "B", label: undefined, head: "end" },
      { from: "B", to: "C", label: "理由", head: "end" },
      { from: "C", to: "D", label: undefined, head: "both" },
      { from: "D", to: "E", label: undefined, head: "none" },
    ]);
  });
  it("flow: 矢印の無い並びは手順としてつなぐ", () => {
    expect(parseFlow("計画\n実践\n振り返り").edges.map((e) => [e.from, e.to])).toEqual([["計画", "実践"], ["実践", "振り返り"]]);
  });
  it("tree: 字下げ・全角空白・箇条書き", () => {
    const t = parseTree("根\n  子1\n　　孫\n  - 子2");
    expect(t.nodes).toEqual(["根", "子1", "孫", "子2"]);
    expect(t.edges).toEqual([[0, 1], [1, 2], [0, 3]]);
  });
  it("折り返しで、閉じ括弧を行頭に置かない", async () => {
    const { wrap, estimateWidth } = await import("../src/core/diagram");
    const ls = wrap("どう作るか（チャンク化？）", estimateWidth("どう作るか（チャンク化？", 16), 16, estimateWidth);
    expect(ls.every((l) => !/^[)）]/.test(l))).toBe(true);
    expect(ls.join("")).toBe("どう作るか（チャンク化？）");
  });
  it("table: 区切り行は無視", () => {
    expect(parseTable("|a|b|\n|---|---|\n|1|2|")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("種類を推す", () => {
    expect(guessKind("A -> B")).toBe("flow");
    expect(guessKind("a | b\n1 | 2")).toBe("table");
    expect(guessKind("根\n  子")).toBe("tree");
    expect(guessKind("睡眠: 7 時間\n勉強: 3")).toBe("bars");
    expect(guessKind("A: x\nA&B: y")).toBe("venn");
  });
});

describe("描く", () => {
  for (const [kind, spec] of Object.entries(SAMPLES)) {
    it(`${kind}: 正しい SVG を返し、中身の文字を含む`, () => {
      const d = renderDiagram(spec);
      expect(d.kind).toBe(kind);
      expect(d.svg.startsWith("<svg")).toBe(true);
      expect(d.width).toBeGreaterThan(100);
      expect(d.height).toBeGreaterThan(60);
      expect(d.svg).not.toMatch(/NaN|undefined/);
      expect(d.svg).toContain(spec.title!);
      if (process.env.DIAGRAM_OUT) {
        mkdirSync(process.env.DIAGRAM_OUT, { recursive: true });
        writeFileSync(`${process.env.DIAGRAM_OUT}/${kind}.svg`, d.svg);
      }
    });
  }
  it("文字はエスケープされる", () => {
    expect(renderDiagram({ text: "a<b -> c&d" }).svg).toContain("a&lt;b");
  });
});

describe("add_diagram", () => {
  let t: ReturnType<typeof tempDir>;
  let v: Vault;
  let got: string[];
  beforeEach(async () => {
    t = tempDir();
    ({ v } = await openVault(t.dir));
    got = [];
  });
  afterEach(() => t.cleanup());
  const host = (extra: Partial<AiHost> = {}): AiHost => ({
    v,
    size: () => ({ w: 120, h: 30 }),
    fetchImage: async (url) => (got.push(url), { rel: "assets/20261209-aa-zu.jpg", name: "zu.jpg" }),
    ...extra,
  });

  it("JPG にして置き、説明する物へ線を引き、書き方を残す", async () => {
    const hub = v.withEditSource("ai", () => v.create({ type: "text", group: ROOT_ID, title: "統合のために", x: 0, y: 0 }));
    let svgSeen = "";
    const r = await runAiTool(host({ rasterize: async (svg) => ((svgSeen = svg), "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD") }), "add_diagram", {
      board_id: ROOT_ID, title: "流れ", text: "A -> B", link_to: hub.id, link_label: "図",
    });
    expect(r.isError).toBeFalsy();
    const out = JSON.parse(r.text);
    expect(out.format).toBe("jpg");
    expect(svgSeen).toContain("<svg");
    expect(got[0]).toMatch(/^data:image\/jpeg;base64,.*#name=.*\.jpg$/);
    const n = v.get(out.id)!;
    expect(n.file).toBe("assets/20261209-aa-zu.jpg");
    expect(n.title).toBe("流れ");
    expect(n.extra.diagram).toMatchObject({ kind: "flow", text: "A -> B" });
    expect(v.findLine(hub.id, n.id)?.link.label).toBe("図");
    expect(v.itemPos(ROOT_ID, n.id)?.w).toBeGreaterThanOrEqual(320);
  });

  it("JPG にできない所では SVG のまま保存する", async () => {
    const r = await runAiTool(host(), "add_diagram", { board_id: ROOT_ID, text: "a | b\n1 | 2" });
    expect(JSON.parse(r.text)).toMatchObject({ kind: "table", format: "svg" });
    expect(got[0]).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("おかしな入力は、何も足さずに断る", async () => {
    const before = v.nodes.size;
    for (const a of [{ board_id: ROOT_ID, text: "  " }, { board_id: ROOT_ID, text: "A", kind: "pie" }, { board_id: "nope", text: "A" }, { board_id: ROOT_ID, text: "A", link_to: "nope" }]) {
      expect((await runAiTool(host(), "add_diagram", a)).isError).toBe(true);
    }
    expect(v.nodes.size).toBe(before);
  });
});
