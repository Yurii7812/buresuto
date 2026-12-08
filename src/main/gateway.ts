// 独立した Linux サービスから、既存の URL を本体へ中継する。
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { AI_PORT, AiConnect, imageExt, MAX_IMAGE, type NgrokSettings, type PhoneMessage } from "./aiconnect";
import { updateStatus } from "./update-status";
import { version } from "../../package.json";

interface Config {
  aiToken?: string;
  phoneToken?: string;
  aiConnect?: { on?: boolean; outside?: boolean };
  aiNgrok?: NgrokSettings;
  lastFolder?: string;
}

const home = homedir();
const dir = process.env.BURESUTO_GATEWAY_DATA ?? path.join(home, ".config/buresuto");
const marker = path.join(dir, "gateway.pid");
const origin = `http://127.0.0.1:${process.env.BURESUTO_TEST && process.env.BURESUTO_GATEWAY_BACKEND_PORT ? Number(process.env.BURESUTO_GATEWAY_BACKEND_PORT) : AI_PORT}`;
const json = (status: number, payload: object) => ({ status, text: JSON.stringify(payload) });
const failed = { text: "BURESUTO の起動を待っています。しばらくしてから操作してください", isError: true };
let config: Config = {};
let session = "";
let retryAt = 0;
let closing = false;
let work = Promise.resolve();

async function upstream(endpoint: string, init?: RequestInit): Promise<{ status: number; text: string } | null> {
  try {
    const r = await fetch(origin + endpoint, { redirect: "error", ...init, signal: AbortSignal.timeout(95_000) });
    return { status: r.status, text: await r.text() };
  } catch {
    return null;
  }
}

function post(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function queueDir(c: Config): string | null {
  if (!c.lastFolder) return null;
  const scope = createHash("sha256").update(c.lastFolder).digest("hex");
  return path.join(dir, "phone-queue", scope);
}

async function readConfig(): Promise<Config> {
  try { return JSON.parse(await fs.readFile(path.join(dir, "config.json"), "utf8")); }
  catch { return {}; }
}

function phonePost(c: Config, payload: unknown) {
  return upstream(`/phone/${c.phoneToken}/send`, post(payload));
}

async function acceptPhone(message: PhoneMessage) {
  if (!message || typeof message.id !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(message.id)
      || typeof message.at !== "string" || !message.at || typeof (message.text ?? "") !== "string") return json(400, { error: "bad message" });
  if (message.photo) {
    if (typeof message.photo !== "string" || typeof (message.photo_name ?? "") !== "string") return json(400, { error: "bad photo" });
    const photo = Buffer.from(message.photo, "base64");
    if (photo.length > MAX_IMAGE || !imageExt(photo)) return json(415, { error: "not an image" });
  }
  const received = config;
  const result = await phonePost(received, message);
  if (result && result.status < 500 && result.status !== 404) return result;
  const queue = queueDir(received);
  if (!queue) return json(503, { error: failed.text });
  const body = JSON.stringify(message);
  const id = message.id;
  // 同じ ID の再送をまとめる。ディスクに書き終えてから受け取り済みを返す。
  const put = async () => {
    const file = path.join(queue, id + ".json");
    await fs.mkdir(queue, { recursive: true, mode: 0o700 });
    const files = await fs.readdir(queue);
    if (files.includes(id + ".json")) return json(200, { ok: true, id });
    const sizes = await Promise.all(files.map(name => fs.stat(path.join(queue, name)).then(s => s.size, () => 0)));
    if (files.length >= 512 || sizes.reduce((a, b) => a + b, Buffer.byteLength(body)) > 128 * 1024 * 1024)
      return json(503, { error: failed.text });
    const temp = path.join(queue, randomUUID() + ".tmp");
    try {
      const fd = await fs.open(temp, "wx", 0o600);
      try { await fd.writeFile(body); await fd.sync(); } finally { await fd.close(); }
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
    return json(200, { ok: true, id });
  };
  const resultOfPut = work.then(put);
  work = resultOfPut.then(() => {}, () => {});
  return resultOfPut.catch(() => json(503, { error: failed.text }));
}

async function drain(c: Config): Promise<void> {
  const queue = queueDir(c);
  if (!queue || !c.phoneToken) return;
  const names = await fs.readdir(queue).catch(() => []);
  for (const name of names.filter(n => n.endsWith(".json")).slice(0, 16)) {
    // 起動し直した本体が別の保管フォルダを開いていれば、そこへ送らない。
    if ((await readConfig()).lastFolder !== c.lastFolder) return;
    const file = path.join(queue, name);
    const body = await fs.readFile(file, "utf8");
    const r = await upstream(`/phone/${c.phoneToken}/send`, {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    if (!r || r.status !== 200) return;
    await fs.unlink(file);
  }
}

const server = new AiConnect(path.join(dir, "bin"), version, async (name, args) => {
  if (name === "update_status") return updateStatus(home, null);
  if (!config.phoneToken) return failed;
  const base = `/phone/${config.phoneToken}`;
  const r = name === "_phone_updates" ? await upstream(base + "/updates?" + new URLSearchParams({ since: String(args.since ?? ""), date: String(args.date ?? "") }))
    : name === "_phone_task_done" ? await upstream(base + "/done", post(args)) : null;
  return r?.status === 200 ? { text: r.text } : failed;
}, () => {}, async (name, data) => {
  const r = await upstream(`/upload/${config.aiToken}?` + new URLSearchParams({ name }), { method: "POST", body: Buffer.from(data) });
  if (r?.status !== 200) throw new Error(failed.text);
  return JSON.parse(r.text).asset;
}, {
  mcp: body => upstream(`/mcp/${config.aiToken}`, post(body)).then(r => r?.status === 404 ? null : r),
  phoneSend: acceptPhone,
});

/** 本体の道具の一覧が変わったら(アプリが新しくなったとき)、つながっている AI に知らせる */
let toolsHash = "";
let toolsAt = 0;
async function watchTools() {
  if (!config.aiToken || !server.info.on || Date.now() - toolsAt < 5000) return;
  toolsAt = Date.now();
  const r = await upstream(`/mcp/${config.aiToken}`, post({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  if (!r || r.status !== 200) return;
  const hash = createHash("sha256").update(r.text).digest("hex");
  if (toolsHash && hash !== toolsHash) server.notifyToolsChanged();
  toolsHash = hash;
}

async function tick() {
  if (closing) return;
  try {
    const next = await readConfig();
    const key = JSON.stringify([next.aiToken, next.aiConnect, next.aiNgrok, next.phoneToken]);
    config = next;
    const enabled = next.aiConnect?.on && next.aiConnect.outside && next.aiToken && next.aiNgrok;
    if (key !== session || (enabled && Date.now() >= retryAt && !server.info.public)) {
      session = key;
      retryAt = Date.now() + 60_000;
      await server.stop();
      server.phoneToken = next.phoneToken ?? null;
      if (enabled && next.aiToken && next.aiNgrok) {
        await server.start(next.aiToken, true, next.aiNgrok);
      }
    }
    if (server.info.on) await drain(config);
    await watchTools();
  } catch {
    // 次の見回りで再試行する。認証情報や受信箱の内容はログに残さない。
  } finally {
    if (!closing) setTimeout(() => void tick(), 2000);
  }
}

async function stop() {
  closing = true;
  await server.stop();
  await fs.rm(marker, { force: true });
  process.exit(0);
}

async function main() {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(marker, String(process.pid), { mode: 0o600 });
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
  await tick();
}

void main().catch(() => { process.exitCode = 1; });
