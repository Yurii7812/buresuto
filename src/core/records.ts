import { ROOT_ID } from "./types";
import type { Vault } from "./vault";

// 記録(日記・夢日記など)の名前と種類。画面に依らない部分
export interface RecordKind {
  name: string;
  parents: string[];
}
export const KINDS_FILE = "record-kinds.json";
// 2026-11-24 統合仕様 11: 日記を必須の種類にしない(新しい環境では種類は空。前に作った種類・ノートはそのまま)
export const DEFAULT_KINDS: RecordKind[] = [];

export function parseKinds(json: string | null): RecordKind[] {
  try {
    const d = JSON.parse(json ?? "");
    const list = (Array.isArray(d?.kinds) ? d.kinds : [])
      .filter((k: unknown): k is RecordKind => !!k && typeof (k as RecordKind).name === "string" && !!(k as RecordKind).name.trim())
      .map((k: RecordKind) => ({ name: cleanKind(k.name), parents: Array.isArray(k.parents) ? k.parents.filter((p) => typeof p === "string") : [] }));
    return list.length ? list : DEFAULT_KINDS.map((k) => ({ ...k }));
  } catch {
    return DEFAULT_KINDS.map((k) => ({ ...k }));
  }
}
/** 種類の名前には「-」を使えない(名前の区切りなので)。前後の空白も取る */
export function cleanKind(s: string): string {
  return s.replace(/[-\n]/g, "・").trim();
}

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TITLE = /^(\d{4}-\d{2}-\d{2})-([^-]+?)(?:-(.*))?$/;

/** 「2026-11-23-夢日記-空を飛ぶ」→ 日付・種類・題 */
export function parseRecordTitle(title: string): { date: string; kind: string; sub: string } | null {
  const m = TITLE.exec(title.trim());
  return m ? { date: m[1], kind: m[2].trim(), sub: (m[3] ?? "").trim() } : null;
}

/** k とその下位(下位の下位も)の名前 */
export function withDescendants(kinds: RecordKind[], k: string): Set<string> {
  const out = new Set([k]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of kinds) if (!out.has(c.name) && c.parents.some((p) => out.has(p))) (out.add(c.name), (grew = true));
  }
  return out;
}


// ---------- 日付グループ(2026-11-24 統合仕様 11) ----------
// 名前は「2026-11-24」か「2026-11-24-buresutoの設計を考えた日」。先頭 10 文字が日付、その直後の「-」より後ろ全部が題(題の中の「-」もそのまま)
const DAY_GROUP = /^(\d{4})-(\d{2})-(\d{2})(?:-([\s\S]*))?$/;

/** 日付グループの名前 → 日付と題。日付として正しくなければ null */
export function parseDayGroup(title: string): { date: string; title: string } | null {
  const m = DAY_GROUP.exec(title.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
  return { date: `${m[1]}-${m[2]}-${m[3]}`, title: (m[4] ?? "").trim() };
}
/** 日付と題 → 日付グループの名前 */
export function dayGroupTitle(date: string, title: string): string {
  const t = title.replace(/\s*\n\s*/g, " ").trim();
  return t ? `${date}-${t}` : date;
}

/**
 * 日付グループか(名前が 2026-11-24 か 2026-11-24-題)。日付だけの名前は前の版と同じくどこにあっても日付グループ。
 * 題の付いたものは、記録 › 年 › 月(2026-11)の下にあるときだけ(関係ない「2026-11-24-会議」などと混ぜない)
 */
export function isDayGroup(v: Vault, id: string): { date: string; title: string } | null {
  const n = v.get(id);
  if (n?.type !== "group" || id === ROOT_ID) return null;
  const p = parseDayGroup(n.title);
  if (!p) return null;
  if (n.title.trim() === p.date) return p;
  return v.parentsOf(id).some((g) => v.get(g)?.title === p.date.slice(0, 7)) ? p : null;
}

/** 日付グループを全部(同じ日に複数あれば全部) */
export function dayGroups(v: Vault): { id: string; date: string; title: string }[] {
  const out: { id: string; date: string; title: string }[] = [];
  for (const n of v.nodes.values()) {
    const d = isDayGroup(v, n.id);
    if (d) out.push({ id: n.id, ...d });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export function preferredDay(v: Vault, list: ReturnType<typeof dayGroups>): string | null {
  const under = list.find((d) => v.parentsOf(d.id).some((g) => v.get(g)?.title === d.date.slice(0, 7)));
  return (under ?? list[0])?.id ?? null;
}
