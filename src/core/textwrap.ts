// 長い文の折り返し(2026-12-04 修正23「長文が 1 行のまま横に巨大化する」)。
// 画面では CSS(style.css の .node.t-text)が max-width 480px で折り返す。ここは、画面に出ていないときの大きさの見積もりと、
// 「折り返す長さか」の見分けに使う。本文は変えない(改行を足さない)。
export const WRAP_W = 480;
/** 文字の左右の余白(padding 4px × 2 と枠 1px × 2) */
const PAD_X = 10;
const LINE_H = 23;

/** 1 文字のおよその幅(15px のとき)。漢字・かなは 1em、ASCII はおよそ 0.6em */
export function roughWidth(s: string, px = 15): number {
  let w = 0;
  for (const ch of s) w += /^[\x00-\x7f]$/.test(ch) ? 0.6 : 1;
  return w * px;
}

/** 折り返す長さの行があるか */
export function isLongText(title: string, px = 15): boolean {
  return title.split("\n").some((l) => roughWidth(l, px) + PAD_X > WRAP_W);
}

/** 文字のノードの、折り返したあとの大きさの見積もり。measure は 1 行の幅(無ければ roughWidth) */
export function wrappedSize(title: string, measure: (line: string) => number = (l) => roughWidth(l)): { w: number; h: number } {
  const inner = WRAP_W - PAD_X;
  let w = 0, rows = 0;
  for (const line of (title || " ").split("\n")) {
    const lw = measure(line);
    w = Math.max(w, Math.min(inner, lw));
    rows += Math.max(1, Math.ceil(lw / inner - 0.001));
  }
  return { w: Math.round(w + PAD_X), h: rows * LINE_H + 6 };
}
