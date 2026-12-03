// 版の手順(2026-12-04 修正23・利用者の決定): 整理の前の物を「〇〇1」として残し、整理した結果を「〇〇2」として作る。前の版は消さない。
// 2 つ目の版は複製しない。前の版の中の物を引用して、同じ並びで置いた新しいグループ(マニュアル「コピーはしない。引用していく」)。
// 並べ直し・グループ分け・要約は、そのあと新しい版の中で行う(引用の位置は版ごとに別なので、前の版の並びは変わらない)。
// 2 つの版のあいだに矢印と「何が変わったか」のノードを置く。
import type { TDNode } from "./types";
import type { Vault } from "./vault";

/** 題の末尾の版の番号(無ければ null) */
export function versionOf(title: string): { base: string; n: number } | null {
  const m = /^(.*?)(\d+)$/.exec(title.trim());
  return m ? { base: m[1], n: Number(m[2]) } : null;
}

/** group の次の版を作る。親のボード(parent)の中で group のすぐ右に置く。新しい版のグループと「何が変わったか」のノード */
export function newVersion(v: Vault, parent: string, group: string, size: (id: string) => { w: number; h: number } = () => ({ w: 160, h: 44 })): { group: TDNode; changes: TDNode } {
  const g = v.get(group);
  if (g?.type !== "group") throw new Error("グループではありません");
  const at = v.itemPos(parent, group);
  if (!at) throw new Error("そのボードにありません");
  return v.tx(() => {
    const title = g.title;
    let ver = versionOf(title);
    if (!ver) {
      // 番号の無い題は、今の物を「〇〇1」にする
      v.update(group, { title: title + "1" });
      ver = { base: title, n: 1 };
    }
    const items = v.itemsOf(group);
    const sz = size(group);
    const x = Math.round(at.x + sz.w + 220), y = Math.round(at.y);
    const ng = items.length
      ? v.quoteGroup(group, items.map((i) => i.id), x, y, ver.base + (ver.n + 1), v.strokesOf(group).map((s) => s.id))
      : v.create({ type: "group", title: ver.base + (ver.n + 1), group: parent, x, y });
    if (!items.length) return { group: ng, changes: v.create({ type: "text", title: "何が変わったか:", group: parent, x: x - 120, y: y + 80, fill: 2 }) };
    // quoteGroup は元のグループの中に作るので、親のボードへ移す
    v.moveToGroup(group, parent, ng.id, x, y);
    // 中の並びは元と同じ座標に(quoteGroup は左上を 0 にそろえるので、元の座標に戻す)
    v.move(ng.id, items.map((i) => ({ id: i.id, x: i.x, y: i.y })));
    v.addLink(group, ng.id, "arrow");
    const changes = v.create({ type: "text", title: "何が変わったか:", group: parent, x: Math.round(at.x + sz.w + 40), y: Math.round(at.y + sz.h + 60), fill: 2 });
    v.addLink(changes.id, ng.id, "line");
    return { group: v.get(ng.id)!, changes };
  });
}
