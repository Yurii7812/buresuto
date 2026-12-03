// 版の手順(2026-12-04 修正23・利用者の決定): 整理の前の物を「〇〇1」として残し、整理した結果を「〇〇2」として作る。前の版は消さない。
// 2 つ目の版は複製しない。前の版の中の物を引用して、同じ並びで置いた新しいグループ(マニュアル「コピーはしない。引用していく」)。
// 並べ直し・グループ分け・要約は、そのあと新しい版の中で行う(引用の位置は版ごとに別なので、前の版の並びは変わらない)。
// 2 つの版のあいだに矢印と「何が変わったか」のノードを置く。
// 題の末尾の数字だけでは版か分からない(「2026-12-04」「修正22」)ので、版の番号はノードの extra.version に持つ。
// - 末尾が数字でない題: 「数珠制作」→「数珠制作1」「数珠制作2」
// - 末尾が数字の題: 「修正22」→「修正22（版1）」「修正22（版2）」
// - 日付ボード(2026-12-04): 日記(Ctrl+D)が開くのは新しい版にしたいので、新しい版が「2026-12-04」の題を引き継ぎ、前の版を「2026-12-04（版1）」にする
import { parseDayGroup } from "./records";
import type { TDNode } from "./types";
import type { Vault } from "./vault";

interface Ver {
  base: string;
  n: number;
}

function nameOf(base: string, n: number): string {
  return /\d$/.test(base) ? `${base}（版${n}）` : base + n;
}

/** この物の版(extra.version があるときだけ) */
export function versionOf(v: Vault, id: string): Ver | null {
  const x = v.get(id)?.extra?.version as Ver | undefined;
  return x && typeof x.base === "string" && Number.isFinite(x.n) ? x : null;
}

/** group の次の版を作る。親のボード(parent)の中で group のすぐ右に置く。新しい版のグループと「何が変わったか」のノード */
export function newVersion(v: Vault, parent: string, group: string, size: (id: string) => { w: number; h: number } = () => ({ w: 160, h: 44 })): { group: TDNode; changes: TDNode } {
  const g = v.get(group);
  if (g?.type !== "group") throw new Error("グループではありません");
  const at = v.itemPos(parent, group);
  if (!at) throw new Error("そのボードにありません");
  return v.tx(() => {
    const ver = versionOf(v, group) ?? { base: g.title.trim(), n: 1 };
    const next: Ver = { base: ver.base, n: ver.n + 1 };
    const isDay = parseDayGroup(ver.base)?.title === "";
    // 前の版の題: 日付ボードは毎回「（版n）」を付けて日付ボードから外す。ほかは初めての版のときだけ「1」を付ける
    if (isDay || !versionOf(v, group)) v.update(group, { title: nameOf(ver.base, ver.n) });
    v.setExtra(group, { version: ver });
    const nextTitle = isDay ? ver.base : nameOf(ver.base, next.n);
    const items = v.itemsOf(group);
    const sz = size(group);
    const x = Math.round(at.x + sz.w + 220), y = Math.round(at.y);
    let ng: TDNode;
    if (items.length) {
      ng = v.quoteGroup(group, items.map((i) => i.id), x, y, nextTitle, v.strokesOf(group).map((s) => s.id));
      // quoteGroup は元のグループの中に作るので、親のボードへ移す。中の並びは元と同じ座標に
      v.moveToGroup(group, parent, ng.id, x, y);
      v.move(ng.id, items.map((i) => ({ id: i.id, x: i.x, y: i.y })));
    } else ng = v.create({ type: "group", title: nextTitle, group: parent, x, y });
    v.setExtra(ng.id, { version: next });
    v.addLink(group, ng.id, "arrow");
    const changes = v.create({ type: "text", title: "何が変わったか:", group: parent, x: Math.round(at.x + sz.w + 40), y: Math.round(at.y + sz.h + 60), fill: 2 });
    v.addLink(changes.id, ng.id, "line");
    return { group: v.get(ng.id)!, changes };
  });
}
