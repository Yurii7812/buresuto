// 画面の試験(2026-12-09): ノートの中の URL を押すと開く。vault と設定は一時ディレクトリ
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
  writeFileSync(path.join(vault, "chk0000001.md"), `---\nid: chk0000001\ntitle: リンク集\ntype: note\ncreated: ${T}\nupdated: ${T}\n---\n参考: https://example.com/page?a=1. 以上。\n\n[書いたリンク](https://example.org/x)\n\n\`https://example.net/code\`\n`);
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


test("ノートの中の URL: 書いただけの URL も、リンクの URL も、押すとすぐ開く。コードの中は開かない。末尾の . は含めない", async () => {
  await page.locator(".node.t-note").click();
  const cv = page.locator(".ProseMirror");
  await expect(cv).toBeVisible();
  const auto = cv.locator("a.autourl");
  await expect(auto).toHaveCount(1);
  await expect(auto).toHaveText("https://example.com/page?a=1");
  await auto.click();
  await cv.locator("a", { hasText: "書いたリンク" }).click();
  await expect(cv.locator("code")).toHaveText("https://example.net/code");
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __buresutoOpened?: string[] }).__buresutoOpened ?? [])).toEqual(["https://example.com/page?a=1", "https://example.org/x"]);
});
