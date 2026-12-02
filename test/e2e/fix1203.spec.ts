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
