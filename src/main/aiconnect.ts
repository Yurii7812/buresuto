// AI につなぐ(2026-12-03 利用者)。MCP の入口(Streamable HTTP)を、このPCの中と、外(Cloudflare の一時的なトンネル)に開く。
// - このPCの中: http://127.0.0.1:47731/mcp/<鍵>(Claude Code など。鍵は設定に覚えるので、URL は変わらない)
// - 外: https://〜.trycloudflare.com/mcp/<鍵>(claude.ai・ChatGPT などのコネクタ。トンネルの URL は開くたびに変わる)
// 鍵を知らないと入れない。道具を実際に動かすのは画面の側(exec)。
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import * as path from "node:path";
import { handleMcp, type ToolExec } from "../core/mcp";

export interface AiInfo {
  on: boolean;
  local: string | null;
  public: string | null;
  tunnelError?: string;
  starting?: boolean;
}

export const AI_PORT = 47731;

export class AiConnect {
  private http: Server | null = null;
  private tunnel: ChildProcess | null = null;
  info: AiInfo = { on: false, local: null, public: null };

  constructor(
    private binDir: string,
    private version: string,
    private exec: ToolExec,
    private onInfo: (i: AiInfo) => void,
  ) {}

  async start(token: string, outside: boolean): Promise<AiInfo> {
    await this.stop();
    const http = createServer((req, res) => void this.serve(req, res, token));
    const listen = (port: number) =>
      new Promise<number>((ok, ng) => {
        http.once("error", ng);
        http.listen(port, "127.0.0.1", () => ok((http.address() as { port: number }).port));
      });
    let port: number;
    try {
      port = await listen(process.env.BURESUTO_AI_PORT ? Number(process.env.BURESUTO_AI_PORT) : process.env.BURESUTO_TEST ? 0 : AI_PORT);
    } catch {
      port = await listen(0); // 使われていれば、空いている所
    }
    this.http = http;
    this.info = { on: true, local: `http://127.0.0.1:${port}/mcp/${token}`, public: null, starting: outside };
    this.onInfo(this.info);
    if (outside) {
      try {
        if (process.env.BURESUTO_TEST) throw new Error("試験ではトンネルを開かない");
        const url = await this.openTunnel(port);
        await this.waitReachable(`${url}/mcp/${token}`);
        this.info = { ...this.info, public: `${url}/mcp/${token}`, starting: false };
      } catch (e) {
        this.info = { ...this.info, tunnelError: (e as Error).message, starting: false };
      }
      this.onInfo(this.info);
    }
    return this.info;
  }

  async stop(): Promise<void> {
    this.tunnel?.kill();
    this.tunnel = null;
    const h = this.http;
    this.http = null;
    if (h) await new Promise<void>((ok) => (h.closeAllConnections?.(), h.close(() => ok())));
    this.info = { on: false, local: null, public: null };
  }

  private async serve(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    const url = (req.url ?? "/").split("?")[0];
    const auth = req.headers.authorization ?? "";
    const okPath = url === `/mcp/${token}` || (url === "/mcp" && auth === `Bearer ${token}`);
    // ブラウザのページから 127.0.0.1 を突かれないように(DNS rebinding)。AI のアプリは Origin を付けない
    const origin = req.headers.origin;
    if (origin && !/^https:\/\/(claude\.ai|chatgpt\.com|chat\.openai\.com)$/.test(origin)) {
      res.writeHead(403);
      return void res.end();
    }
    if (!okPath) {
      res.writeHead(404);
      return void res.end();
    }
    if (req.method === "GET" || req.method === "DELETE") {
      res.writeHead(405, { allow: "POST" });
      return void res.end();
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      return void res.end();
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 4 * 1024 * 1024) {
        res.writeHead(413);
        return void res.end();
      }
      chunks.push(c as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
    const out = await handleMcp(body, this.exec, this.version);
    if (out === null) {
      res.writeHead(202);
      return void res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(out));
  }

  /** 作ったばかりのトンネルは 10〜30 秒つながらない。この入口が答える(GET に 405)まで待つ(貼ってすぐ使えるように) */
  private async waitReachable(url: string): Promise<void> {
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      if (!this.tunnel) throw new Error("トンネルが閉じました");
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (r.status === 405) return;
      } catch {
        /* まだ */
      }
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    throw new Error("トンネルにつながりませんでした(少し待って、切ってからつなぎ直してください)");
  }

  /** cloudflared の一時的なトンネル(アカウント不要)。URL が出るまで待つ */
  private openTunnel(port: number): Promise<string> {
    const exe = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
    // ランチャーから起動すると PATH に ~/.local/bin などが入っていないので、よくある場所も探す
    const found = [path.join(this.binDir, exe), path.join(homedir(), ".local/bin", exe), path.join(homedir(), "bin", exe), `/usr/local/bin/${exe}`, `/usr/bin/${exe}`, `/opt/homebrew/bin/${exe}`].find((f) => existsSync(f));
    const cmd = found ?? exe;
    return new Promise((ok, ng) => {
      let done = false;
      const p = spawn(cmd, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "pipe", "pipe"] });
      this.tunnel = p;
      const timer = setTimeout(() => finish(new Error("トンネルの URL が出ませんでした(インターネットにつながっているか確かめてください)")), 30000);
      const finish = (e: Error | null, url?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (e) ng(e);
        else ok(url!);
      };
      const look = (b: Buffer) => {
        const m = /https:\/\/[-a-z0-9]+\.trycloudflare\.com/.exec(b.toString());
        if (m) finish(null, m[0]);
      };
      p.stdout?.on("data", look);
      p.stderr?.on("data", look);
      p.on("error", () => finish(new Error("cloudflared がありません")));
      p.on("exit", () => {
        finish(new Error("cloudflared が止まりました"));
        if (this.tunnel === p && this.info.public) {
          this.info = { ...this.info, public: null, tunnelError: "トンネルが切れました" };
          this.onInfo(this.info);
        }
      });
    });
  }
}
