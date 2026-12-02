// チェックリスト: 済んでいない物を上、済んだ物を下に分ける(2026-12-03 利用者「チェックしたやつとチェックしてないやつを分けるように」)
import { describe, expect, it } from "vitest";
import { toggleTask as raw } from "../src/renderer/mdschema";
// 書き出しの記号は「*」(前から)。比べやすいよう「-」に
const toggleTask = (b: string, i: number) => raw(b, i).replace(/^(\s*)\* /gm, "$1- ");

describe("チェックリストを分ける", () => {
  it("チェックを付けた項目は下(済んだ物の先頭)へ、外した項目は上(済んでいない物の最後)へ。ほかの順は変えない", () => {
    const body = "- [ ] A\n- [ ] B\n- [ ] C\n- [x] D\n";
    const b1 = toggleTask(body, 1); // B を済みに
    expect(b1).toBe("- [ ] A\n- [ ] C\n- [x] B\n- [x] D\n");
    const b2 = toggleTask(b1, 3); // D を戻す
    expect(b2).toBe("- [ ] A\n- [ ] C\n- [ ] D\n- [x] B\n");
  });
  it("入れ子の項目は親といっしょに動く。前後の文章・ほかの箇条書きはそのまま", () => {
    const body = "メモ\n\n- [ ] 親\n  - [ ] 子\n- [ ] 次\n\n終わり\n";
    const out = toggleTask(body, 0);
    expect(out).toBe("メモ\n\n- [ ] 次\n- [x] 親\n  - [ ] 子\n\n終わり\n");
  });
  it("2 つ目のチェックリストも分ける", () => {
    const body = "- [ ] a\n- [ ] b\n\n見出し\n\n- [ ] c\n- [ ] d\n";
    expect(toggleTask(body, 2)).toBe("- [ ] a\n- [ ] b\n\n見出し\n\n- [ ] d\n- [x] c\n");
  });
});
