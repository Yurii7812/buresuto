// 修正25: 受信箱(スマホから届く・PC で書く・AI が振り分ける・返事をスマホへ)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAiTool, type AiHost } from "../src/core/aitools";
import { addInboxMessage, inboxBoard, inboxEntries, inboxReplies, markInboxDone, INBOX_NEW_FILL } from "../src/core/inbox";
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
const host = (): AiHost => ({ v, size: (_g, id) => ({ w: 16 + (v.get(id)?.title.length ?? 1) * 15, h: 30 }), fetchImage: async () => ({ rel: "", name: "" }) });
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await runAiTool(host(), name, args);
  return { ...r, json: r.isError ? null : JSON.parse(r.text) };
};

describe("受信箱(core)", () => {
  it("スマホの書き込みは時刻順に縦に並び、同じ id は 2 回足さない。PC で書いた物も書き込みになる", () => {
    const a = addInboxMessage(v, { id: "m1", at: "2026-12-04 10:00:00", text: "牛乳を買う" });
    const b = addInboxMessage(v, { id: "m2", at: "2026-12-04 10:05:00", text: "修正: 検索が遅い" });
    expect(addInboxMessage(v, { id: "m1", at: "2026-12-04 10:00:00", text: "牛乳を買う" })).toBe(a);
    const box = inboxBoard(v)!;
    expect(v.itemPos(ROOT_ID, box)).toBeTruthy();
    expect(v.itemPos(box, b)!.y).toBeGreaterThan(v.itemPos(box, a)!.y);
    expect(v.get(a)!.fill).toBe(INBOX_NEW_FILL);
    const pc = v.create({ type: "text", title: "PC で思いついた", group: box, x: 0, y: 500 }).id;
    const es = inboxEntries(v);
    expect(es.map((e) => e.node.id)).toEqual(expect.arrayContaining([a, b, pc]));
    expect(es.find((e) => e.node.id === pc)!.mark.from).toBe("pc");
  });
  it("済みにしても元は消えず、→ 行き先と返事がつながる。スマホの物だけ返事を返す", () => {
    const a = addInboxMessage(v, { id: "m1", at: "2026-12-04 10:00:00", text: "牛乳を買う" });
    expect(markInboxDone(v, a, "タスク", "タスクに入れました", () => new Date(2026, 11, 4, 11, 0, 0))).toBe(true);
    expect(v.exists(a)).toBe(true);
    expect(v.get(a)!.fill).toBeUndefined();
    const line = v.get(a)!.links[0];
    expect(v.get(line.to)!.title).toBe("→ タスク: タスクに入れました");
    expect(inboxReplies(v)).toEqual([{ id: "m1", dest: "タスク", reply: "タスクに入れました", at: "2026-12-04 11:00:00" }]);
    expect(inboxReplies(v, "2026-12-04 11:00:00")).toEqual([]);
    // 返事のノードは書き込みに数えない
    expect(inboxEntries(v).length).toBe(1);
  });
});

describe("受信箱(MCP の道具)", () => {
  it("inbox_read は未処理だけ、inbox_done で済み。1 回で戻せる", async () => {
    const a = addInboxMessage(v, { id: "m1", at: "2026-12-04 10:00:00", text: "牛乳を買う" });
    addInboxMessage(v, { id: "m2", at: "2026-12-04 10:01:00", text: "本を読む" });
    const r = await call("inbox_read", {});
    expect(r.json.entries.map((e: { text: string }) => e.text)).toEqual(["牛乳を買う", "本を読む"]);
    const d = v.undoDepth();
    const done = await call("inbox_done", { done: [{ id: a, dest: "タスク", reply: "入れました" }, { id: "nope", dest: "x" }] });
    expect(done.json).toEqual({ done: 1, not_inbox_entries: ["nope"] });
    expect(v.undoDepth()).toBe(d + 1);
    expect((await call("inbox_read", {})).json.entries.length).toBe(1);
    expect((await call("_phone_updates", {})).json.replies[0]).toMatchObject({ id: "m1", reply: "入れました" });
  });
  it("_phone_send は MCP からは呼べない(一覧に無い)", async () => {
    const { handleMcp } = await import("../src/core/mcp");
    const r = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "_phone_send", arguments: {} } }, async () => ({ text: "x" }), "0")) as { error?: unknown };
    expect(r.error).toBeTruthy();
  });
});

describe("スマホの入口(HTTP)", () => {
  it("スマホの鍵の URL でだけ受け、AI の鍵では受けない。写真も受ける", async () => {
    process.env.BURESUTO_TEST = "1";
    const { AiConnect } = await import("../src/main/aiconnect");
    const calls: [string, Record<string, unknown>][] = [];
    const s = new AiConnect(t.dir, "0", async (name, args) => (calls.push([name, args]), { text: JSON.stringify(name === "_phone_updates" ? { replies: [] } : { ok: true, id: args.id }) }), () => {}, async (name) => "assets/" + name);
    s.phoneToken = "PHONEkey";
    const info = await s.start("AIkey", false);
    try {
      const base = info.local!.replace(/\/mcp\/.*$/, "");
      const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      const r = await fetch(base + "/phone/PHONEkey/send", { method: "POST", body: JSON.stringify({ id: "m1", at: "2026-12-04 10:00:00", text: "写真", photo: Buffer.concat([png, Buffer.alloc(20)]).toString("base64"), photo_name: "a.jpg" }) });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, id: "m1" });
      expect(calls[0][0]).toBe("_phone_send");
      expect(calls[0][1].file).toBe("assets/a.png");
      expect((await fetch(base + "/phone/PHONEkey/updates?since=x")).status).toBe(200);
      expect((await fetch(base + "/phone/AIkey/send", { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(base + "/phone/wrong/updates")).status).toBe(404);
    } finally {
      await s.stop();
    }
  });
});
