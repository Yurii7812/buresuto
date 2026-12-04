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
test("スマホの画面: 入力はチャットにまとめ、PC のタスクをタブで表示する", async () => {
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
  await ph.getByRole("button", { name: "この文章をピン留め" }).click();
  await expect(ph.locator("#pinned-text")).toHaveText("牛乳を買う");
  await ph.reload();
  await expect(ph.locator("#pinned-text")).toHaveText("牛乳を買う");

  await expect(ph.locator(".tabs button")).toHaveText([/チャット/, /タスク/, /予定/, /カレンダー/]);
  await ph.evaluate(() => {
    const due = new Date().toLocaleDateString("sv-SE");
    localStorage.setItem("pref:pcTasks", JSON.stringify([
      { id: "a", text: "PC から届いたタスク", due, time: "10:00" },
      { id: "b", text: "今日のチェックリスト", days: [due] },
      { id: "c", text: "古いタスク", due: "2000-01-01" },
      { id: "d", text: "日付のないタスク" },
    ]));
    localStorage.setItem("pref:pcSchedule", JSON.stringify({ [due]: [{ id: "schedule", title: "今日の予定表", body: "11:00 予定表の時間" }] }));
  });
  await ph.locator('[data-t="pc-tasks"]').click();
  await expect(ph.locator("#pc-tasks-list")).toContainText("PC から届いたタスク");
  await expect(ph.locator("#pc-tasks-list")).toContainText("今日のチェックリスト");
  await expect(ph.locator("#pc-tasks-list")).not.toContainText(/古いタスク|日付のないタスク/);
  await ph.locator('[data-t="plan"]').click();
  await expect(ph.locator("#plan-list")).toContainText("11:00 予定表の時間");
  await ph.locator('[data-t="calendar"]').click();
  await expect(ph.locator("#cal-days .on")).toHaveCount(1);
  await expect(ph.locator("#cal-list")).toContainText("PC から届いたタスク");
  await expect(ph.locator("#cal-list")).toContainText("今日の予定表");

  await ph.getByRole("button", { name: "設定と過去の記録" }).click();
  await ph.getByRole("button", { name: "過去のタスク", exact: true }).click();
  await expect(ph.locator("#ttl")).toHaveText("過去のタスク");
  await expect(ph.locator("#task-in")).toBeHidden();
  const files = await ph.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("yn:files") || "{}")));
  expect(files.filter((n: string) => n.startsWith("task-"))).toHaveLength(0);
  expect(files.filter((n: string) => n.startsWith("chat-"))).toHaveLength(1);
});
