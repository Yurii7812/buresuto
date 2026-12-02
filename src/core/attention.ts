// 日記の「今日、意識したいこと」の引き継ぎ(2026-12-03 修正21)。
// - その日の日付グループの中に、題が「今日、意識したいこと」の文字のノード(見出し)を 1 つ置く。見出しから線でつながっている引用(refs)が、その日の意識項目。
// - 意識項目は、各テーマにある元のノードの引用。元のノードは複製せず、「その日に選んでいるか」は、その日の日付グループの中の引用と線で持つ(日ごとに別)。
// - 新しい日の日付グループを作るとき(と、見出しを置くとき)、直前に見出しのあった日の意識項目を、引用と線ごと写す。空白の日があっても、直近の日のものを使う。
// - 引き継ぐのは見出しと意識項目だけ。その日に書いた「どう意識したか」の記録(項目へ線をつないだ文字)は引き継がない。
// - 過去の日の引用は、あとから今日の項目を足しても外しても変わらない(日ごとに別の写しだから)。
import { ID_RE } from "./ids";
import type { Vault } from "./vault";

export const ATTENTION_TITLE = "今日、意識したいこと";

/** その日の見出しのノード(無ければ null) */
export function attentionOf(v: Vault, day: string): string | null {
  for (const it of v.itemsOf(day)) {
    if (it.ref) continue;
    const n = v.get(it.id);
    if (n?.type === "text" && !n.file && n.title.trim() === ATTENTION_TITLE) return n.id;
  }
  return null;
}

/** その日の意識項目(見出しから線でつながっている、その日の中の引用)。元のノードの ID */
export function attentionItems(v: Vault, day: string): string[] {
  const h = attentionOf(v, day);
  if (!h) return [];
  return (v.get(h)?.links ?? []).map((l) => l.to).filter((id) => v.exists(id) && v.isRefIn(day, id));
}

/** date より前の日の中で、見出しのある日のうち、いちばん新しい日(空白の日・見出しの無い日は飛ばす) */
export function previousAttentionDay(v: Vault, dayGroups: { id: string; date: string }[], date: string, except?: string): string | null {
  const list = dayGroups.filter((d) => d.date < date && d.id !== except && attentionOf(v, d.id));
  list.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return list.length ? list[list.length - 1].id : null;
}

function freeSpot(v: Vault, day: string, heading: string, k: number): { x: number; y: number } {
  const h = v.itemPos(day, heading) ?? { x: 0, y: 0 };
  return { x: Math.round(h.x + (k % 3) * 200 - 200), y: Math.round(h.y + 90 + Math.floor(k / 3) * 70) };
}

/** from の意識項目を to の見出しの下に写す(引用・その日の色・位置・線)。すでにあるものは飛ばす。写した数 */
export function carryAttention(v: Vault, from: string, to: string): number {
  const fh = attentionOf(v, from), th = attentionOf(v, to);
  if (!fh || !th) return 0;
  let n = 0;
  v.tx(() => {
    const ref = (id: string) => v.get(from)?.refs.find((r) => r.id === id);
    for (const id of attentionItems(v, from)) {
      if (!v.exists(id) || id === to || v.itemPos(to, id)) continue;
      const r = ref(id)!;
      // 見出しの位置が違っても、見出しからの相対の位置をそのまま
      const fp = v.itemPos(from, fh) ?? { x: 0, y: 0 }, tp = v.itemPos(to, th) ?? { x: 0, y: 0 };
      if (!v.addRef(to, id, Math.round(r.x - fp.x + tp.x), Math.round(r.y - fp.y + tp.y), r.w)) continue;
      if (r.color !== undefined || r.fill !== undefined) v.setRefLook(to, id, { color: r.color, fill: r.fill });
      v.addLink(th, id, "line");
      n++;
    }
  });
  return n;
}

/**
 * その日の見出しを(無ければ)置く。新しく置くときは、dayGroups の中の直前の日(見出しのある日)から意識項目を写す。
 * 見出しの ID を返す
 */
export function ensureAttention(v: Vault, day: string, dayGroups: { id: string; date: string }[]): string {
  const have = attentionOf(v, day);
  if (have) return have;
  let h = "";
  v.tx(() => {
    const date = dayGroups.find((d) => d.id === day)?.date ?? "";
    const prev = date ? previousAttentionDay(v, dayGroups, date, day) : null;
    const ys = v.itemsOf(day).map((i) => i.y);
    const pp = prev ? v.itemPos(prev, attentionOf(v, prev)!) : null;
    h = v.create({ type: "text", title: ATTENTION_TITLE, group: day, x: pp ? pp.x : 0, y: pp ? pp.y : ys.length ? Math.min(...ys) - 120 : 0, fill: 4 }).id;
    if (prev) carryAttention(v, prev, day);
  });
  return h;
}

/** 意識項目に入れる(on) / 外す(!on)。引用がその日に無ければ引用を足す。外すときは、その日の引用も外す(元のノードも、過去の日も変えない) */
export function setAttention(v: Vault, day: string, node: string, on: boolean, dayGroups: { id: string; date: string }[]): boolean {
  if (!ID_RE.test(node) || node === day || !v.exists(node) || v.get(day)?.type !== "group") return false;
  const had = attentionItems(v, day).includes(node);
  if (on === had) return true;
  v.tx(() => {
    const h = ensureAttention(v, day, dayGroups);
    if (on) {
      if (!v.itemPos(day, node)) {
        const k = attentionItems(v, day).length;
        const s = freeSpot(v, day, h, k);
        v.addRef(day, node, s.x, s.y);
      }
      if (v.isRefIn(day, node)) v.addLink(h, node, "line");
    } else {
      v.removeLink(h, node);
      if (v.isRefIn(day, node)) v.removeRef(day, node);
    }
  });
  return true;
}
