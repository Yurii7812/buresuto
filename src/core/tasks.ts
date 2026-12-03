// タスク(2026-12-04 修正25 の 3 段目・利用者の決定)。
// 「日付ボードや各ボードに散らばったチェックリスト・期限をまとめて見られ、済みにできる。済みはスマホにも返る」
// - タスク = チェックリストのノート(kind: check)の 1 行「- [ ] やること 📅2026-12-05 10:00」。どのボードにあってもよい
// - 期限は 📅日付、時刻は日付のあとに HH:MM(⏰HH:MM でもよい)。時刻のある物は、スマホが普通の通知で知らせる
// - AI や PC で足すタスクは、ホームのチェックリスト「タスク」に足す
// - id は「ノートの ID:行の文の短い印」。文を直すと別のタスクになる(済みにするのは id の行を探してから)
import { noteKind, ROOT_ID, type TDNode } from "./types";
import type { Vault } from "./vault";

export const TASK_NOTE_TITLE = "タスク";
const LINE = /^(\s*[-*+] \[)([ xX])(\] )(.*)$/;

export interface Task {
  id: string;
  note: string;
  noteTitle: string;
  text: string;
  due?: string;
  time?: string;
  done: boolean;
  /** そのノートのある所(ボード) */
  boards: string[];
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** 行の文 → 文・期限・時刻 */
export function parseTask(label: string): { text: string; due?: string; time?: string } {
  let text = label, due: string | undefined, time: string | undefined;
  const d = /📅\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/.exec(text);
  if (d) {
    due = d[1];
    time = d[2];
    text = text.replace(d[0], "");
  }
  const t = /⏰\s*(\d{1,2}:\d{2})/.exec(text);
  if (t) {
    time = t[1];
    text = text.replace(t[0], "");
  }
  if (time) time = time.padStart(5, "0");
  return { text: text.replace(/\s+/g, " ").trim(), ...(due ? { due } : {}), ...(time ? { time } : {}) };
}

export function taskLabel(text: string, due?: string, time?: string): string {
  return [text.replace(/\s+/g, " ").trim(), due ? `📅${due}${time ? " " + time : ""}` : time ? `⏰${time}` : ""].filter(Boolean).join(" ");
}

const taskId = (note: string, label: string) => `${note}:${hash(label.trim())}`;

/** 保管フォルダ全部のタスク(どこかのボードに置いてあるチェックリストだけ) */
export function collectTasks(v: Vault): Task[] {
  const out: Task[] = [];
  for (const n of v.nodes.values()) {
    if (noteKind(n) !== "check") continue;
    const boards = v.parentsOf(n.id);
    if (!boards.length) continue;
    for (const line of n.body.split("\n")) {
      const m = LINE.exec(line);
      if (!m || !m[4].trim()) continue;
      const p = parseTask(m[4]);
      out.push({ id: taskId(n.id, m[4]), note: n.id, noteTitle: n.title, text: p.text, due: p.due, time: p.time, done: m[2] !== " ", boards });
    }
  }
  const key = (t: Task) => (t.due ?? "9999") + (t.time ?? "99:99");
  return out.sort((a, b) => Number(a.done) - Number(b.done) || key(a).localeCompare(key(b)) || a.text.localeCompare(b.text, "ja"));
}

/** 済みにする・戻す。見つからなければ false */
export function setTaskDone(v: Vault, id: string, done: boolean): boolean {
  const [note] = id.split(":");
  const n = v.get(note);
  if (!n || noteKind(n) !== "check") return false;
  let hit = false;
  const body = n.body.split("\n").map((line) => {
    const m = LINE.exec(line);
    if (hit || !m || taskId(note, m[4]) !== id) return line;
    hit = true;
    return m[1] + (done ? "x" : " ") + m[3] + m[4];
  }).join("\n");
  if (hit && body !== n.body) v.setBody(note, body);
  return hit;
}

/** ホームのチェックリスト「タスク」(無ければ作る) */
export function taskNote(v: Vault): TDNode {
  for (const it of v.itemsOf(ROOT_ID)) {
    const n = v.get(it.id);
    if (!it.ref && n && noteKind(n) === "check" && n.title.trim() === TASK_NOTE_TITLE) return n;
  }
  const items = v.itemsOf(ROOT_ID);
  const x = items.length ? Math.max(...items.map((i) => i.x)) + 300 : 0;
  const y = items.length ? Math.min(...items.map((i) => i.y)) : 0;
  return v.create({ type: "note", kind: "check", title: TASK_NOTE_TITLE, group: ROOT_ID, x, y });
}

/** タスクを足す(ホームの「タスク」に)。足したタスク */
export function addTask(v: Vault, text: string, due?: string, time?: string): Task {
  let out: Task | null = null;
  v.tx(() => {
    const n = taskNote(v);
    const label = taskLabel(text, due, time);
    const body = n.body.replace(/\n+$/, "");
    v.setBody(n.id, (body ? body + "\n" : "") + `- [ ] ${label}\n`);
    out = collectTasks(v).find((t) => t.id === taskId(n.id, label))!;
  });
  return out!;
}
