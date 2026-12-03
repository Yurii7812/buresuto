// 日付ボードの 5 つの枝(2026-12-04 修正23・利用者の決定)。
// 新しい日の日付グループを作るとき、中心(その日の日付)と、予定・記録・相談・調べもの・決定の 5 つの枝を置く。
// 書き方はマニュアル: 実況は「記録」の下に時刻順で短く、相談・調べものの中身は各テーマのボードに置いて、ここには要約と線だけ、
// 日の終わりに各枝へ「何が決まったか」を 1 つずつ。すでにある日のボードは変えない(並べ直すのは別に頼まれたとき)。
import type { Vault } from "./vault";

export const DAY_BRANCHES = ["予定", "記録", "相談", "調べもの", "決定"] as const;

/** 中心の題(グループの題と同じにしない。検索や「同じ日のグループ」と紛れないように): 12月5日(金) */
export function dayCenterTitle(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const wd = "日月火水木金土"[new Date(y, m - 1, d).getDay()];
  return `${m}月${d}日(${wd})`;
}

/** その日のボードの中心(枝の名前の物に 3 本以上線が出ている文字のノード)と枝。無ければ null */
export function dayBranches(v: Vault, day: string): { center: string; branches: Record<string, string> } | null {
  for (const it of v.itemsOf(day)) {
    const n = v.get(it.id);
    if (it.ref || n?.type !== "text" || n.file) continue;
    const branches: Record<string, string> = {};
    for (const l of n.links) {
      const t = v.get(l.to);
      if (t && (DAY_BRANCHES as readonly string[]).includes(t.title.trim()) && v.itemPos(day, t.id)) branches[t.title.trim()] = t.id;
    }
    if (Object.keys(branches).length >= 3) return { center: n.id, branches };
  }
  return null;
}

/** 中心と 5 つの枝を置く(もうあれば何もしない)。中心の ID */
export function ensureDayBranches(v: Vault, day: string, at: { x: number; y: number } = { x: 0, y: 0 }): string | null {
  const g = v.get(day);
  if (g?.type !== "group") return null;
  const have = dayBranches(v, day);
  if (have) return have.center;
  const date = g.title.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  let center = "";
  v.tx(() => {
    center = v.create({ type: "text", title: dayCenterTitle(date), group: day, x: at.x - 45, y: at.y - 14, fill: 1 }).id;
    DAY_BRANCHES.forEach((name, i) => {
      // 右上から時計回りに、横長に散らす(縦は詰まって見えるので)
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / DAY_BRANCHES.length;
      const id = v.create({ type: "text", title: name, group: day, x: Math.round(at.x + Math.cos(a) * 300 - 30), y: Math.round(at.y + Math.sin(a) * 190 - 14), fill: 4 }).id;
      v.addLink(center, id, "line");
    });
  });
  return center;
}
