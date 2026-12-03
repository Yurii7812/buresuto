// 画面の試験(2026-12-03): チェックリストの済んだ物を下へ分ける・バックアップ。vault と設定は一時ディレクトリ
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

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

test.beforeEach(async () => {
  const base = process.env.TMPDIR || tmpdir();
  vault = mkdtempSync(path.join(base, "td-vault-"));
  userData = mkdtempSync(path.join(base, "td-user-"));
  const T = "2026-12-03T00:00:00+09:00";
  writeFileSync(path.join(vault, "root.md"), `---\nid: root\ntitle: ホーム\ntype: group\ncreated: ${T}\nupdated: ${T}\nmembers:\n  - { id: chk0000001, x: 200, y: 150 }\n---\n`);
  writeFileSync(path.join(vault, "chk0000001.md"), `---\nid: chk0000001\ntitle: 買う物\ntype: note\nkind: check\ncreated: ${T}\nupdated: ${T}\n---\n* [ ] 牛乳\n* [ ] パン\n* [ ] 卵\n* [x] 米\n`);
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1" } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
});
test.afterEach(async () => {
  await app.close();
  rmSync(vault, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
});

const body = () => readFileSync(path.join(vault, "chk0000001.md"), "utf8").split("---\n").slice(2).join("---\n");

test("チェックリスト: 済みにした物は下(済んだ物の上)へ、戻した物は上へ。境に線", async () => {
  const cv = page.locator(".node.t-note", { has: page.locator("li.task") });
  await expect(cv.locator("li.task")).toHaveCount(4);
  await cv.locator("li.task", { hasText: "パン" }).locator(".task-box").click();
  await expect(cv.locator("li.task")).toHaveText(["牛乳", "卵", "パン", "米"]);
  await expect(cv.locator("li.task.done")).toHaveText(["パン", "米"]);
  await page.waitForTimeout(700);
  expect(body().replace(/\* /g, "- ")).toBe("- [ ] 牛乳\n- [ ] 卵\n- [x] パン\n- [x] 米\n");
  // 境の線(済んでいない最後の物の次)
  const bt = await cv.locator("li.task.done").first().evaluate((el) => getComputedStyle(el).borderTopStyle);
  expect(bt).toBe("dashed");
  await cv.locator("li.task", { hasText: "米" }).locator(".task-box").click();
  await expect(cv.locator("li.task")).toHaveText(["牛乳", "卵", "米", "パン"]);
});

test("バックアップ: 設定の「今とる」で、保管フォルダの外に写す。変わっていなければ増えない", async () => {
  await page.locator(".tbtn.i-settings").click();
  const row = page.locator(".backup-row");
  await expect(row).toContainText("まだありません");
  await row.locator("button", { hasText: "今とる" }).click();
  await expect(row).toContainText("最後:");
  await expect(row).toContainText("(1 個)");
  const root = path.join(userData, "backup");
  const dirs = readdirSync(root);
  expect(dirs).toHaveLength(1);
  const snaps = readdirSync(path.join(root, dirs[0]));
  expect(snaps).toHaveLength(1);
  expect(existsSync(path.join(root, dirs[0], snaps[0], "chk0000001.md"))).toBe(true);
  await row.locator("button", { hasText: "今とる" }).click();
  await expect(page.locator("#toast")).toContainText("変わっていません");
  await expect(row).toContainText("(1 個)");
});


test("日記: 前の日の「今日、意識したいこと」を、新しい日の日付グループが引き継ぐ(Ctrl+D)。引用と線ごと・元のノードは複製しない(修正21)", async () => {
  await app.close();
  const base = process.env.TMPDIR || tmpdir();
  const T = "2026-12-03T00:00:00+09:00";
  const y = new Date(Date.now() - 2 * 86400000), p2 = (n: number) => String(n).padStart(2, "0");
  const ymd = `${y.getFullYear()}-${p2(y.getMonth() + 1)}-${p2(y.getDate())}`;
  vault = mkdtempSync(path.join(base, "td-vault-"));
  userData = mkdtempSync(path.join(base, "td-user-"));
  writeFileSync(path.join(vault, "root.md"), `---\nid: root\ntitle: ホーム\ntype: group\ncreated: ${T}\nupdated: ${T}\nmembers:\n  - { id: thm0000001, x: 0, y: 0 }\n  - { id: day0000001, x: 300, y: 0 }\n---\n`);
  writeFileSync(path.join(vault, "thm0000001.md"), `---\nid: thm0000001\ntitle: テーマ\ntype: group\ncreated: ${T}\nupdated: ${T}\nmembers:\n  - { id: att0000001, x: 0, y: 0 }\n---\n`);
  writeFileSync(path.join(vault, "att0000001.md"), `---\nid: att0000001\ntitle: 言い切らない\ntype: text\ncreated: ${T}\nupdated: ${T}\n---\n`);
  writeFileSync(path.join(vault, "day0000001.md"), `---\nid: day0000001\ntitle: ${ymd}\ntype: group\ncreated: ${T}\nupdated: ${T}\nmembers:\n  - { id: hed0000001, x: 0, y: 0 }\n  - { id: pra0000001, x: 0, y: 200 }\nrefs:\n  - { id: att0000001, x: 0, y: 90 }\n---\n`);
  writeFileSync(path.join(vault, "hed0000001.md"), `---\nid: hed0000001\ntitle: 今日、意識したいこと\ntype: text\nfill: 4\ncreated: ${T}\nupdated: ${T}\nlinks:\n  - { to: att0000001, kind: line }\n---\n`);
  writeFileSync(path.join(vault, "pra0000001.md"), `---\nid: pra0000001\ntitle: 昨日は少しできた\ntype: text\ncreated: ${T}\nupdated: ${T}\nlinks:\n  - { to: att0000001, kind: line }\n---\n`);
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1" } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
  await page.keyboard.press("Control+d"); // 今日の日記 → 今日の日付グループができる
  await page.waitForTimeout(1500);
  const md = (id: string) => readFileSync(path.join(vault, id + ".md"), "utf8");
  const all = readdirSync(vault).filter((n) => n.endsWith(".md")).map((n) => ({ id: n.slice(0, -3), s: md(n.slice(0, -3)) }));
  const today = new Date(), t2 = `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`;
  const day = all.find((f) => new RegExp(`^title: ${t2}$`, "m").test(f.s) && /type: group/.test(f.s))!;
  expect(day).toBeTruthy();
  expect(day.s).toMatch(/refs:\n\s+- \{ id: att0000001,/);
  const head = all.find((f) => /^title: 今日、意識したいこと$/m.test(f.s) && f.id !== "hed0000001")!;
  expect(head).toBeTruthy();
  expect(day.s).toContain(`id: ${head.id},`);
  expect(head.s).toMatch(/to: att0000001/);
  expect(all.filter((f) => /^title: 言い切らない$/m.test(f.s))).toHaveLength(1); // 元のノードは 1 つのまま
  expect(all.filter((f) => /^title: 昨日は少しできた$/m.test(f.s))).toHaveLength(1); // 記録は引き継がない
  expect(md("day0000001")).toContain("id: hed0000001"); // 昨日は変わらない
});

test("ノードの右クリック「今日、意識したいことに入れる」: 今日の日付グループに引用して見出しから線。もう一度で外れる(修正21)", async () => {
  await page.mouse.click(300, 200);
  await page.keyboard.type("言い切らない");
  await page.keyboard.press("Escape");
  const node = page.locator(".node:not(.editing)", { hasText: "言い切らない" });
  await expect(node).toHaveCount(1);
  await node.click({ button: "right" });
  await page.locator(".ctxmenu .item", { hasText: "今日、意識したいことに入れる" }).click();
  await expect(page.locator("#toast")).toContainText("入れました");
  await page.waitForTimeout(800);
  const all = readdirSync(vault).filter((n) => n.endsWith(".md")).map((n) => readFileSync(path.join(vault, n), "utf8"));
  const p2 = (n: number) => String(n).padStart(2, "0"), d = new Date(), t2 = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const day = all.find((s) => new RegExp(`^title: ${t2}$`, "m").test(s) && /type: group/.test(s))!;
  expect(day).toMatch(/refs:\n\s+- \{ id: /);
  expect(all.some((s) => /^title: 今日、意識したいこと$/m.test(s) && /to: /.test(s))).toBe(true);
  await node.click({ button: "right" });
  await page.locator(".ctxmenu .item", { hasText: "今日、意識したいことから外す" }).click();
  await expect(page.locator("#toast")).toContainText("外しました");
});

test("更新管理との連絡: status.json(pid・版・保管フォルダ・操作の時刻)・更新結果の知らせ(1 回だけ)・SIGTERM できれいに終わる(修正22)", async () => {
  await app.close();
  const base = process.env.TMPDIR || tmpdir();
  vault = mkdtempSync(path.join(base, "td-vault-"));
  userData = mkdtempSync(path.join(base, "td-user-"));
  writeFileSync(path.join(userData, "update-result.json"), JSON.stringify({ at: new Date().toISOString(), kind: "updated", from: "0.3.0", to: "v0.3.1", seen: false }));
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1" } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
  await expect(page.locator("#toast")).toContainText("v0.3.1 に更新しました", { timeout: 10000 });
  await page.waitForTimeout(500);
  expect(JSON.parse(readFileSync(path.join(userData, "update-result.json"), "utf8")).seen).toBe(true); // 1 回だけ
  const st = JSON.parse(readFileSync(path.join(userData, "status.json"), "utf8"));
  expect(st.pid).toBe(app.process().pid);
  expect(st.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(st.vault).toBe(vault);
  const t0 = st.lastActivityAt;
  await page.waitForTimeout(1200);
  await page.mouse.click(300, 300);
  await page.keyboard.type("終わる前に書いた文字");
  await page.keyboard.press("Escape");
  await expect(page.locator(".node:not(.editing)", { hasText: "終わる前に書いた文字" })).toHaveCount(1);
  // 書いてすぐ SIGTERM: 画面に残る変更を書いてから終わる
  const exited = new Promise<void>((ok) => app.process().once("exit", () => ok()));
  process.kill(app.process().pid!, "SIGTERM");
  await Promise.race([exited, new Promise((_, ng) => setTimeout(() => ng(new Error("SIGTERM で終わらない")), 15000))]);
  expect(Object.values(Object.fromEntries(readdirSync(vault).filter((n) => n.endsWith(".md")).map((n) => [n, readFileSync(path.join(vault, n), "utf8")]))).some((s) => s.includes("終わる前に書いた文字"))).toBe(true);
  expect(t0).toBeLessThanOrEqual(Date.now());
});


test("日記の本文リンクは1クリックでボードを開き、アプリのページは移動しない", async () => {
  await app.close();
  writeFileSync(path.join(vault, "root.md"), "---\nid: root\ntitle: ホーム\ntype: group\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\nmembers:\n  - { id: diary00001, x: 0, y: 0 }\n  - { id: board00001, x: 300, y: 0 }\n---\n");
  writeFileSync(path.join(vault, "diary00001.md"), "---\nid: diary00001\ntitle: 日記\ntype: note\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\n---\n[関連する記録](board00001.md)\n");
  writeFileSync(path.join(vault, "board00001.md"), "---\nid: board00001\ntitle: リンク先ボード\ntype: group\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\nmembers:\n  - { id: child00001, x: 0, y: 0 }\n---\n");
  writeFileSync(path.join(vault, "child00001.md"), "---\nid: child00001\ntitle: リンク先の中身\ntype: text\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\n---\n");
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1" } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
  const originalURL = page.url();
  await page.locator(".node.t-note", { hasText: "日記" }).click();
  const link = page.locator(".popup.expanded .ProseMirror a[href='board00001.md']");
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator(".canvas .node", { hasText: "リンク先の中身" })).toBeVisible();
  await expect(page.locator(".popup.expanded")).toHaveCount(0);
  await expect(page.locator(".linkbubble")).toHaveCount(0);
  expect(page.url()).toBe(originalURL);
});


test("チェックリストの表示中のリンクも1クリックでボードに移る", async () => {
  await app.close();
  writeFileSync(path.join(vault, "root.md"), "---\nid: root\ntitle: ホーム\ntype: group\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\nmembers:\n  - { id: chk0000001, x: 200, y: 150 }\n  - { id: board00001, x: 600, y: 150 }\n---\n");
  writeFileSync(path.join(vault, "chk0000001.md"), "---\nid: chk0000001\ntitle: チェック\ntype: note\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\nkind: check\n---\n* [ ] [関連するボード](board00001.md)\n");
  writeFileSync(path.join(vault, "board00001.md"), "---\nid: board00001\ntitle: リンク先ボード\ntype: group\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\nmembers:\n  - { id: child00001, x: 0, y: 0 }\n---\n");
  writeFileSync(path.join(vault, "child00001.md"), "---\nid: child00001\ntitle: チェックから移動した先\ntype: text\ncreated: 2026-12-03T00:00:00+09:00\nupdated: 2026-12-03T00:00:00+09:00\n---\n");
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1" } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
  const url = page.url();
  await page.locator(".cv-body a[href='board00001.md']").click();
  await expect(page.locator(".canvas .node", { hasText: "チェックから移動した先" })).toBeVisible();
  expect(page.url()).toBe(url);
  expect(body()).toContain("[ ]");
});

test("修正23: 長い文は 480px で折り返して左寄せ。短い文は 1 行のまま。グループの右クリックで新しい版", async () => {
  const ids = await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const long = vault.create({ type: "text", title: "長い文。".repeat(60), group: canvas.group, x: 0, y: 400 }).id;
    const short = vault.create({ type: "text", title: "短い", group: canvas.group, x: 0, y: 300 }).id;
    const g = vault.create({ type: "group", title: "案", group: canvas.group, x: 600, y: 300 }).id;
    vault.create({ type: "text", title: "中身", group: g, x: 0, y: 0 });
    canvas.renderNow();
    return { long, short, g };
  });
  const box = (id: string) => page.evaluate((id) => (window as any).__app.canvas.rectOf(id), id);
  const L = await box(ids.long), S = await box(ids.short);
  expect(L.w).toBeLessThanOrEqual(482);
  expect(L.h).toBeGreaterThan(S.h * 3);
  await expect(page.locator(`.node[data-id="${ids.long}"]`)).toHaveClass(/\blong\b/);
  await expect(page.locator(`.node[data-id="${ids.short}"]`)).not.toHaveClass(/\blong\b/);
  await page.locator(`.node[data-id="${ids.g}"]`).click({ button: "right" });
  await page.locator(".ctxmenu").getByText("その他(コピー", { exact: false }).first().hover();
  await page.getByText("新しい版を作る").click();
  const titles = await page.evaluate(() => [...(window as any).__app.vault.nodes.values()].filter((n: any) => n.type === "group").map((n: any) => n.title));
  expect(titles).toEqual(expect.arrayContaining(["案1", "案2"]));
});

test("文字ノードをクリックして編集しても横幅が保たれる", async () => {
  const title = "長い文章でもクリックしたときに一文字ずつ縦に並ばないようにする。".repeat(4);
  const id = await page.evaluate((title) => {
    const { canvas, vault } = (window as any).__app;
    const node = vault.create({ type: "text", title, group: canvas.group, x: 250, y: 340 });
    canvas.setView({ x: 0, y: 0, z: 1 });
    canvas.renderNow();
    return node.id;
  }, title);
  const node = page.locator(`.node[data-id="${id}"]`);
  const display = (await node.boundingBox())!;
  await node.click();
  const draft = page.locator("textarea.draft");
  await expect(draft).toHaveValue(title);
  const editor = (await draft.boundingBox())!;
  expect(editor.width).toBeGreaterThanOrEqual(display.width - 2);
  expect(editor.width).toBeLessThanOrEqual(482);
  expect(editor.height).toBeLessThan(display.height * 1.5);
  const short = "短い日本語の文章";
  await draft.fill(short);
  const compact = (await draft.boundingBox())!;
  expect(compact.width).toBeLessThan(editor.width);
  expect(compact.width).toBeGreaterThanOrEqual(100);
  expect(compact.height).toBeLessThan(45);
  await draft.press("Escape");
  await expect(node).toHaveText(short);
});

test("修正25: タスクの画面。全部のボードのチェックリストを期限で分けて出し、済みにでき、足せる", async () => {
  await page.evaluate(() => {
    const { canvas, vault } = (window as any).__app;
    const g = vault.create({ type: "group", title: "どこかのボード", group: canvas.group, x: 600, y: 600 }).id;
    const n = vault.create({ type: "note", kind: "check", title: "やること", group: g, x: 0, y: 0 }).id;
    vault.setBody(n, "- [ ] 遠いボードの用事 📅2020-01-01\n");
  });
  await page.locator(".tbtn.tasks-btn").click();
  await expect(page.locator(".tasks-modal")).toBeVisible();
  await expect(page.locator(".task-head").first()).toContainText("期限切れ");
  await expect(page.locator(".task-row", { hasText: "遠いボードの用事" })).toHaveCount(1);
  await expect(page.locator(".task-row", { hasText: "牛乳" })).toHaveCount(1); // 最初からある「買う物」のチェックリスト
  await page.locator(".task-new").fill("新しい用事");
  await page.locator(".task-new").press("Enter");
  await expect(page.locator(".task-row", { hasText: "新しい用事" })).toHaveCount(1);
  await page.locator(".task-row", { hasText: "遠いボードの用事" }).locator("input[type=checkbox]").check();
  await expect(page.locator(".task-row.done", { hasText: "遠いボードの用事" })).toHaveCount(1);
  // 名前を押すとそのボードへ
  await page.locator(".task-row", { hasText: "新しい用事" }).locator(".task-text").click();
  await expect(page.locator(".tasks-modal")).toHaveCount(0);
});
