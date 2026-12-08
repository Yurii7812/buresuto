// 受信箱(2026-12-04 修正25・利用者の決定)。「チャットをバーっと送って、AI が溜まってるやつを読み込んでいろいろ作業してくれる」。
// - ホームに「受信箱」のボードを 1 つ。スマホから届いた物も、PC でここに書いた文字も、同じ「書き込み」(時刻順に縦に並ぶ)
// - 自分では分けない。分けるのは AI(MCP の inbox_read / inbox_done)。頼まれたとき(「受信箱やって」)にやる
// - 済んだ書き込みは消さない。色を外し、「→ 行き先: 返事」のノードをつなぐ。返事はスマホにも返す(吹き出しの返事)
// 書き込みの印は extra.inbox = { id, at, from, status, dest?, reply?, done_at? }。返事のノードは extra.inboxReply = 元の id
import { ROOT_ID, type TDNode } from "./types";
import type { Vault } from "./vault";

export const INBOX_TITLE = "受信箱";
/** まだ振り分けていない書き込みの背景(5 = 青) */
export const INBOX_NEW_FILL = 5;

export interface InboxMark {
  id: string;
  at: string;
  from: "phone" | "pc";
  status: "new" | "done";
  dest?: string;
  reply?: string;
  done_at?: string;
}
export interface InboxMessage {
  id: string;
  at: string;
  text: string;
  /** 写真(保管フォルダの中の場所 assets/…) */
  file?: string;
}

/** ホームの受信箱のボード(無ければ make のときだけ作る) */
export function inboxBoard(v: Vault, make = false): string | null {
  for (const it of v.itemsOf(ROOT_ID)) {
    const n = v.get(it.id);
    if (!it.ref && n?.type === "group" && n.title.trim() === INBOX_TITLE) return n.id;
  }
  if (!make) return null;
  const items = v.itemsOf(ROOT_ID);
  const x = items.length ? Math.min(...items.map((i) => i.x)) : 0;
  const y = items.length ? Math.min(...items.map((i) => i.y)) - 120 : 0;
  return v.create({ type: "group", title: INBOX_TITLE, group: ROOT_ID, x, y }).id;
}

export function markOf(n: TDNode | undefined): InboxMark | null {
  const m = n?.extra?.inbox as InboxMark | undefined;
  return m && typeof m.id === "string" ? m : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** 受信箱の書き込み(返事のノードを除く、文字・画像のノード)。PC で書いただけの物には、ここで印を付ける */
export function inboxEntries(v: Vault, now: () => Date = () => new Date()): { node: TDNode; mark: InboxMark }[] {
  const b = inboxBoard(v);
  if (!b) return [];
  const out: { node: TDNode; mark: InboxMark }[] = [];
  for (const it of v.itemsOf(b)) {
    const n = v.get(it.id);
    if (it.ref || !n || n.type !== "text" || n.extra?.inboxReply) continue;
    let m = markOf(n);
    if (!m) {
      // PC でここに書いた物も書き込み(作った時刻で並べる)
      const at = n.created ? isoLocal(new Date(n.created)) : isoLocal(now());
      m = { id: "pc-" + n.id, at, from: "pc", status: "new" };
      v.setExtra(n.id, { inbox: m });
      if (!n.fill) v.update(n.id, { fill: INBOX_NEW_FILL });
    }
    out.push({ node: v.get(n.id)!, mark: m });
  }
  return out.sort((a, b) => a.mark.at.localeCompare(b.mark.at) || a.node.id.localeCompare(b.node.id));
}

/** スマホから届いた書き込みを足す(同じ id は 2 回足さない)。足したノードの ID(もうあれば、その ID) */
export function addInboxMessage(v: Vault, msg: InboxMessage): string {
  const b = inboxBoard(v, true)!;
  const have = v.itemsOf(b).map((i) => v.get(i.id)).find((n) => markOf(n)?.id === msg.id);
  if (have) return have.id;
  let id = "";
  v.tx(() => {
    const its = v.itemsOf(b).filter((i) => !i.ref);
    // 時刻順に縦へ。いちばん下の物の下に置く
    const x = its.length ? Math.min(...its.map((i) => i.x)) : 0;
    const y = its.length ? Math.max(...its.map((i) => i.y)) + 60 : 0;
    const title = msg.text.trim() || (msg.file ? "(写真)" : "");
    const n = v.create({ type: "text", title, group: b, x, y, fill: INBOX_NEW_FILL, ...(msg.file ? { file: msg.file } : {}) });
    id = n.id;
    v.setExtra(id, { inbox: { id: msg.id, at: msg.at, from: "phone", status: "new" } satisfies InboxMark });
  });
  return id;
}

/** 振り分け済みにする。行き先と返事のノードを横につなぐ(元の書き込みは消さない) */
export function markInboxDone(v: Vault, nodeId: string, dest: string, reply = "", now: () => Date = () => new Date()): boolean {
  const n = v.get(nodeId);
  const b = inboxBoard(v);
  const m = markOf(n);
  if (!n || !b || !m || !v.itemPos(b, nodeId)) return false;
  v.tx(() => {
    v.setExtra(nodeId, { inbox: { ...m, status: "done", dest, reply: reply || undefined, done_at: isoLocal(now()) } });
    v.update(nodeId, { fill: 0 });
    const at = v.itemPos(b, nodeId)!;
    const text = `→ ${dest}` + (reply ? `: ${reply}` : "");
    // もう済み印があれば、返事のノードを増やさず書き直す(2回呼んでも1つだけ)
    const old = v.itemsOf(b).map((i) => v.get(i.id)).find((x) => x && !x.id.startsWith("ref") && x.extra?.inboxReply === m.id);
    if (old) {
      v.update(old.id, { title: text });
      return;
    }
    const r = v.create({ type: "text", title: text, group: b, x: at.x + 420, y: at.y, fill: 2 });
    v.setExtra(r.id, { inboxReply: m.id });
    v.addLink(nodeId, r.id, "arrow");
  });
  return true;
}

/** スマホへ返す返事(スマホから来た物で、済んだ物)。since より後に済んだ物だけ */
export function inboxReplies(v: Vault, since = ""): { id: string; dest: string; reply: string; at: string }[] {
  const b = inboxBoard(v);
  if (!b) return [];
  const out: { id: string; dest: string; reply: string; at: string }[] = [];
  for (const it of v.itemsOf(b)) {
    const m = markOf(v.get(it.id));
    if (m?.from === "phone" && m.status === "done" && (m.done_at ?? "") > since) out.push({ id: m.id, dest: m.dest ?? "", reply: m.reply ?? "", at: m.done_at ?? "" });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
