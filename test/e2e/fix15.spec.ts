// 画面の試験: 本物の Electron を起動する。vault と設定は一時ディレクトリ(利用者のフォルダには触らない)
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { flattenOutline, parseOutlineGraph } from "../../src/core/outline";

// 利用者の画面に窓を出さない: Wayland を外し、xvfb の見えない画面(X11)だけで起動する。
// xvfb-run の外では動かさない(npm run test:e2e を使う)
const HEADLESS_ARGS = ["--ozone-platform=x11", "."];
function headlessEnv(): Record<string, string> {
  if (!process.env.BURESUTO_HEADLESS) throw new Error("画面の試験は npm run test:e2e で(xvfb の中で)動かしてください");
  const env = { ...process.env } as Record<string, string>;
  delete env.WAYLAND_DISPLAY;
  delete env.ELECTRON_OZONE_PLATFORM_HINT;
  env.XDG_SESSION_TYPE = "x11";
  return env;
}
let app: ElectronApplication;
let page: Page;
let vault = "";
let userData = "";
let exportDir = "";
const shots = process.env.BURESUTO_SHOTS;

function mdFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of readdirSync(vault)) if (n.endsWith(".md")) out[n] = readFileSync(path.join(vault, n), "utf8");
  return out;
}
const titles = () => Object.values(mdFiles()).map((s) => s.match(/^title: (.*)$/m)?.[1]);
async function settle() {
  await page.waitForTimeout(700); // 自動保存(300ms)を待つ
}
async function shot(name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, name + ".png") });
}

test.beforeEach(async () => {
  const base = process.env.TMPDIR || tmpdir();
  vault = mkdtempSync(path.join(base, "td-vault-"));
  userData = mkdtempSync(path.join(base, "td-user-"));
  exportDir = mkdtempSync(path.join(base, "td-export-"));
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1", BURESUTO_EXPORT_DIR: exportDir } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
});
test.afterEach(async () => {
  await app.close();
  rmSync(vault, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
  rmSync(exportDir, { recursive: true, force: true });
});

async function write(x: number, y: number, t: string) {
  await page.mouse.click(x, y);
  await page.keyboard.type(t);
  await page.keyboard.press("Escape");
  await expect(page.locator(".node:not(.editing)", { hasText: t })).toHaveCount(1);
}
const idOf = (t: string) => Object.entries(mdFiles()).find(([, s]) => s.includes(`title: ${t}\n`))![0].replace(".md", "");


// ---------- 2026-11-27 修正15 ----------
async function newNote(x: number, y: number, title: string) {
  await page.mouse.click(x, y, { button: "right" });
  await page.getByText("ノートを作る").click();
  await expect(page.locator(".popup.expanded")).toBeVisible();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
}

test("修正15: Esc ではノートを閉じない・Ctrl+← でボードへ(タブは残る)・空行が残る・題は本文の列に大きく", async () => {
  await newNote(400, 300, "日記");
  await expect(page.locator(".popup.expanded .pop-body .inline-title")).toHaveValue("日記");
  await page.keyboard.type("a");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b");
  await page.keyboard.press("Escape");
  await expect(page.locator(".popup.expanded")).toBeVisible();
  await settle();
  const note = () => Object.values(mdFiles()).find((s) => s.includes("title: 日記\n"))!;
  expect(note()).toContain("a\n\n\n\nb");
  await page.keyboard.press("Control+ArrowLeft");
  await expect(page.locator(".popup.expanded")).toHaveCount(0);
  await expect(page.locator(".tabbar .tab")).toHaveCount(2);
  await shot("15-board-after-back");
  // 開き直しても空行はそのまま
  await page.locator(".tabbar .tab.note-tab").click();
  await expect(page.locator(".popup.expanded .ProseMirror > p")).toHaveCount(4);
  await shot("15-note");
});

test("修正15: 右クリックのファイル・チェック・表に絵がある。チェックは開かず、最後の項目は消えない(kind: check)", async () => {
  await page.mouse.click(400, 300, { button: "right" });
  for (const t of ["ファイル", "チェックリスト", "表("]) {
    const b = page.locator(`.ctxmenu .menubar button[title^="${t}"]`);
    await expect(b).toHaveCount(1);
    expect(await b.locator("svg path, svg rect").count()).toBeGreaterThan(0);
  }
  await page.locator('.ctxmenu .menubar button[title^="チェックリスト"]').click();
  await expect(page.locator(".popup.expanded")).toHaveCount(0);
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".node .task-box:visible")).toHaveCount(1);
  await page.mouse.click(900, 600);
  await settle();
  const f = Object.values(mdFiles()).find((s) => s.includes("type: note"))!;
  expect(f).toContain("kind: check");
  expect(f).toContain("[ ]");
  await expect(page.locator(".popup.expanded")).toHaveCount(0);
});

test("修正15: Ctrl+T は右端に開く・タブの上でホイール", async () => {
  await page.keyboard.press("Control+t");
  await page.keyboard.press("Control+t");
  await expect(page.locator(".tabbar .tab")).toHaveCount(3);
  await page.locator(".tabbar .tab").first().click();
  await page.keyboard.press("Control+t");
  await expect(page.locator(".tabbar .tab")).toHaveCount(4);
  await expect(page.locator(".tabbar .tab").nth(3)).toHaveClass(/active/);
  await page.locator(".tabbar .tab").first().click();
  await page.locator(".tabbar .tab").first().hover();
  await page.mouse.wheel(0, 100);
  await expect(page.locator(".tabbar .tab").nth(1)).toHaveClass(/active/);
  await page.mouse.wheel(0, -100);
  await expect(page.locator(".tabbar .tab").nth(0)).toHaveClass(/active/);
});

test("修正15: Alt+A でつながりを全部選ぶ・Shift+Alt+A は線を引いた向きの先だけ", async () => {
  await page.mouse.click(300, 300);
  await page.keyboard.type("親");
  await page.keyboard.press("Tab");
  await page.keyboard.type("子");
  await page.keyboard.press("Tab");
  await page.keyboard.type("孫");
  await page.keyboard.press("Escape");
  await write(900, 650, "離れ");
  await settle();
  await page.locator(".node", { hasText: "孫" }).click({ modifiers: ["Control"] });
  await page.keyboard.press("Alt+a");
  await expect(page.locator(".node.selected")).toHaveCount(3);
  await expect(page.locator(".node.selected", { hasText: "離れ" })).toHaveCount(0);
  // Shift+Alt+A: 子から先(孫)だけ
  await page.keyboard.press("Escape");
  await page.locator(".node", { hasText: "子" }).first().click({ modifiers: ["Control"] });
  await page.keyboard.press("Shift+Alt+A");
  await expect(page.locator(".node.selected")).toHaveCount(2);
  await expect(page.locator(".node.selected", { hasText: "親" })).toHaveCount(0);
});

test("修正15: 文を選んで Ctrl+Q でリンク・ノートのバックリンク(引用された所を押すと光る、Esc で消える)", async () => {
  await newNote(300, 300, "元");
  await page.keyboard.type("大事な一文です");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+ArrowLeft");
  await newNote(600, 300, "先");
  await page.keyboard.type("あれ");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Control+q");
  await settle();
  await settle();
  const src = idOf("元");
  const dst = Object.values(mdFiles()).find((s) => s.includes("title: 先\n"))!;
  if (!dst) console.log(JSON.stringify(mdFiles(), null, 1));
  expect(dst).toMatch(new RegExp(`\\[あれ\\]\\(${src}\\.md#q-[a-z0-9]{8}\\)`));
  // 同じボードでも参照元カードを表示し、そのカードからノートを開ける。
  await page.keyboard.press("Control+ArrowLeft");
  await page.locator(".tbtn.backlinks-btn").click();
  await expect(page.locator(".tbtn.backlinks-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".backlink-line")).toHaveCount(1);
  await expect(page.locator(".node.backlink-source strong")).toHaveText("先");
  await page.locator(".node.backlink-source").click();
  await expect(page.locator(".popup.expanded")).toBeVisible();
  // 引用した文章へのリンクを押すと、従来どおり引用された箇所が光る。
  await page.locator(".ProseMirror a").click();
  await page.locator(".linkbubble").click();
  await expect(page.locator(".ProseMirror .flash")).toHaveCount(1);
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ProseMirror .flash")).toHaveCount(0);
});

test("修正15: ボードのバックリンク: ほかのボードのノートの本文からのリンクを、この画面のまま周りに出す", async () => {
  await write(300, 300, "的");
  // グループを作って、その中のノートから「的」へリンク
  await page.mouse.click(700, 300, { button: "right" });
  await page.getByText("ここにグループを作る").click();
  await page.keyboard.type("箱");
  await page.keyboard.press("Enter");
  await settle();
  await page.locator(".node.t-group", { hasText: "箱" }).click();
  await newNote(400, 300, "参照");
  await page.keyboard.press("Control+l");
  await page.keyboard.type("的");
  await page.keyboard.press("Enter");
  await settle();
  await page.keyboard.press("Control+ArrowLeft");
  await page.keyboard.press("Control+Home");
  await expect(page.locator(".node", { hasText: "的" })).toHaveCount(1);
  const button = page.locator(".tbtn.backlinks-btn");
  const source = page.locator(".node.backlink-source");
  await expect(page.locator(".node-backlinks")).toHaveCount(0);
  await expect(page.locator(".tbtn.whole-btn")).toHaveCount(0);
  await button.click();
  const spot = await source.evaluate((e) => ({ x: (e as HTMLElement).offsetLeft, y: (e as HTMLElement).offsetTop }));
  await button.click();
  const blocker = await page.evaluate(({ x, y }) => {
    const { vault, canvas } = (window as any).__app;
    const n = vault.create({ type: "text", group: canvas.group, title: "隣の文", x, y });
    canvas.renderNow();
    return n.id;
  }, spot);
  const neighbor = page.locator(`.node[data-id="${blocker}"]`);
  await button.click();
  await expect(source.locator("strong")).toHaveText("参照");
  // 札はボードの物を押しのけず、よけて置く(2026-11-30 修正19)
  await expect.poll(() => neighbor.evaluate((e) => (e as HTMLElement).style.translate)).toBe("");
  const [cardBox, nearBox] = [await source.boundingBox(), await neighbor.boundingBox()];
  expect(cardBox && nearBox && (cardBox.x + cardBox.width <= nearBox.x || nearBox.x + nearBox.width <= cardBox.x || cardBox.y + cardBox.height <= nearBox.y || nearBox.y + nearBox.height <= cardBox.y)).toBe(true);
  expect(await page.evaluate((id) => {
    const { vault, canvas } = (window as any).__app;
    const p = vault.itemPos(canvas.group, id);
    return { x: p.x, y: p.y };
  }, blocker)).toEqual(spot);
  await button.click();
  await expect(page.locator(".node.backlink-source")).toHaveCount(0);
  await expect.poll(() => neighbor.evaluate((e) => (e as HTMLElement).style.translate)).toBe("");
  await button.click();
  await page.locator(".node.t-group", { hasText: /^箱$/ }).click();
  await expect(page.locator(".tbtn.backlinks-btn")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".tbtn.backlinks-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".backlink-line")).toHaveCount(1);
  await expect(page.locator(".island")).toHaveCount(0);
  await page.locator(".node.backlink-source", { hasText: "参照" }).click();
  await expect(page.locator(".popup.expanded .inline-title")).toHaveValue("参照");
});

test("修正15(2): 書き出しは画面を写した絵(画面と同じ)。選んだ物だけも", async () => {
  await write(300, 200, "書き出す文字");
  await write(500, 400, "もう一つ");
  await page.locator(".tbtn.export").click();
  await page.getByText("画像(.png)").click();
  await expect.poll(() => readdirSync(exportDir)).toEqual(["ホーム.png"]);
  const png = readFileSync(path.join(exportDir, "ホーム.png"));
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  const w = png.readUInt32BE(16), hh = png.readUInt32BE(20);
  expect(w).toBeGreaterThan(400); // 2 倍の画質で、文字 2 つと余白が入る大きさ
  expect(hh).toBeGreaterThan(300);
  if (shots) writeFileSync(path.join(shots, "15-export.png"), png);
  // 写したあとは、画面は元のまま
  await expect(page.locator(".node", { hasText: "書き出す文字" })).toBeVisible();
});

test("修正15(2): 文字を書いて画面の外へ伸びても、そのあと範囲選択の位置がずれない", async () => {
  await page.mouse.click(1150, 300);
  await page.keyboard.type("とても長い文字をここに書いて画面の右の外まで伸ばしてみるとどうなるかを確かめるための文章です");
  await page.keyboard.press("Escape");
  // スクロールしても、すぐ画面の移動に置き換わる(scroll のできごとは少し遅れて来る)
  await expect.poll(() => page.locator(".canvas").first().evaluate((e) => e.scrollLeft)).toBe(0);
  // 何もない所で範囲選択: 箱がマウスの所に出る
  await page.mouse.move(200, 500);
  await page.mouse.down();
  await page.mouse.move(400, 650, { steps: 5 });
  const box = await page.locator(".rubber").boundingBox();
  await page.mouse.up();
  expect(Math.abs(box!.x - 200)).toBeLessThan(4);
});

test("修正15(2): コピーした字下げの文章を Ctrl+Q でマインドマップに・URL の文字は 1 回クリックで開く(書き直さない)", async () => {
  await page.evaluate(() => navigator.clipboard.writeText("a\n aa\n   aaa\n b\n\tc"));
  await page.mouse.move(400, 300);
  await page.locator(".canvas").first().click({ position: { x: 400, y: 300 } });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+q");
  await expect(page.locator(".node.t-text")).toHaveCount(5);
  await expect(page.locator(".edges .edge")).toHaveCount(4);
  await settle();
  const a = Object.values(mdFiles()).find((s) => /title: a\n/.test(s))!;
  expect(a).toMatch(/links:/);
  await shot("15-outline");
  // URL の文字
  await write(300, 650, "https://example.com/");
  const link = page.locator(".node a.node-url", { hasText: "https://example.com/" });
  await expect(link).toHaveAttribute("href", "https://example.com/");
  await link.click();
  await expect(page.locator("textarea.draft")).toHaveCount(0);
  await expect.poll(() => app.evaluate(() => (globalThis as { __buresutoOpened?: string[] }).__buresutoOpened ?? [])).toContain("https://example.com/");
});

test("修正15(3): 線はまっすぐ・選ぶと線が太く色付きでつながる文字に下線・Alt+D で線と重なる文字だけどかす・番号 (n) で網を貼る(線の言葉は子の行の頭のかっこ)", async () => {
  // 親と子をつなぎ、その線の上に別の文字を置く
  await page.evaluate(() => {
    const a = (window as any).__app;
    const v = a.vault, g = a.canvas.group;
    const p = v.create({ type: "text", title: "左の親", group: g, x: 200, y: 300 });
    const c = v.create({ type: "text", title: "右の子", group: g, x: 700, y: 300 });
    v.create({ type: "text", title: "じゃま", group: g, x: 430, y: 296 });
    v.create({ type: "text", title: "離れた物", group: g, x: 430, y: 600 });
    v.addLink(p.id, c.id);
    a.canvas.renderNow();
  });
  // まっすぐ(折れ線ではない)
  const d = await page.locator(".edge-lines .edge .vis").first().getAttribute("d");
  expect(d).toBeTruthy();
  expect(d!.match(/[LQA]/g)!.length).toBe(1);
  // ホバーだけでも強調し、離れると選択や強調が残らない。
  const parent = page.locator(".node", { hasText: "左の親" });
  await parent.hover();
  await expect(parent).toHaveClass(/hl-hover/);
  await expect(parent).not.toHaveClass(/selected/);
  await expect(page.locator(".edge-hot .h-vis")).toHaveCount(1);
  await page.mouse.move(12, 70);
  await expect(page.locator(".edge-hot .h-vis")).toHaveCount(0);
  // 選ぶと強調
  await parent.click({ modifiers: ["Control"] });
  await expect(page.locator(".edge.hl")).toHaveCount(1);
  await expect(page.locator(".edge-hot .h-vis")).toHaveCount(1); // 手前に描く写し
  await expect(page.locator(".node.hl-near", { hasText: "右の子" })).toHaveCount(1);
  await expect(page.locator(".node.hl-near", { hasText: "離れた物" })).toHaveCount(0);
  // 見え方(2026-11-28 利用者が選んだ): 子は点線の枠、線は青いだけで太さはそのまま
  expect(await page.locator(".node.hl-near", { hasText: "右の子" }).evaluate((e) => getComputedStyle(e).outlineStyle)).toBe("dashed");
  expect(await page.locator(".edge-hot .h-vis").evaluate((e) => getComputedStyle(e).strokeWidth)).toBe("1.5px");
  await shot("15-emphasis");
  await page.keyboard.press("Escape");
  await expect(parent).not.toHaveClass(/selected/);
  await page.mouse.move(12, 70);
  await expect(page.locator(".edge.hl")).toHaveCount(0);
  // Alt+D: じゃまだけが動く
  const before = await page.evaluate(() => {
    const a = (window as any).__app;
    const pos = (t: string) => a.vault.itemPos(a.canvas.group, [...a.vault.nodes.values()].find((n: any) => n.title === t).id);
    return { j: pos("じゃま"), f: pos("離れた物"), p: pos("左の親") };
  });
  await page.keyboard.press("Alt+d");
  await settle();
  const after = await page.evaluate(() => {
    const a = (window as any).__app;
    const pos = (t: string) => a.vault.itemPos(a.canvas.group, [...a.vault.nodes.values()].find((n: any) => n.title === t).id);
    return { j: pos("じゃま"), f: pos("離れた物"), p: pos("左の親") };
  });
  expect(after.j).not.toEqual(before.j);
  expect(after.f).toEqual(before.f);
  expect(after.p).toEqual(before.p);
  expect(Math.hypot(after.j.x - before.j.x, after.j.y - before.j.y)).toBeLessThan(80); // 少しだけ
  await page.keyboard.press("Control+z");
  await expect.poll(() => page.evaluate(() => {
    const a = (window as any).__app;
    return a.vault.itemPos(a.canvas.group, [...a.vault.nodes.values()].find((n: any) => n.title === "じゃま").id);
  })).toEqual(before.j);
  // 番号で網: (1) を 2 か所から
  await page.evaluate(() => navigator.clipboard.writeText("気候変動 (1)\n  海面上昇\n農業\n  (1)\n農業\n  (打撃)収入"));
  await page.mouse.move(400, 150);
  await page.keyboard.press("Control+q");
  await expect(page.locator(".node", { hasText: "気候変動" })).toHaveCount(1);
  await expect(page.locator(".node", { hasText: /^農業$/ })).toHaveCount(2); // 別々に書いた「農業」は別の物
  await expect(page.locator(".elabel", { hasText: "打撃" })).toHaveCount(1);
  await shot("15-network");
});

test("修正15(4): JSON Canvas・網の箇条書き・OPML に書き出せる。.canvas を落とすと同じ形で置ける", async () => {
  await page.evaluate(() => navigator.clipboard.writeText("親\n  子1\n  (理由)子2 (1)\n別\n  (1)"));
  await page.mouse.move(400, 300);
  await page.keyboard.press("Control+q");
  await expect(page.locator(".node.t-text")).toHaveCount(4);
  await page.keyboard.press("Escape");
  for (const label of ["JSON Canvas(.canvas)", "網の箇条書き(.md)", "OPML(.opml)"]) {
    await page.locator(".tbtn.export").click();
    await page.locator(".ctxmenu .item", { hasText: label }).first().click();
  }
  await expect.poll(() => readdirSync(exportDir).sort()).toEqual(["ホーム.canvas", "ホーム.md", "ホーム.opml"]);
  const outline = readFileSync(path.join(exportDir, "ホーム.md"), "utf8");
  const linked = parseOutlineGraph(outline);
  const flat = flattenOutline(linked.roots);
  const connections = [
    ...flat.filter(({ parent }) => parent >= 0).map(({ parent, node }) => [flat[parent].node.title, node.title, node.label ?? ""]),
    ...linked.links.map(({ from, to, label }) => [from.title, to.title, label ?? ""]),
  ];
  expect(connections).toHaveLength(3);
  expect(connections).toEqual(expect.arrayContaining([["親", "子1", ""], ["親", "子2", "理由"], ["別", "子2", ""]]));
  const cv = JSON.parse(readFileSync(path.join(exportDir, "ホーム.canvas"), "utf8"));
  expect(cv.nodes).toHaveLength(4);
  expect(cv.edges).toHaveLength(3);
  // .canvas を落とす: 4 つ増える
  const text = readFileSync(path.join(exportDir, "ホーム.canvas"), "utf8");
  await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], "共有.canvas", { type: "application/json" }));
    const el = document.querySelector(".canvas")!;
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: 300, clientY: 600, bubbles: true, cancelable: true }));
  }, text);
  await expect(page.locator(".node.t-text")).toHaveCount(8);
  await expect(page.locator(".elabel", { hasText: "理由" })).toHaveCount(2);
});

test("修正17: グループ内を広げ、外側は周囲のノードの手前で止まる", async () => {
  const before = await page.evaluate(() => {
    const a = (window as any).__app;
    const v = a.vault, root = a.canvas.group;
    const group = v.create({ type: "group", title: "グループ", group: root, x: 180, y: 200 });
    const other = v.create({ type: "text", title: "別の文字", group: root, x: 440, y: 200 });
    const obstacle = v.create({ type: "text", title: "障害物", group: root, x: 506, y: 200 });
    const L = v.create({ type: "text", title: "左", group: group.id, x: 0, y: 0 });
    const R = v.create({ type: "text", title: "右", group: group.id, x: 200, y: 0 });
    a.canvas.renderNow();
    const r = a.canvas.rectOf(other.id);
    v.move(root, [{ id: obstacle.id, x: r.x + r.w + 8, y: r.y }]);
    a.canvas.renderNow();
    const get = (g: string, id: string) => v.itemPos(g, id).x;
    a.canvas.setSelection([group.id, other.id]);
    a.canvas.el.focus();
    return { root, group: group.id, other: other.id, obstacle: obstacle.id, children: [L.id, R.id], outer: [get(root, group.id), get(root, other.id), get(root, obstacle.id)] };
  });
  await page.keyboard.press("Alt+ArrowUp");
  const after = await page.evaluate(({ root, group, other, obstacle, children }) => {
    const a = (window as any).__app;
    const v = a.vault;
    const get = (g: string, id: string) => v.itemPos(g, id).x;
    return {
      outer: [get(root, group), get(root, other), get(root, obstacle)],
      inner: children.map((id: string) => get(group, id)),
      right: a.canvas.rectOf(other).x + a.canvas.rectOf(other).w,
    };
  }, before);
  expect(after.outer[0]).toBeLessThan(before.outer[0]);
  expect(after.outer[1]).toBeGreaterThan(before.outer[1]);
  expect(after.outer[2]).toBe(before.outer[2]);
  expect(after.right).toBeLessThanOrEqual(after.outer[2]);
  expect(after.inner[1] - after.inner[0]).toBeGreaterThan(200);
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(({ root, group, other }) => {
    const v = (window as any).__app.vault;
    return [v.itemPos(root, group).x, v.itemPos(root, other).x];
  }, before)).toEqual(before.outer.slice(0, 2));
});

test("修正17: 設定から英語を選ぶと再起動後の画面に反映する", async () => {
  await page.keyboard.press("Control+/");
  await expect(page.locator(".modal.settings")).toBeVisible();
  await page.getByLabel("言語 / Language").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator(".share-btn")).toHaveAttribute("data-label", "Share");
  await page.keyboard.press("Control+/");
  await expect(page.locator(".modal.settings .modal-title").first()).toHaveText("Settings");
});

test("配置: 整理で選択範囲の重なりと大きすぎる空白を解消し、Ctrl+Z で一度に戻す", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const create = (title: string, x: number, y: number) =>
      vault.create({ type: "text", title, group: canvas.group, x, y }).id;
    const parent = create("起点", 150, 200);
    const overlap = create("重なった文", 152, 200);
    const spaced = create("ほどよい距離", 150, 300);
    const distant = create("離れた文", 700, 205);
    const outside = create("範囲外", 505, 202);
    vault.addLink(parent, overlap);
    vault.addLink(parent, distant);
    canvas.renderNow();
    canvas.setSelection([parent, overlap, spaced, distant]);
    canvas.el.focus();
    return { parent, overlap, spaced, distant, outside };
  });
  const geometry = () => page.evaluate((ids) => {
    const { canvas } = (window as any).__app;
    return Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, canvas.rectOf(id)]));
  }, ids);
  const before = await geometry();
  await expect(page.locator(".tidy-panel")).toBeHidden(); // つまみはふだんしまう
  await page.getByRole("button", { name: "整理", exact: true }).click();
  const after = await geometry();
  const separate = (a: typeof after.parent, b: typeof after.parent) =>
    a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  const picked = [after.parent, after.overlap, after.spaced, after.distant];
  for (let i = 0; i < picked.length; i++) for (let j = i + 1; j < picked.length; j++) expect(separate(picked[i], picked[j])).toBe(true);
  for (const r of picked) expect(separate(r, after.outside)).toBe(true);
  const dist = (a: typeof after.parent, b: typeof after.parent) => Math.hypot(a.x - b.x, a.y - b.y);
  expect(dist(after.distant, after.parent)).toBeLessThan(dist(before.distant, before.parent) - 200);
  expect(after.outside).toEqual(before.outside); // 選んでいない物は動かさない
  await page.keyboard.press("Control+z");
  await expect.poll(geometry).toEqual(before);
});

test("修正19: 整理の横の設定でつまみを出し、動かすとすぐ並び直る(Ctrl+Z 1 回で整理の前へ)", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const out: string[] = [];
    for (let i = 0; i < 6; i++) out.push(vault.create({ type: "text", title: "文" + i, group: canvas.group, x: 300 + (i % 3) * 20, y: 300 + Math.floor(i / 3) * 10 }).id);
    vault.addLink(out[0], out[1]);
    vault.addLink(out[0], out[2]);
    canvas.renderNow();
    canvas.setSelection(out);
    canvas.el.focus();
    return out;
  });
  const geometry = () => page.evaluate((ids) => {
    const { canvas } = (window as any).__app;
    return ids.map((id: string) => canvas.rectOf(id));
  }, ids);
  const before = await geometry();
  const panel = page.locator(".tidy-panel");
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "整理と配置" }).click();
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "整理", exact: true }).click();
  const first = await geometry();
  expect(first).not.toEqual(before);
  // 隙間を広げると、並び直して全体が広がる
  await panel.getByLabel("つながっている物の隙間").fill("80");
  const spread = (rs: { x: number; y: number; w: number; h: number }[]) => Math.max(...rs.map((r) => r.x + r.w)) - Math.min(...rs.map((r) => r.x)) + Math.max(...rs.map((r) => r.y + r.h)) - Math.min(...rs.map((r) => r.y));
  await expect.poll(async () => spread(await geometry())).toBeGreaterThan(spread(first) + 40);
  await shot("tidy-panel");
  // 別の並び
  const wide = await geometry();
  await panel.getByRole("button", { name: "別の並び" }).click();
  await expect.poll(geometry).not.toEqual(wide);
  // 何度動かしても、Ctrl+Z 1 回で整理の前へ
  await page.evaluate(() => (window as any).__app.canvas.el.focus());
  await page.keyboard.press("Control+z");
  await expect.poll(geometry).toEqual(before);
  await panel.getByLabel("つながっている物の隙間").fill("34");
});

test("修正20: 名前順に並べる(数は数の順)・引用の色はこのボードだけ・引用は左の線", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const a = vault.create({ type: "text", title: "修正10", group: canvas.group, x: 400, y: 100 }).id;
    const b = vault.create({ type: "text", title: "修正2", group: canvas.group, x: 100, y: 300 }).id;
    const c = vault.create({ type: "text", title: "修正1", group: canvas.group, x: 250, y: 200 }).id;
    const box = vault.create({ type: "group", title: "元の箱", group: canvas.group, x: 700, y: 400 }).id;
    const orig = vault.create({ type: "text", title: "元の文", group: box, x: 0, y: 0 }).id;
    vault.update(orig, { color: 1 });
    vault.addRef(canvas.group, orig, 600, 200);
    canvas.renderNow();
    canvas.setSelection([a, b, c]);
    canvas.sortSelection("name");
    return { a, b, c, box, orig };
  });
  const pos = await page.evaluate((ids) => {
    const { canvas } = (window as any).__app;
    return [ids.c, ids.b, ids.a].map((id: string) => canvas.rectOf(id));
  }, ids);
  expect(pos[0].y).toBeLessThan(pos[1].y);
  expect(pos[1].y).toBeLessThan(pos[2].y);
  expect(pos[0].x).toBe(pos[1].x);
  // 引用の色を、このボードでだけ変える(元の文は赤のまま)
  const quote = page.locator(`.node.ref[data-id="${ids.orig}"]`);
  await expect(quote).toHaveClass(/\bc1\b/);
  await quote.click({ button: "right" });
  await page.getByRole("button", { name: /^(文字の色|文字色|色) 6$/ }).first().click();
  await expect(quote).toHaveClass(/\bc6\b/);
  expect(await page.evaluate((id) => (window as any).__app.vault.get(id).color, ids.orig)).toBe(1);
  await settle();
  const boxFile = Object.entries(mdFiles()).find(([, t]) => t.includes(`id: ${ids.orig}, x: 600`));
  expect(boxFile?.[1]).toMatch(/color: 6/);
  // 文字のまわりは何も重ねない(枠なし)。左に線
  await page.evaluate(() => (window as any).__app.canvas.setSelection([]));
  const look = await quote.evaluate((e) => ({ outline: getComputedStyle(e).outlineStyle, line: getComputedStyle(e, "::before").width }));
  expect(look.outline).toBe("none");
  expect(look.line).toBe("3px");
  await shot("quote-line");
});

test("修正21: グループの中でバックリンクを付けると、上の端にこのグループの居場所が道標で出る", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const g = vault.create({ type: "group", title: "ブレストの思想", group: canvas.group, x: 300, y: 300 }).id;
    vault.create({ type: "text", title: "中の文", group: g, x: 0, y: 0 });
    const q = vault.create({ type: "group", title: "2026-11-27", group: canvas.group, x: 600, y: 300 }).id;
    vault.addRef(q, g, 50, 50);
    const n = vault.create({ type: "note", title: "ブレストの補助", group: canvas.group, x: 300, y: 500 }).id;
    vault.setBody(n, `[ブレストの思想](${g}.md) の補助として`);
    canvas.renderNow();
    (window as any).__app.openGroup(g);
    return { g, q, n };
  });
  const bar = page.locator(".place-bar");
  await expect(bar).toBeHidden();
  await page.locator(".tbtn.backlinks-btn").click();
  await expect(bar).toBeVisible();
  await expect(bar.locator(".place-sign")).toHaveCount(3);
  await expect(bar.locator(".place-sign", { hasText: "所属" })).toContainText("ホーム");
  await expect(bar.locator(".place-sign", { hasText: "ここで引用" })).toContainText("2026-11-27");
  await expect(bar.locator(".place-sign", { hasText: "本文からリンク" })).toContainText("ブレストの補助");
  await shot("place-bar");
  await bar.locator(".place-sign", { hasText: "ここで引用" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__app.canvas.group)).toBe(ids.q);
  // 飛んだ先(2026-11-27)の居場所はホームだけ
  await expect(bar.locator(".place-sign")).toHaveCount(1);
  await expect(bar.locator(".place-sign")).toContainText("ホーム");
  // 幅より多いときは、バーの上のホイールで横に動く(ボードは動かない)
  await page.evaluate(() => {
    const { vault, canvas } = (window as any).__app;
    for (let i = 0; i < 14; i++) vault.addRef(vault.create({ type: "group", title: "とても長い名前の引用しているグループ " + i, group: "root", x: 2000 + i * 300, y: 2000 }).id, canvas.group, 0, 0);
    canvas.renderNow();
  });
  await expect(bar.locator(".place-sign")).toHaveCount(15);
  const view = await page.evaluate(() => ({ ...(window as any).__app.canvas.view }));
  const box = (await bar.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => bar.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => ({ ...(window as any).__app.canvas.view }))).toEqual(view);
  await page.locator(".tbtn.backlinks-btn").click();
});

test("修正22: 名前順に四角く並べる(上から下へ詰めて列ごとに右へ)・Ctrl+Shift+B・ショートカットのキーボードの絵", async () => {
  const ids: string[] = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const out: string[] = [];
    for (let i = 20; i >= 2; i--) out.push(vault.create({ type: "group", title: "修正" + i, group: canvas.group, x: 100 + ((i * 137) % 700), y: 100 + ((i * 59) % 400) }).id);
    canvas.renderNow();
    canvas.setSelection(out);
    canvas.el.focus();
    return out.reverse(); // 修正2 … 修正20
  });
  await page.getByRole("button", { name: "整理と配置" }).click();
  const panel = page.locator(".tidy-panel");
  await expect(panel.locator(".arr-tool")).toHaveCount(5);
  await panel.getByRole("button", { name: /^四角/ }).click();
  await panel.getByRole("button", { name: "名前順", exact: true }).click();
  await shot("arrange-panel");
  const rects = await page.evaluate((ids) => ids.map((id: string) => (window as any).__app.canvas.rectOf(id)), ids);
  const xs = [...new Set(rects.map((r: { x: number }) => r.x))].sort((a: any, b: any) => a - b);
  expect(xs.length).toBe(3); // 19 個は 3 列
  const rows = Math.ceil(19 / 3);
  for (let k = 1; k < 19; k++) {
    const a = rects[k - 1], b = rects[k];
    if (k % rows) (expect(b.x).toBe(a.x), expect(b.y).toBeGreaterThan(a.y)); // 同じ列は下へ
    else expect(b.x).toBeGreaterThan(a.x); // 次の列
  }
  await page.keyboard.press("Control+z");
  // Ctrl+Shift+B でバックリンク
  const bl = page.locator(".tbtn.backlinks-btn");
  await page.keyboard.press("Control+Shift+B");
  await expect(bl).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Shift+B");
  await expect(bl).toHaveAttribute("aria-pressed", "false");
  // ショートカットのキーボードの絵: Ctrl の段で F に「検索」
  await page.keyboard.press("Control+/");
  const f = page.locator(".kb-key", { has: page.locator(".kb-cap", { hasText: /^F$/ }) });
  await expect(f).toHaveClass(/used/);
  await f.hover();
  await expect(page.locator(".kb-caption")).toContainText("Ctrl+F");
  await page.locator(".kb-tab", { hasText: "Ctrl+Shift" }).click();
  await expect(page.locator(".kb-key.used", { has: page.locator(".kb-cap", { hasText: /^B$/ }) })).toHaveCount(1);
  await shot("keyboard-map");
  await page.keyboard.press("Escape");
});

test("修正25: 書き出しでは、選んだ物につながる線の青・つながっている文字の点線の枠を写さない(終わったら戻る)", async () => {
  const r = await page.evaluate(async () => {
    const { canvas, vault } = (window as any).__app;
    const a = vault.create({ type: "text", title: "選んだ文", group: canvas.group, x: 300, y: 300 }).id;
    const b = vault.create({ type: "text", title: "つながっている文", group: canvas.group, x: 520, y: 360 }).id;
    vault.addLink(a, b);
    canvas.renderNow();
    canvas.setSelection([a]);
    await new Promise((ok) => setTimeout(ok, 100));
    const count = () => ({ hl: document.querySelectorAll(".edge.hl").length, hot: document.querySelectorAll(".edge-hot .hot-line").length, near: document.querySelectorAll(".node.hl-near").length, sel: document.querySelectorAll(".node.selected").length });
    const before = count();
    const p = canvas.capture(1, { ids: [a, b], strokes: [] });
    await new Promise((ok) => setTimeout(ok, 20));
    const mid = { ...count(), capturing: document.body.classList.contains("capturing") };
    await p;
    return { before, mid, after: count() };
  });
  expect(r.before.hl).toBeGreaterThan(0);
  expect(r.before.near).toBeGreaterThan(0);
  expect(r.mid.capturing).toBe(true);
  expect(r.mid).toMatchObject({ hl: 0, hot: 0, near: 0, sel: 0 });
  expect(r.after).toEqual(r.before);
});

test("修正18: Backspace は選択を削除せず履歴へ戻り、Delete は削除する", async () => {
  const data = await page.evaluate(() => {
    const a = (window as any).__app;
    const g = a.vault.create({ type: "group", group: a.canvas.group, title: "戻る前のグループ", x: 100, y: 100 });
    const n = a.vault.create({ type: "text", group: g.id, title: "消さない文", x: 100, y: 100 });
    a.openGroup(g.id);
    a.canvas.setSelection([n.id]);
    a.canvas.el.focus();
    return { group: g.id, node: n.id };
  });
  await page.keyboard.press("Backspace");
  await expect(page.locator(".node.t-group", { hasText: "戻る前のグループ" })).toBeVisible();
  await page.evaluate(({ group, node }) => {
    const a = (window as any).__app;
    a.openGroup(group);
    a.canvas.renderNow();
    a.canvas.setSelection([node]);
  }, data);
  await expect(page.locator(".node.t-text", { hasText: "消さない文" })).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(page.locator(".node.t-text", { hasText: "消さない文" })).toHaveCount(0);
});

test("修正18: チェック項目を Alt+矢印で移し、字下げ付きの文を貼れる", async () => {
  await page.mouse.click(400, 300, { button: "right" });
  await page.locator('.ctxmenu .menubar button[title^="チェックリスト"]').click();
  const editor = page.locator(".popup.inline .ProseMirror");
  await expect(editor).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText("親\n  子\n    孫\n次"));
  await page.keyboard.press("Control+v");
  await expect(editor.locator("li.task > .task-body > ul > li.task > .task-body > ul > li.task")).toContainText("孫");
  await editor.getByText("次", { exact: true }).click();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(editor.locator("li.task > .task-body > ul > li.task").filter({ hasText: /^次$/ })).toHaveCount(1);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(editor.locator(":scope > ul > li.task").filter({ hasText: /^次$/ })).toHaveCount(1);
  await page.mouse.click(45, 190);
  await expect(page.locator(".cv-body li.task > .task-body > ul > li.task > .task-body > ul > li.task")).toContainText("孫");
});

test("バックリンクは元ノードの周りに散らし、日本語のタイトルを横書きで出す", async () => {
  await page.evaluate(() => {
    const { vault, canvas } = (window as any).__app;
    const target = vault.create({ type: "text", title: "考えたいこと", group: canvas.group, x: 550, y: 340 });
    const group = vault.create({ type: "group", title: "以前の記録", group: canvas.group, x: 930, y: 540 });
    for (const title of ["会議のまとめ", "関連する企画案", "本を読んだ記録", "あとで見る資料", "作業メモの続き", "はじめのアイデア"]) {
      const node = vault.create({ type: "note", title, group: group.id, x: 0, y: 0 });
      vault.setBody(node.id, `[考えたいこと](${target.id}.md)`);
    }
    canvas.setView({ x: 0, y: 0, z: 1 });
    canvas.renderNow();
  });
  await page.locator(".tbtn.backlinks-btn").click();
  await expect(page.locator(".backlink-source")).toHaveCount(6);
  const boxes = await page.locator(".backlink-source").evaluateAll((cards) => cards.map((card) => {
    const r = card.getBoundingClientRect();
    const title = document.createRange();
    title.selectNodeContents(card.querySelector("strong")!);
    return { x: r.x, y: r.y, w: r.width, h: r.height, titleLines: title.getClientRects().length };
  }));
  const xs = boxes.map(({ x }) => x), ys = boxes.map(({ y }) => y);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(120);
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(75);
  for (const b of boxes) {
    expect(b.w).toBeGreaterThanOrEqual(80);
    expect(b.titleLines).toBe(1);
    expect(b.h).toBeLessThan(70);
  }
  await shot("backlinks-natural-layout");
});

test("整理: 線の長いラベルとノードにそれぞれ余白を確保する", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const create = (title: string, x: number, y: number) =>
      vault.create({ type: "text", title, group: canvas.group, x, y }).id;
    const hub = create("起点", 150, 200);
    const detail = create("重なった詳細", 170, 200);
    const far = create("離れた短い枝", 930, 202);
    const outside = create("範囲外", 370, 160);
    vault.addLink(hub, detail);
    vault.setLinkLabel(hub, detail, "詳しい根拠と結論の関係をここに示す");
    vault.addLink(hub, far);
    canvas.renderNow();
    canvas.setSelection([hub, detail, far]);
    return { hub, detail, far, outside };
  });
  const geometry = () => page.evaluate((ids) => {
    const { canvas } = (window as any).__app;
    return Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, canvas.rectOf(id)]));
  }, ids);
  const before = await geometry();
  await page.getByRole("button", { name: "整理", exact: true }).click();
  const after = await geometry();
  const label = await page.locator(`.elabel[data-from="${ids.hub}"][data-to="${ids.detail}"] .elabel-bg`).boundingBox();
  expect(label).toBeTruthy();
  for (const id of Object.values(ids)) {
    const node = await page.locator(`.node[data-id="${id}"]`).boundingBox();
    expect(node).toBeTruthy();
    expect(node!.x + node!.width <= label!.x || label!.x + label!.width <= node!.x ||
      node!.y + node!.height <= label!.y || label!.y + label!.height <= node!.y).toBe(true);
  }
  expect(Math.hypot(after.far.x - after.hub.x, after.far.y - after.hub.y)).toBeLessThan(400);
  expect(after.outside).toEqual(before.outside);
});
