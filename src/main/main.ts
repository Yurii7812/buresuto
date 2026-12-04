// Electron の main プロセス: 窓・フォルダの読み書き・ファイル監視・URL の題の取得
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from "electron";
import { cpSync, existsSync, watch, type FSWatcher, promises as fs } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { atomicWrite, FsVaultIO } from "./fsio";
import { saveOriginalImage } from "./original-image";
import type { OriginalImageInput } from "../core/aitools";
import { DEFAULT_OCR, makeEngines, type OcrSettings } from "./ocr";
import { DEFAULT_CROP, PaperStore, type CropSettings } from "./paperio";
import { ShareServer } from "./share";
import { AiConnect, imageExt, normalizeDomain, type AiInfo, type NgrokSettings } from "./aiconnect";
import { backupInfo, backupNow } from "./backup";
import { randomBytes } from "node:crypto";
import * as Phone from "./phone";
import { updateStatus } from "./update-status";
import type { BoardState } from "../core/session";

// 試験のときは、利用者の設定・フォルダに触らないよう、環境変数で場所を差し替える
for (const name of ["USERDATA", "VAULT", "TEST", "EXPORT_DIR", "PICK_FILES", "DEVTOOLS"]) {
  const legacy = process.env[`BRESUTO_${name}`];
  if (legacy !== undefined) process.env[`BURESUTO_${name}`] ??= legacy;
}
// 初回の起動時に、以前の名前で保存した設定を読み継ぐ。
if (process.env.BURESUTO_USERDATA) app.setPath("userData", process.env.BURESUTO_USERDATA);
else {
  const dir = path.join(app.getPath("appData"), "buresuto");
  const old = ["bresuto", "thinkdraw"].map((name) => path.join(app.getPath("appData"), name)).find(existsSync);
  if (!existsSync(dir) && old) {
    try {
      cpSync(old, dir, { recursive: true, filter: (src) => !/[\\/](Singleton\w*|lockfile)$/.test(src) });
    } catch {
      /* 写せなければ新しく始める(前のフォルダはそのまま残る) */
    }
  }
  app.setPath("userData", dir);
}
// 画面の試験(xvfb)では、窓が隠れていると見なされて描画が止まることがあるので、止めないようにする
if (process.env.BURESUTO_TEST) {
  app.commandLine.appendSwitch("ozone-platform", "x11"); // 試験の窓は xvfb の中だけに出す
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-background-timer-throttling");
}

/** 画面の試験では、ブラウザ・ほかのアプリを本当に開かず、開こうとした物を覚えるだけ(利用者の画面に出さない) */
function testOpened(what: string): boolean {
  if (!process.env.BURESUTO_TEST) return false;
  const g = globalThis as { __buresutoOpened?: string[] };
  (g.__buresutoOpened ??= []).push(what);
  return true;
}

protocol.registerSchemesAsPrivileged([{ scheme: "vault", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

interface Config {
  lastFolder?: string;
  theme?: "system" | "light" | "dark";
  reversed?: boolean;
  /** AI につなぐ(2026-12-03)。鍵は 1 度作ったら変えない(このPCの中の URL が変わらないように) */
  aiToken?: string;
  aiConnect?: { on: boolean; outside: boolean };
  /** URL を変わらないようにする ngrok の鍵とドメイン(2026-12-03) */
  aiNgrok?: NgrokSettings | null;
  /** スマホの入口の鍵(2026-12-04 修正25。AI の鍵とは別) */
  phoneToken?: string;
  /** バックアップを置く所(2026-12-03。無ければ ~/BURESUTO-backup) */
  backupRoot?: string;
  /** 紙PKM の OCR(詳細設定) */
  ocr?: Partial<OcrSettings>;
  paperCrop?: Partial<CropSettings>;
}
const configFile = () => path.join(app.getPath("userData"), "config.json");
async function readConfig(): Promise<Config> {
  try {
    return JSON.parse(await fs.readFile(configFile(), "utf8"));
  } catch {
    return {};
  }
}
async function writeConfig(c: Config): Promise<void> {
  await atomicWrite(configFile(), JSON.stringify(c, null, 2));
}

let win: BrowserWindow | null = null;
let io: FsVaultIO | null = null;
let paper: PaperStore | null = null;
function needPaper(): PaperStore {
  if (!io) throw new Error("フォルダが開かれていません");
  if (!paper || paper.vault !== io.dir) paper = new PaperStore(io.dir);
  return paper;
}
let watcher: FSWatcher | null = null;
const watchTimers = new Map<string, NodeJS.Timeout>();

function needIO(): FsVaultIO {
  if (!io) throw new Error("フォルダが開かれていません");
  return io;
}

async function openVault(dir: string): Promise<string> {
  watcher?.close();
  watcher = null;
  io = new FsVaultIO(dir);
  await fs.mkdir(dir, { recursive: true });
  const c = await readConfig();
  if (!process.env.BURESUTO_VAULT) await writeConfig({ ...c, lastFolder: dir });
  scheduleBackup();
  statusBeat?.();
  return dir;
}

// ---------- バックアップ(2026-12-03 利用者「定期的に」「影響を受けない場所に」): 開いて 1 分後と、そのあと 2 時間ごと ----------
let backupTimer: NodeJS.Timeout | null = null;
let backupRunning: Promise<unknown> | null = null;
async function backupRoot(): Promise<string> {
  const c = await readConfig();
  // 試験では利用者のホームに作らない
  return c.backupRoot || (process.env.BURESUTO_TEST ? path.join(app.getPath("userData"), "backup") : path.join(app.getPath("home"), "BURESUTO-backup"));
}
async function runBackup() {
  if (!io) throw new Error("フォルダが開かれていません");
  if (backupRunning) await backupRunning.catch(() => {});
  const dir = io.dir;
  const p = (async () => backupNow(dir, await backupRoot()))();
  backupRunning = p;
  try {
    return await p;
  } finally {
    if (backupRunning === p) backupRunning = null;
  }
}
function scheduleBackup(): void {
  if (backupTimer) clearInterval(backupTimer);
  const go = () => void runBackup().catch((e) => console.error("backup:", e));
  setTimeout(go, process.env.BURESUTO_TEST ? 3600000 : 60000).unref?.();
  backupTimer = setInterval(go, 2 * 3600000);
  backupTimer.unref?.();
}

function startWatch(): void {
  if (!io || watcher) return;
  const dir = io.dir;
  watcher = watch(dir, (_ev, filename) => {
    if (!filename || !filename.endsWith(".md") || filename.startsWith(".")) return;
    clearTimeout(watchTimers.get(filename));
    watchTimers.set(
      filename,
      setTimeout(async () => {
        watchTimers.delete(filename);
        const content = existsSync(path.join(dir, filename)) ? await io!.readOne(filename) : null;
        win?.webContents.send("vault:changed", { name: filename, content });
      }, 150),
    );
  });
}

// ---------- URL の題(通信が必要。結果は .buresuto/ にキャッシュ) ----------
const URL_CACHE = "url-cache.json";
let urlCache: Record<string, { title: string; at: string }> | null = null;
async function urlTitle(url: string): Promise<string | null> {
  if (!/^https?:\/\//.test(url) || !io) return null;
  if (!urlCache) {
    try {
      urlCache = JSON.parse((await io.readAppFile(URL_CACHE)) ?? "{}");
    } catch {
      urlCache = {};
    }
  }
  const hit = urlCache![url];
  if (hit) return hit.title;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const res = await net.fetch(url, { signal: ctl.signal, headers: { "User-Agent": "Mozilla/5.0 buresuto" } });
    clearTimeout(t);
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
    const html = (await res.text()).slice(0, 300_000);
    const m =
      html.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i) ??
      html.match(/<title[^>]*>([^<]*)<\/title>/i);
    if (!m) return null;
    const title = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    if (!title) return null;
    urlCache![url] = { title, at: new Date().toISOString() };
    await io.writeAppFile(URL_CACHE, JSON.stringify(urlCache, null, 1));
    return title;
  } catch {
    return null;
  }
}
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// ---------- IPC ----------
function registerIpc(): void {
  ipcMain.handle("config:get", () => readConfig());
  ipcMain.handle("config:set", async (_e, patch: Config) => writeConfig({ ...(await readConfig()), ...patch }));

  ipcMain.handle("vault:initial", async () => {
    const forced = process.env.BURESUTO_VAULT;
    if (forced) return openVault(forced);
    const c = await readConfig();
    if (c.lastFolder && existsSync(c.lastFolder)) return openVault(c.lastFolder);
    return null;
  });
  ipcMain.handle("vault:choose", async () => {
    const r = await dialog.showOpenDialog(win!, { title: "フォルダを開く", properties: ["openDirectory", "createDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    return openVault(r.filePaths[0]);
  });
  ipcMain.handle("vault:readAll", () => needIO().readAll());
  ipcMain.handle("vault:watch", () => startWatch());
  ipcMain.handle("vault:write", (_e, name: string, content: string) => needIO().write(name, content));
  ipcMain.handle("vault:trash", (_e, name: string, content: string) => needIO().trash(name, content));
  ipcMain.handle("vault:readApp", (_e, name: string) => needIO().readAppFile(name));
  ipcMain.handle("vault:writeApp", (_e, name: string, content: string) => needIO().writeAppFile(name, content));
  ipcMain.handle("vault:saveAsset", (_e, ext: string, data: Uint8Array) => needIO().saveAsset(ext, data));
  ipcMain.handle("export:save", async (_e, name: string, label: string, exts: string[], data: string | Uint8Array) => {
    const forced = process.env.BURESUTO_EXPORT_DIR; // 試験: 窓を出さず、この場所へ書く
    let file: string;
    if (forced) file = path.join(forced, path.basename(name));
    else {
      // 最後に書き出した場所を覚えておき、次もそこから(2026-11-24 利用者)
      const memo = path.join(app.getPath("userData"), "last-export-dir.txt");
      const last = await fs.readFile(memo, "utf8").then((t) => t.trim()).catch(() => "");
      const dir = last && existsSync(last) ? last : app.getPath("documents");
      const r = await dialog.showSaveDialog(win!, { title: "書き出す", defaultPath: path.join(dir, name), filters: [{ name: label, extensions: exts }] });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
      await fs.writeFile(memo, path.dirname(file)).catch(() => {});
    }
    await fs.writeFile(file, typeof data === "string" ? data : Buffer.from(data));
    return file;
  });
  // 同梱のタロット解説書(PDF)を読む(保存の窓は export:save を使う)。kind = "<版>-A6" か "<版>-print-N"(版 = full | upright)
  ipcMain.handle("booklet:read", async (_e, kind: string) => {
    if (!/^(full|upright)-(A6|print-\d{1,2})$/.test(kind)) throw new Error("bad booklet kind");
    return new Uint8Array(await fs.readFile(path.join(__dirname, "../../assets/booklet", `tarot-${kind}.pdf`)));
  });
  // 書き出しに埋め込むために、デッキのカードの絵を読む(アプリに同梱の assets/decks の中だけ)
  ipcMain.handle("deck:image", async (_e, deck: string, file: string) => {
    if (!/^[a-z]+$/.test(deck) || !/^[\w.-]+$/.test(file)) return null;
    const f = path.join(__dirname, "../../assets/decks", deck, file);
    return existsSync(f) ? new Uint8Array(await fs.readFile(f)) : null;
  });
  ipcMain.handle("booklet:volumes", async () => JSON.parse(await fs.readFile(path.join(__dirname, "../../assets/booklet/volumes.json"), "utf8")));
  ipcMain.handle("vault:saveAttachment", (_e, name: string, data: Uint8Array) => needIO().saveAttachment(name, data));
  // 書き出しに埋め込むために、添付の中身を読む(vault の assets の中だけ)
  ipcMain.handle("asset:read", async (_e, rel: string) => {
    const file = needIO().assetPath(rel);
    if (!file || !existsSync(file)) return null;
    return new Uint8Array(await fs.readFile(file));
  });
  ipcMain.handle("asset:open", async (_e, rel: string) => {
    const file = needIO().assetPath(rel);
    if (file && existsSync(file) && testOpened(rel)) return "";
    if (file && existsSync(file)) return shell.openPath(file);
    return "見つかりません";
  });
  // ---------- 紙PKM ----------
  ipcMain.handle("paper:index", () => needPaper().readIndex());
  ipcMain.handle("paper:stage", async (_e, files: string[]) => {
    const c = await readConfig();
    const ocr = { ...DEFAULT_OCR, ...(c.ocr ?? {}) };
    const crop = { ...DEFAULT_CROP, ...(c.paperCrop ?? {}) };
    return needPaper().stage(files, makeEngines(ocr), crop, (p) => win?.webContents.send("paper:progress", p));
  });
  ipcMain.handle("paper:commit", (_e, batch: string, decisions: { key: string; fz: string | null; include: boolean }[]) => needPaper().commit(batch, decisions));
  ipcMain.handle("paper:discard", (_e, batch: string) => needPaper().discard(batch));
  ipcMain.handle("paper:setFz", (_e, pid: string, fz: string | null) => needPaper().setFz(pid, fz));
  ipcMain.handle("paper:remove", (_e, pid: string) => needPaper().remove(pid));
  ipcMain.handle("paper:ocrSettings", async () => {
    const c = await readConfig();
    const ocr = { ...DEFAULT_OCR, ...(c.ocr ?? {}) };
    const engs = makeEngines(ocr);
    const why = (await Promise.all(engs.map((e) => e.check()))).filter(Boolean);
    return { ...ocr, crop: { ...DEFAULT_CROP, ...(c.paperCrop ?? {}) }, status: !engs.length ? "OCR を使わない設定です" : why.length ? why.join(" / ") : null };
  });
  ipcMain.handle("paper:setOcrSettings", async (_e, s: Partial<OcrSettings> & { crop?: Partial<CropSettings> }) => {
    const c = await readConfig();
    const { crop, ...ocr } = s;
    await writeConfig({ ...c, ocr: { ...(c.ocr ?? {}), ...ocr }, paperCrop: { ...(c.paperCrop ?? {}), ...(crop ?? {}) } });
  });
  ipcMain.handle("paper:pickFiles", async () => {
    // 試験では選ぶ窓を出さず、決めたファイルを使う
    if (process.env.BURESUTO_PICK_FILES) return JSON.parse(process.env.BURESUTO_PICK_FILES) as string[];
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile", "multiSelections"], filters: [{ name: "PDF・画像", extensions: ["pdf", "jpg", "jpeg", "png", "tif", "tiff", "webp"] }] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle("paper:export", async () => {
    if (process.env.BURESUTO_EXPORT_DIR) return { dir: process.env.BURESUTO_EXPORT_DIR, n: await needPaper().exportTo(path.join(process.env.BURESUTO_EXPORT_DIR, "紙PKM")) };
    const memo = path.join(app.getPath("userData"), "last-export-dir.txt");
    const last = await fs.readFile(memo, "utf8").then((t) => t.trim()).catch(() => "");
    const r = await dialog.showOpenDialog(win!, { title: "紙PKM の書き出し先", properties: ["openDirectory", "createDirectory"], ...(last && existsSync(last) ? { defaultPath: last } : {}) });
    if (r.canceled || !r.filePaths[0]) return null;
    await fs.writeFile(memo, r.filePaths[0]).catch(() => {});
    const dir = path.join(r.filePaths[0], "紙PKM-" + new Date().toISOString().slice(0, 10));
    return { dir, n: await needPaper().exportTo(dir) };
  });
  ipcMain.handle("url:title", (_e, url: string) => urlTitle(url));
  // 共有ボード(2026-11-28): このPCで中継を始める・終える
  // スマホ(BURESUTO のスマホ用アプリ。USB)。2026-11-28
  ipcMain.handle("phone:devices", () => (process.env.BURESUTO_TEST ? [] : Phone.listDevices())); // 試験では、本物のスマホに触らない
  ipcMain.handle("phone:install", () => Phone.install(Phone.apkPath(path.join(__dirname, "../.."))));
  ipcMain.handle("phone:pull", () => Phone.pullInbox());
  ipcMain.handle("phone:mark", (_e, names: string[]) => Phone.markInbox(names));
  ipcMain.handle("phone:kinds", (_e, kinds: string[]) => Phone.sendKinds(kinds));
  ipcMain.handle("phone:tasksDone", (_e, ids: string[]) => Phone.sendTasksDone(ids));
  /** 紙のカードの写真を、紙PKM の取り込みに渡すため、一時の置き場に書く */
  ipcMain.handle("phone:savePapers", async (_e, list: { name: string; data: Uint8Array }[]) => {
    const dir = path.join(app.getPath("userData"), "phone-papers", new Date().toISOString().replace(/\D/g, "").slice(0, 14));
    await fs.mkdir(dir, { recursive: true });
    const out: string[] = [];
    for (const f of list) {
      if (!/^[A-Za-z0-9][\w.-]*$/.test(f.name)) continue;
      const p = path.join(dir, f.name);
      await fs.writeFile(p, Buffer.from(f.data));
      out.push(p);
    }
    return out;
  });
  // AI につなぐ(2026-12-03): MCP の入口。道具は画面の側で動かす(ai:call → ai:result)
  ipcMain.handle("ai:start", async (_e, outside: boolean) => {
    const c = await readConfig();
    const token = c.aiToken ?? randomBytes(18).toString("base64url");
    const phoneToken = c.phoneToken ?? randomBytes(18).toString("base64url");
    await writeConfig({ ...c, aiToken: token, phoneToken, aiConnect: { on: true, outside } });
    ai().phoneToken = phoneToken;
    return startAi(token, outside, c.aiNgrok);
  });
  /** ngrok の鍵とドメインを覚える(null で消す)。つないでいれば、つなぎ直す */
  ipcMain.handle("ai:setNgrok", async (_e, ng: NgrokSettings | null) => {
    const c = await readConfig();
    const v = ng && ng.authtoken.trim() && normalizeDomain(ng.domain) ? { authtoken: ng.authtoken.trim(), domain: normalizeDomain(ng.domain) } : null;
    await writeConfig({ ...c, aiNgrok: v });
    if (ai().info.on && c.aiToken) return (ai().phoneToken = c.phoneToken ?? null), startAi(c.aiToken, c.aiConnect?.outside ?? true, v);
    return ai().info;
  });
  /** スマホのアプリに入れる受け口の URL(外の URL があればそれ。2026-12-04 修正25) */
  ipcMain.handle("phone:link", async () => {
    const i = ai().info, pt = ai().phoneToken;
    if (!i.on || !pt) return null;
    const base = (i.public ?? i.local ?? "").replace(/\/mcp\/[^/]+$/, "");
    return base ? `${base}/phone/${pt}` : null;
  });
  ipcMain.handle("ai:ngrok", async () => {
    const n = (await readConfig()).aiNgrok;
    return n ? { domain: n.domain } : null; // 鍵は画面に戻さない
  });
  ipcMain.handle("ai:stop", async () => {
    const c = await readConfig();
    await writeConfig({ ...c, aiConnect: { on: false, outside: c.aiConnect?.outside ?? true } });
    await ai().stop();
    return ai().info;
  });
  ipcMain.handle("ai:info", () => ai().info);
  ipcMain.on("ai:result", (_e, r: { id: number; text: string; isError?: boolean }) => {
    const w = aiWaiting.get(r.id);
    if (w) (aiWaiting.delete(r.id), w({ text: r.text, isError: r.isError }));
  });
  ipcMain.handle("ai:fetchOriginalImage", (_e, file: OriginalImageInput) => saveOriginalImage(needIO(), file, net.fetch));
  /** AI が渡した URL の画像を取ってきて添付にする */
  ipcMain.handle("ai:fetchImage", async (_e, url: string) => {
    // data: URL(AI が画像をそのまま渡した。data:image/png;base64,… の後ろに #name=名前)
    const dm = /^data:([^;,]*)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s_-]+)(?:#name=(.*))?$/.exec(url);
    if (dm) {
      const data = new Uint8Array(Buffer.from(dm[2].replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/"), "base64"));
      if (data.length > 15 * 1024 * 1024) throw new Error("image is too large (max 15MB)");
      const ext = imageExt(data);
      if (!ext) throw new Error("not an image (png/jpeg/gif/webp/svg/avif only)");
      let name = decodeURIComponent(dm[3] ?? "").replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-80) || "image";
      if (!/\.(jpe?g|png|gif|webp|svg|avif)$/i.test(name)) name += ext;
      return { rel: await needIO().saveAttachment(name, data), name };
    }
    if (!/^https?:\/\//.test(url)) throw new Error("http(s) の URL か data: URL だけ");
    const res = await net.fetch(url, { headers: { "user-agent": "BURESUTO (note app; image for the user's board)" }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    if (!/^image\//.test(type)) throw new Error(`not an image (${type || "unknown type"})`);
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length > 15 * 1024 * 1024) throw new Error("image is too large (max 15MB)");
    const ext = ({ "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "image/avif": ".avif" } as Record<string, string>)[type.split(";")[0].trim()] ?? "";
    let name = decodeURIComponent(new URL(res.url || url).pathname.split("/").pop() || "image").replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-80) || "image";
    if (ext && !/\.(jpe?g|png|gif|webp|svg|avif)$/i.test(name)) name += ext;
    return { rel: await needIO().saveAttachment(name, data), name };
  });
  ipcMain.handle("backup:info", async () => (io ? backupInfo(io.dir, await backupRoot()) : null));
  ipcMain.handle("backup:now", async () => (await runBackup()).info);
  ipcMain.handle("backup:open", async () => {
    if (!io) return;
    const { dir } = await backupInfo(io.dir, await backupRoot());
    await fs.mkdir(dir, { recursive: true });
    if (!testOpened(dir)) await shell.openPath(dir);
  });
  ipcMain.handle("backup:choose", async () => {
    const r = await dialog.showOpenDialog(win!, { title: "バックアップを置く場所", properties: ["openDirectory", "createDirectory"], defaultPath: await backupRoot() });
    if (r.canceled || !r.filePaths[0]) return null;
    if (io && path.resolve(r.filePaths[0]).startsWith(path.resolve(io.dir))) throw new Error("保管フォルダの中には置けません");
    await writeConfig({ ...(await readConfig()), backupRoot: r.filePaths[0] });
    return io ? (await runBackup()).info : null;
  });
  ipcMain.handle("share:start", (_e, title: string, initial?: BoardState) => share().start(title, initial));
  ipcMain.handle("share:stop", () => share().stop());
  ipcMain.handle("share:info", () => share().info);
  ipcMain.handle("win:capture", async (_e, r: { x: number; y: number; width: number; height: number }) => {
    const img = await win!.webContents.capturePage({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    return new Uint8Array(img.toPNG());
  });
  ipcMain.handle("shell:open", (_e, url: string) => {
    if (testOpened(url)) return;
    if (/^https?:\/\//.test(url)) return shell.openExternal(url);
  });
}

// ---------- 更新管理とのやりとり(tools/updater。2026-12-03 修正22) ----------
// - status.json: いま動いているアプリの状況(10 秒ごと)。更新管理が、動いているか・どの版か・最後に操作された時刻を見る
// - SIGTERM: きれいに終わる(窓を閉じる流れ = 画面に残る未保存の変更を書いてから)
// - update-result.json: 更新管理が残した結果。開いたときに、1 回だけ知らせる
let lastActivity = Date.now();
const startedAt = Date.now();
let statusBeat: (() => void) | null = null;
function startStatusBeat(): void {
  const file = path.join(app.getPath("userData"), "status.json");
  const beat = () =>
    void atomicWrite(file, JSON.stringify({ pid: process.pid, version: app.getVersion(), startedAt, lastActivityAt: lastActivity, vault: io?.dir ?? null, updatedAt: Date.now() })).catch(() => {});
  statusBeat = beat;
  beat();
  setInterval(beat, 10000).unref();
  process.on("SIGTERM", () => (win && !win.isDestroyed() ? win.close() : app.quit()));
}
async function sendUpdateResult(): Promise<void> {
  const file = path.join(app.getPath("userData"), "update-result.json");
  try {
    const r = JSON.parse(await fs.readFile(file, "utf8")) as { seen?: boolean };
    if (r.seen) return;
    win?.webContents.send("update:result", r);
    await atomicWrite(file, JSON.stringify({ ...r, seen: true }));
  } catch {
    /* 無ければ何もしない */
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: "BURESUTO",
    icon: path.join(__dirname, "../../assets/icon.png"),
    backgroundColor: "#1e1e1e",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: false },
  });
  // 起動したら最大化して出す(OS の全画面ではない。2026-11-24 統合仕様 15)。最大化を外す・大きさを変えるのはふつうに
  const w0 = win;
  w0.once("ready-to-show", () => {
    w0.maximize();
    w0.show();
    (globalThis as { __buresutoMaximizeCalled?: boolean }).__buresutoMaximizeCalled = true; // 試験用(xvfb には窓の管理が無く、最大化そのものは確かめられない)
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "../renderer/index.html"));
  // アプリの窓は常にキャンバス。相対 Markdown リンクによる file: への移動も禁止する。
  // 初回の win.loadFile はプログラムによる読み込みなので、このイベントの対象外。
  win.webContents.on("will-navigate", (e) => {
    e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // 操作された時刻(更新管理が、手が止まっているかを見るために、status.json に書く。2026-12-03 修正22)
  win.webContents.on("input-event", (_e, ev) => {
    if (ev.type === "mouseDown" || ev.type === "keyDown" || ev.type === "mouseWheel" || ev.type === "touchStart") lastActivity = Date.now();
  });
  // 閉じる前に、画面に残っている未保存の変更を書かせる
  let closing = false;
  win.on("close", (e) => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    const done = () => win?.destroy();
    const t = setTimeout(done, 3000);
    ipcMain.once("app:flushed", () => {
      clearTimeout(t);
      done();
    });
    win!.webContents.send("app:flush");
  });
  if (process.env.BURESUTO_DEVTOOLS) win.webContents.openDevTools();
}

app.whenReady().then(() => {
  // vault://local/<相対パス> で、開いているフォルダの画像を出す
  protocol.handle("vault", (req) => {
    if (!io) return new Response("", { status: 404 });
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, "");
    const file = path.resolve(io.dir, rel);
    if (!file.startsWith(path.resolve(io.dir) + path.sep)) return new Response("", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  registerIpc();
  createWindow();
  startStatusBeat();
  win?.webContents.once("did-finish-load", () => setTimeout(() => void sendUpdateResult(), 2500));
  void checkUpdates();
});

// ---------- 自動更新(2026-11-28 利用者「知らせて、押すと入れ替える」) ----------
// 配布したアプリ(AppImage・Windows の .exe)だけ。GitHub Releases に新しい版があれば裏で落とし、終わったら知らせる。
// 作業フォルダから動かしているとき(buresuto コマンド・試験)は何もしない。Mac は署名が無いので自動では入れ替えられない
async function checkUpdates(): Promise<void> {
  if (!app.isPackaged || process.env.BURESUTO_TEST || process.platform === "darwin") return;
  try {
    const { autoUpdater } = await import("electron-updater");
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("update-downloaded", async (info) => {
      if (!win) return;
      const r = await dialog.showMessageBox(win, {
        type: "info",
        buttons: ["今すぐ入れ替える(再起動)", "あとで(閉じたときに入れ替える)"],
        defaultId: 0,
        cancelId: 1,
        title: "BURESUTO",
        message: `新しい版 ${info.version} を用意しました`,
        detail: "入れ替えると、BURESUTO が一度閉じて開き直します。書いていたものは保存されています。",
      });
      if (r.response === 0) autoUpdater.quitAndInstall();
    });
    await autoUpdater.checkForUpdates();
  } catch {
    /* つながらない・Releases が無いときは何もしない */
  }
}
app.on("window-all-closed", () => {
  if (shareServer?.running) void shareServer.stop();
  void aiServer?.stop();
  app.quit();
});
let shareServer: ShareServer | null = null;
function share(): ShareServer {
  return (shareServer ??= new ShareServer(path.join(app.getPath("userData"), "bin"), path.join(__dirname, "../web")));
}

async function startAi(token: string, outside: boolean, ngrok?: NgrokSettings | null): Promise<AiInfo> {
  if (outside && ngrok && !process.env.BURESUTO_TEST) {
    const gatewayUnit = path.join(app.getPath("home"), ".config/systemd/user/default.target.wants/buresuto-gateway.path");
    const gatewayUrl = `https://${normalizeDomain(ngrok.domain)}`;
    // 初回更新では、本体とゲートウェイの起動順にかかわらず、トンネルはゲートウェイが開く。
    if (process.platform === "linux" && existsSync(gatewayUnit))
      return ai().start(token, false, undefined, gatewayUrl);
    try {
      const pid = Number(await fs.readFile(path.join(app.getPath("userData"), "gateway.pid"), "utf8"));
      if (!Number.isInteger(pid) || pid <= 1) throw new Error();
      process.kill(pid, 0);
      return ai().start(token, false, undefined, gatewayUrl);
    } catch { /* 本体側で接続する */ }
  }
  return ai().start(token, outside, ngrok);
}

let aiServer: AiConnect | null = null;
const aiWaiting = new Map<number, (r: { text: string; isError?: boolean }) => void>();
let aiSeq = 0;
function ai(): AiConnect {
  return (aiServer ??= new AiConnect(
    path.join(app.getPath("userData"), "bin"),
    app.getVersion(),
    (name, args) => name === "update_status"
      ? updateStatus(app.getPath("home"), app.getVersion())
      : new Promise((ok) => {
        if (!win || win.isDestroyed()) return ok({ text: "BURESUTO の窓が開いていません", isError: true });
        const id = ++aiSeq;
        const t = setTimeout(() => (aiWaiting.delete(id), ok({ text: "BURESUTO did not answer in time", isError: true })), 90000);
        aiWaiting.set(id, (r) => (clearTimeout(t), ok(r)));
        win.webContents.send("ai:call", { id, name, args });
      }),
    (i: AiInfo) => win?.webContents.send("ai:info", i),
    (name, data) => needIO().saveAttachment(name, data),
  ));
}
