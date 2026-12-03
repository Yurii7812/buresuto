// 画面の試験: 本物の Electron を起動する。vault と設定は一時ディレクトリ(利用者のフォルダには触らない)
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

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


// ---------- スマホ用アプリの画面(2026-11-28)。ブラウザでも動く形(保存先は localStorage)で、タスクを試す ----------
test("スマホの画面: 最初はチャット(未送信の印)。前の記録のタスクも開いて書ける", async () => {
  const url = "file://" + path.resolve("android/app/src/main/assets/phone/index.html");
  const [ph] = await Promise.all([
    app.waitForEvent("window"),
    app.evaluate(({ BrowserWindow }, u) => {
      const w = new BrowserWindow({ width: 400, height: 800, show: false, webPreferences: { contextIsolation: true, sandbox: true } });
      void w.loadURL(u);
    }, url),
  ]);
  await ph.waitForSelector(".tabs");
  // 修正25: 最初はチャット。書いた物は受信箱(chat-*.json)に置き、受け口が無いうちは「未送信」
  await expect(ph.locator("#ttl")).toHaveText("チャット");
  await ph.locator("#chat-in").fill("牛乳を買う");
  await ph.locator("#chat-send").click();
  await expect(ph.locator("#chat-list .entry")).toHaveCount(1);
  await expect(ph.locator("#chat-list .st")).toHaveText("未送信");
  // 前の記録(タスクなど)はチャットの上から開ける
  await ph.locator('#chat-old [data-old="task"]').click();
  await expect(ph.locator("#ttl")).toHaveText("タスク");
  // 期限なし
  await ph.locator("#task-in").fill("牛乳を買う");
  await ph.locator("#task-send").click();
  await expect(ph.locator(".task")).toHaveCount(1);
  // 期限・繰り返しのタスクは修正25 の 3 段目(タスク)で作り直す
  // 受信箱に書いたもの(PC が取り込む形)
  const files = await ph.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("yn:files") || "{}")));
  expect(files.filter((n: string) => n.startsWith("task-")).length).toBe(1);
  expect(files.filter((n: string) => n.startsWith("chat-")).length).toBe(1);
  await ph.screenshot({ path: path.join(shots || process.env.TMPDIR || tmpdir(), "60-phone-task.png") });
  // タブは チャット・紙 だけ(修正25)
  await expect(ph.locator(".tabs button")).toHaveText([/チャット/, /紙/]);
});
