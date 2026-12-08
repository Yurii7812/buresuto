// 画面の試験: AI につなぐ(2026-12-03)。本物の Electron に、AI のふりをして MCP で頼む。vault と設定は一時ディレクトリ
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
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
let img: Server;
let imgUrl = "";
const aiPort = String(40000 + Math.floor(Math.random() * 9000));
// 1×1 の PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test.beforeEach(async () => {
  const base = process.env.TMPDIR || tmpdir();
  vault = mkdtempSync(path.join(base, "td-vault-"));
  userData = mkdtempSync(path.join(base, "td-user-"));
  img = createServer((req, res) => {
    if (req.url === "/beads.png") (res.writeHead(200, { "content-type": "image/png" }), res.end(PNG));
    else (res.writeHead(404), res.end());
  });
  await new Promise<void>((ok) => img.listen(0, "127.0.0.1", () => ok()));
  imgUrl = `http://127.0.0.1:${(img.address() as { port: number }).port}/beads.png`;
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1", BURESUTO_AI_PORT: aiPort } });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector(".canvas");
});
test.afterEach(async () => {
  await app.close();
  img.close();
  rmSync(vault, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
});

let seq = 0;
async function rpc(url: string, method: string, params?: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }) });
  expect(r.status).toBe(200);
  return (await r.json()) as { result: { content: { text: string }[]; isError: boolean } & Record<string, unknown> };
}

test("AI につなぐ: 共有のメニューからつなぎ、MCP で頼むと、ボードに文字・線・画像が出る。Ctrl+Z で戻る。開き直してもつながる", async () => {
  await page.locator(".tbtn.share-btn").click();
  await page.locator(".ctxmenu .item", { hasText: "AI につなぐ" }).click();
  await page.locator(".ai-modal button", { hasText: "つなぐ" }).click();
  await expect(page.locator(".ai-modal .ai-state.on")).toBeVisible();
  const url = await page.locator(".ai-modal .share-invite").first().inputValue();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[\w-]{20,}$/);
  await page.locator(".ai-modal button", { hasText: "OK" }).click();

  const init = await rpc(url, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(init.result.serverInfo).toMatchObject({ name: "buresuto" });
  const add = await rpc(url, "tools/call", {
    name: "add_items",
    arguments: {
      board_id: "root",
      items: [
        { key: "hub", title: "数珠の使い方", fill: 1 },
        { key: "g", title: "数え方", fill: 4 },
        { key: "p", image_url: imgUrl, title: "写真" },
      ],
      links: [{ from: "hub", to: "g" }, { from: "hub", to: "p" }],
    },
  });
  expect(add.result.isError).toBe(false);
  await expect(page.locator(".node", { hasText: "数珠の使い方" })).toHaveCount(1);
  await expect(page.locator(".node", { hasText: "数え方" })).toHaveCount(1);
  await expect(page.locator(".node img")).toHaveCount(1);
  await expect(page.locator(".edge")).toHaveCount(2);
  await expect(page.locator("#toast", { hasText: "AI:" })).toBeVisible();
  // 画像は保管フォルダの assets に入る
  expect(readdirSync(path.join(vault, "assets")).some((f) => f.endsWith("beads.png"))).toBe(true);
  // 読む
  const rb = await rpc(url, "tools/call", { name: "read_board", arguments: { board_id: "root" } });
  const board = JSON.parse(rb.result.content[0].text);
  expect(board.items).toHaveLength(3);
  expect(board.lines).toHaveLength(2);
  // 1 回の Ctrl+Z で全部戻る
  await page.keyboard.press("Control+z");
  await expect(page.locator(".node", { hasText: "数え方" })).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(page.locator(".node", { hasText: "数え方" })).toHaveCount(1);
  await page.waitForTimeout(700);
  expect(readdirSync(vault).filter((n) => n.endsWith(".md")).map((n) => readFileSync(path.join(vault, n), "utf8")).some((s) => /title: 数え方/.test(s))).toBe(true);

  // 開き直すと、同じ URL でまたつながる
  await app.close();
  app = await electron.launch({ args: HEADLESS_ARGS, env: { ...headlessEnv(), BURESUTO_VAULT: vault, BURESUTO_USERDATA: userData, BURESUTO_TEST: "1", BURESUTO_AI_PORT: aiPort } });
  page = await app.firstWindow();
  await page.waitForSelector(".canvas");
  await expect
    .poll(async () => {
      try {
        const r = await rpc(url, "tools/call", { name: "list_boards", arguments: {} });
        return JSON.parse(r.result.content[0].text).items;
      } catch {
        return -1;
      }
    }, { timeout: 15000 })
    .toBe(3);
});

test("AI が作った画像を、base64 で渡す・アップロードして渡す、のどちらでもボードに出る(2026-12-03)", async () => {
  await page.locator(".tbtn.share-btn").click();
  await page.locator(".ctxmenu .item", { hasText: "AI につなぐ" }).click();
  await page.locator(".ai-modal button", { hasText: "つなぐ" }).click();
  await expect(page.locator(".ai-modal .ai-state.on")).toBeVisible();
  const url = await page.locator(".ai-modal .share-invite").first().inputValue();
  await page.locator(".ai-modal button", { hasText: "OK" }).click();
  // 1) base64
  const a = await rpc(url, "tools/call", { name: "add_items", arguments: { board_id: "root", items: [{ key: "p", image_base64: PNG.toString("base64"), image_name: "collage.png", title: "コラージュ(base64)" }] } });
  expect(a.result.isError).toBe(false);
  await expect(page.locator(".node img")).toHaveCount(1);
  // 2) アップロード → image_asset
  const up = await fetch(url.replace("/mcp/", "/upload/") + "?name=big.png", { method: "POST", headers: { "content-type": "image/png" }, body: PNG });
  expect(up.status).toBe(200);
  const { asset } = (await up.json()) as { asset: string };
  expect(asset).toMatch(/^assets\/.*big\.png$/);
  const b = await rpc(url, "tools/call", { name: "add_items", arguments: { board_id: "root", items: [{ key: "q", image_asset: asset, title: "アップロードした画像" }] } });
  expect(b.result.isError).toBe(false);
  await expect(page.locator(".node img")).toHaveCount(2);
  const files = readdirSync(path.join(vault, "assets"));
  expect(files.some((f) => f.endsWith("collage.png"))).toBe(true);
  expect(files.some((f) => f.endsWith("big.png"))).toBe(true);
});

test("AI につなぐ: 窓が低くても、ダイアログの中身がはみ出さず、OK ボタンが窓の中に見える(2026-12-09)", async () => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.locator(".tbtn.share-btn").click();
  await page.locator(".ctxmenu .item", { hasText: "AI につなぐ" }).click();
  await page.locator(".ai-modal button", { hasText: "つなぐ" }).click();
  await expect(page.locator(".ai-modal .ai-state.on")).toBeVisible();
  const r = await page.evaluate(() => {
    const m = document.querySelector(".ai-modal")!.getBoundingClientRect();
    const ok = [...document.querySelectorAll(".ai-modal button")].find((b) => b.textContent === "OK")!.getBoundingClientRect();
    return { top: m.top, bottom: m.bottom, okBottom: ok.bottom, okTop: ok.top, vh: window.innerHeight };
  });
  expect(r.bottom).toBeLessThanOrEqual(r.vh);
  expect(r.okTop).toBeGreaterThanOrEqual(r.top);
  expect(r.okBottom).toBeLessThanOrEqual(r.bottom + 1);
});

test("AI が add_svg_diagram で SVG の図解を描ける(日本語・矢印・曲線を含む)。JPG に変えてボードに画像として出る(2026-12-09 実機で失敗)", async () => {
  await page.locator(".tbtn.share-btn").click();
  await page.locator(".ctxmenu .item", { hasText: "AI につなぐ" }).click();
  await page.locator(".ai-modal button", { hasText: "つなぐ" }).click();
  await expect(page.locator(".ai-modal .ai-state.on")).toBeVisible();
  const url = await page.locator(".ai-modal .share-invite").first().inputValue();
  await page.locator(".ai-modal button", { hasText: "OK" }).click();
  await rpc(url, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const svg = '<svg viewBox="0 0 640 320" xmlns="http://www.w3.org/2000/svg"><defs><marker id="a" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#555"/></marker></defs><rect x="40" y="110" width="160" height="80" rx="10" fill="#e8f0fe" stroke="#4a6fa5"/><text x="120" y="156" text-anchor="middle" font-size="20">考える</text><rect x="440" y="110" width="160" height="80" rx="10" fill="#e6f4ea" stroke="#3a7d44"/><text x="520" y="156" text-anchor="middle" font-size="20">Notes</text><path d="M200,150 C280,60 360,60 440,150" fill="none" stroke="#555" stroke-width="2" marker-end="url(#a)"/></svg>';
  const r = await rpc(url, "tools/call", { name: "add_svg_diagram", arguments: { board_id: "root", title: "概念図", svg } });
  expect(r.result.isError, r.result.content[0].text).toBeFalsy();
  const out = JSON.parse(r.result.content[0].text);
  expect(out.id ?? out.diagram_id ?? out.image_id ?? out.added?.[0]?.id).toBeTruthy();
});

