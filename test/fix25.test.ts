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

  it("2 回済みにしても返事のノードは 1 つだけ。2 回目は返事を書き直す(2026-12-09)", () => {
    const a = addInboxMessage(v, { id: "m1", at: "2026-12-04 10:00:00", text: "牛乳を買う" });
    expect(markInboxDone(v, a, "タスク", "入れました")).toBe(true);
    const before = v.itemsOf(inboxBoard(v)!).length;
    expect(markInboxDone(v, a, "買い物", "買い物のリストへ移しました")).toBe(true);
    expect(v.itemsOf(inboxBoard(v)!).length).toBe(before);
    expect(v.get(v.get(a)!.links[0].to)!.title).toBe("→ 買い物: 買い物のリストへ移しました");
    expect(v.get(a)!.links.length).toBe(1);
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
    expect(done.json).toEqual({ done: 1, remaining_new: 1, not_inbox_entries: ["nope"] });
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
      expect((await fetch(base + "/phone/PHONEkey/updates?since=x&date=2026-12-04")).status).toBe(200);
      expect(calls[1]).toEqual(["_phone_updates", { since: "x", date: "2026-12-04" }]);
      expect((await fetch(base + "/phone/AIkey/send", { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(base + "/phone/wrong/updates")).status).toBe(404);
    } finally {
      await s.stop();
    }
  });
});

import { addTask, collectTasks, parseTask, setTaskDone } from "../src/core/tasks";

describe("タスク(修正25 の 3 段目)", () => {
  it("全部のボードのチェックリストを集め、期限・時刻を読む。済みにでき、まだの物が先", () => {
    const g = v.create({ type: "group", title: "2026-12-04", group: ROOT_ID, x: 0, y: 0 }).id;
    const n = v.create({ type: "note", kind: "check", title: "今日のチェックリスト", group: g, x: 0, y: 0 }).id;
    v.setBody(n, "- [ ] 牛乳 📅2026-12-04 18:00\n- [x] 本\n- [ ] 散歩 ⏰9:30\n");
    const ts = collectTasks(v);
    expect(ts.map((t) => t.text)).toEqual(["牛乳", "散歩", "本"]);
    expect(ts[0]).toMatchObject({ due: "2026-12-04", time: "18:00", done: false, boards: [g], noteTitle: "今日のチェックリスト" });
    expect(ts[1].time).toBe("09:30");
    expect(setTaskDone(v, ts[0].id, true)).toBe(true);
    expect(v.get(n)!.body).toContain("- [x] 牛乳 📅2026-12-04 18:00");
    expect(setTaskDone(v, "nope:1", true)).toBe(false);
    expect(parseTask("本を返す 📅2026-12-10")).toEqual({ text: "本を返す", due: "2026-12-10" });
  });
  it("足すのはホームの「タスク」。AI の道具と、スマホへの一覧・スマホで済み", async () => {
    const t = addTask(v, "牛乳を買う", "2026-12-05", "10:00");
    expect(v.get(t.note)!.title).toBe("タスク");
    expect(v.itemPos(ROOT_ID, t.note)).toBeTruthy();
    const r = await call("task_add", { text: "本を返す" });
    expect(r.json.checklist).toBe(t.note);
    const list = (await call("tasks_read", {})).json.tasks;
    expect(list.map((x: { text: string }) => x.text)).toEqual(["牛乳を買う", "本を返す"]);
    const up = (await call("_phone_updates", {})).json.tasks;
    expect(up[0]).toMatchObject({ text: "牛乳を買う", due: "2026-12-05", time: "10:00", list: "タスク" });
    expect((await call("_phone_task_done", { id: up[0].id })).json.ok).toBe(true);
    expect((await call("_phone_updates", {})).json.tasks.map((x: { text: string }) => x.text)).toEqual(["本を返す"]);
    expect((await call("task_add", { text: "x", due: "12/5" })).isError).toBe(true);
  });
});

it("スマホには選んだ日の予定表と、期限のないタスクの日付を返す", async () => {
  const day = "2026-12-04";
  const group = v.create({ type: "group", title: day, group: ROOT_ID, x: 0, y: 0 }).id;
  const branch = v.create({ type: "text", title: "予定", group, x: 0, y: 0 }).id;
  const plans = v.create({ type: "group", title: "今日の予定とチェックリスト", group, x: 0, y: 0 }).id;
  v.addLink(branch, plans);
  const note = v.create({ type: "note", title: day + "の時間割", group: plans, body: "10:00 散歩", x: 0, y: 0 }).id;
  const other = v.create({ type: "note", title: "2026-12-03の時間割", group: plans, body: "過去の予定", x: 0, y: 0 }).id;
  v.create({ type: "note", kind: "check", title: "今日のチェックリスト", group: plans, body: "- [ ] 散歩\n- [ ] 期限付き 📅2026-12-05", x: 0, y: 0 });
  addTask(v, "日付なし");
  const { schedule, tasks } = (await call("_phone_updates", { date: day })).json;
  expect(schedule).toEqual({ date: day, notes: [{ id: note, title: day + "の時間割", body: "10:00 散歩" }] });
  expect(tasks).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: "散歩", days: [day] }),
    expect.objectContaining({ text: "期限付き", due: "2026-12-05" }),
    expect.objectContaining({ text: "日付なし", days: [] }),
  ]));
  expect(v.get(other)?.body).toBe("過去の予定");
  expect((await call("_phone_updates", { date: "2026-02-31" })).json.schedule).toBeUndefined();
});
