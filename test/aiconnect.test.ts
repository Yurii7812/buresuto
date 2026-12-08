// AI につなぐ(2026-12-03): MCP の受け答えと、道具の中身
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAiTool, type AiHost } from "../src/core/aitools";
import { handleMcp } from "../src/core/mcp";
import { tidyMetrics } from "../src/core/tidy";
import { ROOT_ID } from "../src/core/types";
import type { Vault } from "../src/core/vault";
import { openVault, tempDir } from "./helpers";

let t: ReturnType<typeof tempDir>;
let v: Vault;
let fetched: string[];
const host = (): AiHost => ({
  v,
  size: (_g, id) => {
    const n = v.get(id)!;
    return n.file ? { w: 240, h: 180 } : { w: 16 + n.title.length * 15, h: 30 };
  },
  fetchImage: async (url) => {
    if (url.includes("broken")) throw new Error("HTTP 404");
    fetched.push(url);
    return { rel: "assets/20261203-abc-" + url.split("/").pop(), name: url.split("/").pop()! };
  },
});
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await runAiTool(host(), name, args);
  return { ...r, json: r.isError ? null : JSON.parse(r.text) };
};

beforeEach(async () => {
  t = tempDir();
  ({ v } = await openVault(t.dir));
  fetched = [];
});
afterEach(() => t.cleanup());

it("returns source-specific edits after an explicitly saved review checkpoint", async () => {
  let checkpoint: string | null = null;
  const recentReview = {
    read: async () => checkpoint,
    write: async (at: string) => { checkpoint = at; },
  };
  const node = v.create({ type: "note", title: "原案", body: "本文", group: ROOT_ID, x: 0, y: 0 });
  const since = node.created;
  await runAiTool({ ...host(), recentReview }, "mark_recent_items_seen", { reviewed_through: since });
  await call("update_items", { updates: [{ id: node.id, title: "追記済み" }] });
  const query = await runAiTool({ ...host(), recentReview }, "recent_items", { since_last_check: true, source: "ai" });
  expect(JSON.parse(query.text).items).toEqual([expect.objectContaining({
    id: node.id, edits: { ai: expect.objectContaining({ content: { title: { before: "原案", after: "追記済み" } } }) },
  })]);
  const created = await call("recent_items", { order: "created", source: "human" });
  expect(created.json.items.map((item: { id: string }) => item.id)).toContain(node.id);
});

describe("MCP の受け答え", () => {
  const exec = async (name: string, args: Record<string, unknown>) => runAiTool(host(), name, args);
  it("initialize は版を合わせ、道具を持つと答える。通知には答えない", async () => {
    const r = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } } }, exec, "0.3.0")) as { result: { protocolVersion: string; capabilities: { tools: unknown }; instructions: string } };
    expect(r.result.protocolVersion).toBe("2025-03-26");
    expect(r.result.capabilities.tools).toBeTruthy();
    expect(r.result.instructions).toContain("board");
    expect(await handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, exec, "0.3.0")).toBeNull();
  });
  it("tools/list と tools/call。知らない道具・知らない呼び出しは JSON-RPC の誤り", async () => {
    const l = (await handleMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, exec, "0")) as { result: { tools: { name: string; inputSchema: unknown }[] } };
    expect(l.result.tools.map((x) => x.name)).toEqual(expect.arrayContaining(["list_boards", "read_board", "add_items", "tidy", "move_items"]));
    const c = (await handleMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_boards", arguments: {} } }, exec, "0")) as { result: { content: { text: string }[]; isError: boolean } };
    expect(c.result.isError).toBe(false);
    expect(JSON.parse(c.result.content[0].text).id).toBe(ROOT_ID);
    const bad = (await handleMcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } }, exec, "0")) as { error: { code: number } };
    expect(bad.error.code).toBe(-32602);
    const nm = (await handleMcp({ jsonrpc: "2.0", id: 5, method: "foo/bar" }, exec, "0")) as { error: { code: number } };
    expect(nm.error.code).toBe(-32601);
    const batch = (await handleMcp([{ jsonrpc: "2.0", id: 6, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }], exec, "0")) as unknown[];
    expect(batch).toHaveLength(1);
  });
});

describe("AI への最初の説明", () => {
  it("作業の前に AI操作マニュアルを読むこと・「BURESUTOの修正」の意味(開いている修正をやる)を伝える(2026-12-03 修正21)", async () => {
    const { AI_INSTRUCTIONS } = await import("../src/core/aitools");
    expect(AI_INSTRUCTIONS).toContain("AI操作マニュアル");
    expect(AI_INSTRUCTIONS).toContain("BURESUTOの修正をやっておいて");
    expect(AI_INSTRUCTIONS).toContain("AI向け：ここから読む");
    expect(AI_INSTRUCTIONS).toContain("AIの対応:");
    expect(AI_INSTRUCTIONS).toContain("YOU group it");
    expect(AI_INSTRUCTIONS).not.toContain("is the user's decision");
  });

  it("read_overview は AI操作マニュアルと入口ノートを read_first として最初に返す(2026-12-09 修正35)", async () => {
    const { AI_INSTRUCTIONS } = await import("../src/core/aitools");
    expect(AI_INSTRUCTIONS).toContain("ここから読む");
    expect(AI_INSTRUCTIONS).toContain("read_first");
    const manual = v.create({ type: "group", title: "AI操作マニュアル", group: ROOT_ID, x: 0, y: 0 });
    const entry = v.create({ type: "note", title: "ここから読む：AI操作マニュアルの読み方と全体地図", group: manual.id, x: 0, y: 0 });
    const r = (await call("read_overview", {})).json as { read_first?: { manual: { id: string }; entry?: { id: string } } };
    expect(r.read_first?.manual.id).toBe(manual.id);
    expect(r.read_first?.entry?.id).toBe(entry.id);
  });
});

describe("置き場所の無い物の並べ方", () => {
  it("1 件ずつ何度書いても、ボードが横へ伸びない(下へ足す)(2026-12-09)", async () => {
    const day = v.create({ type: "group", title: "2026-12-05", group: ROOT_ID, x: 0, y: 0 });
    v.create({ type: "text", title: "2026-12-05 の記録", group: day.id, x: 0, y: 0 });
    for (let i = 0; i < 12; i++) await call("add_items", { board_id: day.id, items: [{ title: `私：${i} 件目の実況の書き込み。長めの文で幅を取る` }] });
    const items = v.itemsOf(day.id);
    const xs = items.map((m) => m.x);
    expect(items.length).toBe(13);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1500);
  });
});

describe("AI の道具", () => {
  it("孤立する新規ノードは所属先に接続する", async () => {
    const group = v.create({ type: "group", title: "記録", group: ROOT_ID, x: 0, y: 0 });
    const r = await call("add_items", {
      board_id: group.id,
      items: [{ key: "note", title: "メモ" }],
      links: [{ from: "note", to: "note" }],
    });
    const id = r.json.added[0].id;
    expect(v.findLine(group.id, id)).not.toBeNull();
    expect(v.findLine(id, id)).toBeNull();
  });

  it("同じ ID の複数所属を追加し、再実行しても複製しない", async () => {
    const diary = v.create({ type: "group", title: "日記", group: ROOT_ID, x: 0, y: 0 });
    const topic = v.create({ type: "group", title: "数珠", group: ROOT_ID, x: 200, y: 0 });
    const item = v.create({ type: "text", title: "左手にかける", group: diary.id, x: 0, y: 0 });
    const args = { board_id: topic.id, id: item.id };
    expect((await call("add_membership", args)).json.placement).toBe("member");
    expect((await call("add_membership", args)).json.placement).toBe("member");
    expect(v.parentsOf(item.id).sort()).toEqual([diary.id, topic.id].sort());
    expect(v.itemsOf(topic.id)).toHaveLength(1);
    expect((await call("add_membership", { board_id: diary.id, id: diary.id })).isError).toBe(true);
    v.undo();
    expect(v.parentsOf(item.id)).toEqual([diary.id]);
  });

  it("木を 1 回で足す: 鍵で線を結び、画像は取ってきて画像のノードに。1 回の Ctrl+Z で全部戻る", async () => {
    const hub = v.create({ type: "text", title: "数珠", group: ROOT_ID, x: 0, y: 0 });
    const depth = v.undoDepth();
    const r = await call("add_items", {
      board_id: ROOT_ID,
      items: [
        { key: "g", title: "使い方", fill: 4 },
        { key: "a", title: "左手にかける" },
        { key: "b", title: "1 回唱えるごとに 1 珠送る" },
        { key: "img", image_url: "https://upload.wikimedia.org/x/Juzu.jpg", title: "数珠の写真" },
      ],
      links: [
        { from: hub.id, to: "g" },
        { from: "g", to: "a" },
        { from: "g", to: "b" },
        { from: "g", to: "img", kind: "arrow", label: "写真" },
      ],
    });
    expect(r.isError).toBeFalsy();
    const ids = Object.fromEntries((r.json.added as { key: string; id: string }[]).map((x) => [x.key, x.id]));
    expect(v.get(ids.g)!.fill).toBe(4);
    expect(v.get(ids.img)!.file).toBe("assets/20261203-abc-Juzu.jpg");
    expect(fetched).toEqual(["https://upload.wikimedia.org/x/Juzu.jpg"]);
    expect(v.findLine(hub.id, ids.g)).toBeTruthy();
    const l = v.findLine(ids.g, ids.img)!;
    expect(l.link.kind).toBe("arrow");
    expect(l.link.label).toBe("写真");
    // 並びは重ならない
    const items = v.itemsOf(ROOT_ID).map((m) => ({ id: m.id, r: { x: m.x, y: m.y, ...host().size(ROOT_ID, m.id) } }));
    const links = items.flatMap((i) => v.get(i.id)!.links.map((l) => [i.id, l.to] as [string, string]));
    expect(tidyMetrics(items, links).overlap).toBe(0);
    // 元の物は動かない
    expect(v.itemPos(ROOT_ID, hub.id)).toMatchObject({ x: 0, y: 0 });
    expect(v.undoDepth()).toBe(depth + 1);
    v.undo();
    expect(v.get(ids.g)).toBeUndefined();
    expect(v.itemsOf(ROOT_ID).map((m) => m.id)).toEqual([hub.id]);
  });

  it("新しいボードの中へ(inside)。今あるボードの中へも", async () => {
    const r = await call("add_items", {
      board_id: ROOT_ID,
      items: [
        { key: "B", type: "board", title: "数珠の周辺知識" },
        { key: "h", title: "周辺知識", inside: "B", fill: 1 },
        { key: "x", title: "108 の意味", inside: "B" },
        { key: "n", type: "note", title: "メモ", body: "# 本文\nいろいろ", inside: "B" },
      ],
      links: [{ from: "h", to: "x" }],
    });
    expect(r.isError).toBeFalsy();
    const ids = Object.fromEntries((r.json.added as { key: string; id: string }[]).map((x) => [x.key, x.id]));
    expect(v.get(ids.B)!.type).toBe("group");
    expect(v.itemsOf(ids.B).map((m) => m.id).sort()).toEqual([ids.h, ids.x, ids.n].sort());
    expect(v.itemsOf(ROOT_ID).map((m) => m.id)).toEqual([ids.B]);
    expect(v.get(ids.n)!.body).toBe("# 本文\nいろいろ");
    const r2 = await call("add_items", { board_id: ROOT_ID, items: [{ title: "あとから", inside: ids.B }] });
    expect(v.itemsOf(ids.B)).toHaveLength(4);
    expect(r2.isError).toBeFalsy();
  });

  it("画像が取れなければ何も足さずに誤りを返す。無い id・同じ鍵も誤り", async () => {
    const r = await call("add_items", { board_id: ROOT_ID, items: [{ title: "a" }, { image_url: "https://x/broken.png" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("404");
    expect(v.itemsOf(ROOT_ID)).toHaveLength(0);
    expect((await call("add_items", { board_id: "nope", items: [{ title: "a" }] })).isError).toBe(true);
    expect((await call("add_items", { board_id: ROOT_ID, items: [{ key: "a", title: "1" }, { key: "a", title: "2" }] })).isError).toBe(true);
    expect((await call("add_items", { board_id: ROOT_ID, items: [{ title: "1" }], links: [{ from: "zzz", to: "yyy" }] })).isError).toBe(true);
    expect(v.itemsOf(ROOT_ID)).toHaveLength(0);
  });

  it("読む: ボードの一覧・ボードの中身・検索・1 つ", async () => {
    const g = v.create({ type: "group", title: "数珠制作", group: ROOT_ID, x: 0, y: 0 });
    const a = v.create({ type: "text", title: "ゴム紐", group: g.id, x: 10, y: 20, fill: 4 });
    const b = v.create({ type: "note", title: "作り方", body: "ゴムを通す", group: g.id, x: 200, y: 20 });
    v.addLink(a.id, b.id, "arrow");
    const lb = await call("list_boards", {});
    expect(lb.json.boards[0]).toMatchObject({ id: g.id, title: "数珠制作", items: 2 });
    const rb = await call("read_board", { board_id: g.id });
    expect(rb.json.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.id, title: "ゴム紐", fill: 4, x: 10, y: 20 }), expect.objectContaining({ id: b.id, type: "note", body: "ゴムを通す" })]));
    expect(rb.json.lines).toEqual([{ from: a.id, to: b.id, kind: "arrow" }]);
    const s = await call("search", { query: "ゴム" });
    expect(s.json.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const ri = await call("read_item", { id: b.id });
    expect(ri.json).toMatchObject({ title: "作り方", body: "ゴムを通す", boards: [g.id] });
    expect((await call("read_board", { board_id: a.id })).isError).toBe(true);
  });

  it("直す・線・移す・消す・整理", async () => {
    const g = v.create({ type: "group", title: "箱", group: ROOT_ID, x: 0, y: 0 });
    const ids = ["中心", "あ", "い", "う", "え"].map((t, i) => v.create({ type: "text", title: t, group: ROOT_ID, x: 300 + i * 7, y: 300 + i * 5 }).id);
    expect((await call("update_items", { updates: [{ id: ids[0], title: "真ん中", fill: 1 }] })).isError).toBeFalsy();
    expect(v.get(ids[0])).toMatchObject({ title: "真ん中", fill: 1 });
    await call("link", { add: ids.slice(1).map((x) => ({ from: ids[0], to: x })) });
    expect(v.get(ids[0])!.links).toHaveLength(4);
    await call("link", { remove: [{ a: ids[4], b: ids[0] }] });
    expect(v.get(ids[0])!.links).toHaveLength(3);
    const td = await call("tidy", { board_id: ROOT_ID, ids: ids.slice(0, 4) });
    expect(td.json.moved).toBeGreaterThan(0);
    const mv = await call("move_items", { ids: [ids[4]], from_board: ROOT_ID, to_board: g.id });
    expect(mv.isError).toBeFalsy();
    expect(v.parentsOf(ids[4])).toEqual([g.id]);
    await call("delete_items", { ids: [ids[4]] });
    expect(v.get(ids[4])).toBeUndefined();
    v.undo();
    expect(v.get(ids[4])).toBeTruthy();
  });
});

describe("入口(HTTP)", () => {
  it("鍵の URL でだけ答える。ほかのページ(Origin)からは断る。外へのトンネルは試験では開かない", async () => {
    process.env.BURESUTO_TEST = "1";
    const { AiConnect } = await import("../src/main/aiconnect");
    const infos: unknown[] = [];
    const s = new AiConnect(t.dir, "0.3.0", async (name) => ({ text: "ran " + name }), (i) => infos.push(i));
    const info = await s.start("secretKEY", true);
    try {
      expect(info.local).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/secretKEY$/);
      expect(info.public).toBeNull();
      expect(info.tunnelError).toBeTruthy();
      const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
      const r = await post(info.local!, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_boards", arguments: {} } });
      expect(r.status).toBe(200);
      expect(((await r.json()) as { result: { content: { text: string }[] } }).result.content[0].text).toBe("ran list_boards");
      expect((await post(info.local!, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
      expect((await post(info.local!.replace("secretKEY", "wrong"), { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
      expect((await post(info.local!, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" })).status).toBe(403);
      const bearer = await post(info.local!.replace("/secretKEY", ""), { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: "Bearer secretKEY" });
      expect(bearer.status).toBe(200);
      expect((await fetch(info.local!)).status).toBe(405);
    } finally {
      await s.stop();
    }
    expect(s.info.on).toBe(false);
  });
});

// この組み合わせでは /bin/sh のスクリプトを実行ファイルとして起動する。
describe.skipIf(process.platform === "win32")("URL を変わらないようにする(ngrok、POSIX の代替実行ファイル)", () => {
  it("ngrok の鍵とドメインで開き、ngrok が出した URL が答えるまで待ってから見せる。fixed になる", async () => {
    const { writeFileSync, chmodSync, readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { AiConnect, normalizeDomain } = await import("../src/main/aiconnect");
    expect(normalizeDomain(" https://Abc-1.ngrok-free.app/ ")).toBe("abc-1.ngrok-free.app");
    // ngrok のふり: 受け取った引数を書き残し、「started tunnel」と、転送先(このPCの入口)をそのまま URL として出す
    const log = path.join(t.dir, "args.txt");
    const fake = path.join(t.dir, "ngrok");
    writeFileSync(fake, `#!/bin/sh\necho "$@" > ${JSON.stringify(log)}\necho '{"lvl":"info","msg":"starting web service"}'\necho "{\\"lvl\\":\\"info\\",\\"msg\\":\\"started tunnel\\",\\"url\\":\\"$2\\"}"\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    process.env.BURESUTO_TEST = "1";
    process.env.BURESUTO_TEST_TUNNEL = "1";
    const s = new AiConnect(t.dir, "0.3.0", async () => ({ text: "ok" }), () => {});
    try {
      const info = await s.start("tok123", true, { authtoken: "AUTH", domain: "abc.ngrok-free.app" });
      expect(info.tunnelError).toBeUndefined();
      expect(info.fixed).toBe(true);
      expect(info.public).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/tok123$/);
      const args = readFileSync(log, "utf8");
      expect(args).toContain("--url=https://abc.ngrok-free.app");
      expect(args).toContain("--authtoken=AUTH");
      expect(args).toContain("--log-format=json");
    } finally {
      await s.stop();
      delete process.env.BURESUTO_TEST_TUNNEL;
    }
  });
  it("ngrok がすぐ止まったら(鍵が違うなど)、その理由を tunnelError に", async () => {
    const { writeFileSync, chmodSync } = await import("node:fs");
    const path = await import("node:path");
    const { AiConnect } = await import("../src/main/aiconnect");
    const fake = path.join(t.dir, "ngrok");
    writeFileSync(fake, `#!/bin/sh\necho '{"lvl":"eror","msg":"failed to start","err":"authentication failed: The authtoken you specified is invalid."}'\nexit 1\n`);
    chmodSync(fake, 0o755);
    process.env.BURESUTO_TEST = "1";
    process.env.BURESUTO_TEST_TUNNEL = "1";
    const s = new AiConnect(t.dir, "0.3.0", async () => ({ text: "ok" }), () => {});
    try {
      const info = await s.start("tok123", true, { authtoken: "BAD", domain: "abc.ngrok-free.app" });
      expect(info.public).toBeNull();
      expect(info.tunnelError).toContain("authtoken you specified is invalid");
      expect(info.local).toBeTruthy(); // このPCの中はつながる
    } finally {
      await s.stop();
      delete process.env.BURESUTO_TEST_TUNNEL;
    }
  });
});

it("要点だけを読み、別名で見つけた既存IDを、本文と線と一緒に引用する", async () => {
  const source = v.create({ type: "group", title: "認知の記録", group: ROOT_ID, x: 0, y: 0 });
  const original = v.create({ type: "text", title: "ＩＱ得点は検査で測る", fill: 3, group: source.id, x: 0, y: 0 });
  v.create({ type: "note", title: "経過", body: "長い原文".repeat(100), group: source.id, x: 0, y: 60 });
  const overview = await call("read_overview", { limit: 1 });
  expect(overview.json.subjects).toEqual([{ id: source.id, title: source.title, summary: [{ id: original.id, title: original.title }] }]);
  expect(overview.text).not.toContain("長い原文");
  const search = await call("search", { query: "知能指数", alternatives: ["IQ", "得点"], limit: 2, compact: true });
  expect(search.json).toEqual([{ id: original.id, title: original.title, type: "text", boards: [{ id: source.id, title: source.title }] }]);
  const depth = v.undoDepth();
  const r = await call("add_items", {
    board_id: ROOT_ID,
    items: [
      { key: "detail", title: "要約", inside: "inner" },
      { key: "inner", title: "論点", type: "board", inside: "outer" },
      { key: "outer", title: "知能", type: "board" },
    ],
    references: [{ id: original.id, inside: "inner" }, { id: original.id, inside: "inner" }],
    links: [{ from: "detail", to: original.id, kind: "dashed", label: "検査の定義" }],
  });
  const ids = Object.fromEntries((r.json.added as { key: string; id: string }[]).map(({ key, id }) => [key, id]));
  expect(r.json.quoted).toEqual([original.id]);
  expect(v.refsOf(ids.inner).map((m) => m.id)).toEqual([original.id]);
  expect(v.parentsOf(original.id)).toEqual([source.id]);
  expect(v.parentsOf(ids.detail)).toEqual([ids.inner]);
  expect(v.parentsOf(ids.inner)).toEqual([ids.outer]);
  expect(v.findLine(ids.detail, original.id)?.link).toMatchObject({ kind: "dashed", label: "検査の定義" });
  expect(v.undoDepth()).toBe(depth + 1);
  v.undo();
  expect(v.get(ids.outer)).toBeUndefined();
  expect(v.get(original.id)?.title).toBe(original.title);
});


describe("画像のアップロード(2026-12-03「生成画像を直接アップロードできない」)", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  it("add_items の image_base64: data: URL つきでも無しでも、画像のノードになる。image_asset は assets/ の物だけ", async () => {
    const got: string[] = [];
    const h: AiHost = { ...host(), fetchImage: async (u) => (got.push(u), { rel: "assets/20261203-aa-x.png", name: "x.png" }) };
    const r = await runAiTool(h, "add_items", { board_id: ROOT_ID, items: [{ key: "a", image_base64: PNG.toString("base64"), image_name: "juzu.png" }, { key: "b", image_base64: "data:image/png;base64," + PNG.toString("base64"), title: "二枚目" }, { key: "c", image_asset: "assets/20261203-bb-big.png", image_name: "大きい画像" }] });
    expect(r.isError).toBeFalsy();
    const ids = Object.fromEntries((JSON.parse(r.text).added as { key: string; id: string }[]).map((x) => [x.key, x.id]));
    expect(got).toHaveLength(2);
    expect(got[0]).toMatch(/^data:image\/png;base64,iVBOR.*#name=juzu\.png$/);
    expect(v.get(ids.a)!.file).toBe("assets/20261203-aa-x.png");
    expect(v.get(ids.c)!.file).toBe("assets/20261203-bb-big.png");
    expect(v.get(ids.c)!.title).toBe("大きい画像");
    for (const bad of [{ image_base64: "これは画像ではない" }, { image_asset: "../secret.png" }, { image_asset: "assets/../x.png" }, { image_asset: "/etc/passwd" }]) {
      expect((await runAiTool(h, "add_items", { board_id: ROOT_ID, items: [bad] })).isError).toBe(true);
    }
  });

  it("POST /upload/<鍵>: 画像を置いて、assets/… を返す。鍵が違えば 404・画像でなければ 415・大きすぎれば 413", async () => {
    process.env.BURESUTO_TEST = "1";
    const { AiConnect, imageExt } = await import("../src/main/aiconnect");
    expect(imageExt(PNG)).toBe(".png");
    expect(imageExt(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBe(".svg");
    expect(imageExt(Buffer.from("hello world, not an image"))).toBeNull();
    const saved: { name: string; n: number }[] = [];
    const s = new AiConnect(t.dir, "0.3.0", async () => ({ text: "ok" }), () => {}, async (name, data) => (saved.push({ name, n: data.length }), "assets/20261203-zz-" + name));
    const info = await s.start("upkey1234", false);
    try {
      const up = info.local!.replace("/mcp/", "/upload/");
      const r = await fetch(up + "?name=" + encodeURIComponent("数珠 コラージュ"), { method: "POST", headers: { "content-type": "image/png" }, body: PNG });
      expect(r.status).toBe(200);
      const j = (await r.json()) as { asset: string; name: string };
      expect(j.name).toBe("数珠_コラージュ.png");
      expect(j.asset).toBe("assets/20261203-zz-数珠_コラージュ.png");
      expect(saved[0].n).toBe(PNG.length);
      expect((await fetch(up.replace("upkey1234", "wrong"), { method: "POST", body: PNG })).status).toBe(404);
      expect((await fetch(up, { method: "POST", body: "plain text, not an image at all" })).status).toBe(415);
      expect((await fetch(up)).status).toBe(405);
      const bearer = await fetch(up.replace("/upkey1234", ""), { method: "POST", headers: { authorization: "Bearer upkey1234" }, body: PNG });
      expect(bearer.status).toBe(200);
    } finally {
      await s.stop();
    }
  });
});

describe("group_items(修正23: 畳む代わりに AI が意味でまとめる)", () => {
  it("中心の子を意味でグループにし、中心から線、中に要約。1 回で戻せる", async () => {
    const hub = v.create({ type: "text", title: "中心", group: ROOT_ID, x: 0, y: 0 }).id;
    const kids = Array.from({ length: 10 }, (_, i) => v.create({ type: "text", title: "子" + i, group: ROOT_ID, x: 200, y: i * 40 }).id);
    for (const k of kids) v.addLink(hub, k);
    const before = v.undoDepth();
    const r = await call("group_items", { board_id: ROOT_ID, groups: [
      { title: "前半", ids: kids.slice(0, 5), summary: "前半の要点", from: hub },
      { title: "後半", ids: kids.slice(5), from: hub },
    ] });
    expect(r.isError).toBeFalsy();
    const made = r.json.groups as { id: string; items: number }[];
    expect(made.map((g) => g.items)).toEqual([5, 5]);
    for (const g of made) {
      expect(v.get(g.id)!.type).toBe("group");
      expect(v.itemPos(ROOT_ID, g.id)).toBeTruthy();
      expect(v.findLine(hub, g.id)).toBeTruthy();
    }
    for (const k of kids) expect(v.itemPos(ROOT_ID, k)).toBeNull();
    expect(v.itemsOf(made[0].id).some((i) => v.get(i.id)?.title === "前半の要点" && v.get(i.id)?.fill === 3)).toBe(true);
    // 中にも中心が引用で見える(線が切れない)
    expect(v.isRefIn(made[0].id, hub)).toBe(true);
    expect(v.undoDepth()).toBe(before + 1);
  });
  it("この板に無い id だけのグループは誤り", async () => {
    const r = await call("group_items", { board_id: ROOT_ID, groups: [{ title: "x", ids: ["nope"] }] });
    expect(r.isError).toBe(true);
  });
});

describe("read_board brief(修正23)", () => {
  it("id・種類・題の頭だけと、線の組を返す", async () => {
    const a = v.create({ type: "text", title: "あ".repeat(60), group: ROOT_ID, x: 0, y: 0 }).id;
    const b = v.create({ type: "text", title: "短い", group: ROOT_ID, x: 100, y: 0 }).id;
    v.addLink(a, b);
    const r = await call("read_board", { board_id: ROOT_ID, brief: true });
    const row = (r.json.items as string[][]).find((i) => i[0] === a)!;
    expect(row[2].length).toBe(41);
    expect(r.json.lines).toContainEqual([a, b]);
    expect(r.text).not.toContain('"x"');
  });

  it("place_in_frame: 枠の id だけで、枠の中の空きへ番号順に入れる。座標は渡さない", async () => {
    const b = (await call("add_items", { board_id: ROOT_ID, items: [{ type: "text", title: "修正12" }, { type: "text", title: "修正3" }, { type: "text", title: "修正20" }] })).json.added.map((a: { id: string }) => a.id);
    const frame = v.create({ type: "frame", title: "完了", group: ROOT_ID, x: 5000, y: 5000 }).id;
    v.setFrameSize(frame, 140, 60);
    const r = await call("place_in_frame", { board_id: ROOT_ID, frame_id: frame, ids: b });
    expect(r.json.placed).toBe(3);
    const pos = (id: string) => v.itemPos(ROOT_ID, id)!;
    // 3, 12, 20 の順
    const order = [...b].sort((p, q) => pos(p).y - pos(q).y || pos(p).x - pos(q).x);
    expect(order.map((id: string) => v.get(id)!.title)).toEqual(["修正3", "修正12", "修正20"]);
    for (const id of b) { expect(pos(id).x).toBeGreaterThanOrEqual(5000); expect(pos(id).x).toBeLessThan(5140); expect(pos(id).y).toBeGreaterThanOrEqual(5000); }
    expect(v.get(frame)!.size!.h).toBeGreaterThan(60); // 入りきらなければ下へ広げる
    // 2 回目は、すでに入っている物を避ける
    const c = (await call("add_items", { board_id: ROOT_ID, items: [{ type: "text", title: "修正21" }] })).json.added[0].id;
    await call("place_in_frame", { board_id: ROOT_ID, frame_id: frame, ids: [c] });
    for (const id of b) expect(pos(c).x === pos(id).x && pos(c).y === pos(id).y).toBe(false);
  });

  it("initialize は、道具の一覧が変わったら知らせることを伝える(2026-12-09)", async () => {
    const r = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, async () => ({ text: "{}" }), "0")) as { result: { capabilities: { tools: { listChanged: boolean } } } };
    expect(r.result.capabilities.tools.listChanged).toBe(true);
  });

  it("GET(text/event-stream)で流れを開いておくと、道具の一覧が変わったときに知らせが届く", async () => {
    process.env.BURESUTO_TEST = "1";
    process.env.BURESUTO_TEST_TUNNEL = "1";
    const { AiConnect } = await import("../src/main/aiconnect");
    const s = new AiConnect(t.dir, "0.3.0", async () => ({ text: "ok" }), () => {});
    const info = await s.start("tokSSE", false);
    const ac = new AbortController();
    try {
      const plain = await fetch(info.local!);
      expect(plain.status).toBe(405); // 流れを頼まない GET は、今までどおり 405
      const r = await fetch(info.local!, { headers: { accept: "text/event-stream" }, signal: ac.signal });
      expect(r.status).toBe(200);
      const reader = r.body!.getReader();
      await reader.read(); // ": ok"
      expect(s.notifyToolsChanged()).toBe(1);
      const got = new TextDecoder().decode((await reader.read()).value);
      expect(got).toContain("notifications/tools/list_changed");
    } finally {
      ac.abort();
      await s.stop();
    }
  });
});
