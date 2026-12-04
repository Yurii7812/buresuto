// 更新管理(tools/updater/updater.mjs。2026-12-03 修正22)。GitHub・ファイル・プロセスは、すべて作り物に差し替えて、判断と入れ替えの流れを試す
import { describe, expect, it, vi } from "vitest";
// @ts-ignore 型の無い .mjs
import { decideRelease, decideRestart, DEFAULTS, isNewer, parseVersion, update, check, checkDev } from "../tools/updater/updater.mjs";

// Linux の仮想ファイルシステムは、テストを実行する OS にかかわらず / 区切り。
vi.mock("node:path", async (importOriginal) => {
  const path = await importOriginal<typeof import("node:path")>();
  return { ...path, join: path.posix.join };
});

const cfg = { ...DEFAULTS, root: "/r", userData: "/u", backupRoot: "/b", verifySeconds: 20, maxWaitMinutes: 5, runTests: true };
const SHA = "a".repeat(40);
const good = (over: Record<string, unknown> = {}) => ({ tag_name: "v0.3.1", draft: false, prerelease: false, author: { login: "github-actions[bot]" }, ...over });
const pass = { check_runs: [{ name: "build (ubuntu-latest)", status: "completed", conclusion: "success" }, { name: "build (windows-latest)", status: "completed", conclusion: "success" }] };

describe("版と承認の判断", () => {
  it("版の読み方・新しさ", () => {
    expect(parseVersion("v0.3.10")).toEqual([0, 3, 10]);
    expect(parseVersion("main")).toBeNull();
    expect(isNewer("v0.3.10", "0.3.9")).toBe(true);
    expect(isNewer("0.3.0", "0.3.0")).toBe(false);
    expect(isNewer("junk", "0.3.0")).toBe(false);
  });
  it("許した人(持ち主か GitHub Actions)が公開し、検査がすべて成功している新しい版だけを承認する", () => {
    expect(decideRelease(good(), pass, cfg, "0.3.0").ok).toBe(true);
    expect(decideRelease(good({ author: { login: "someone" } }), pass, cfg, "0.3.0").ok).toBe(false);
    expect(decideRelease(good({ draft: true }), pass, cfg, "0.3.0").ok).toBe(false);
    expect(decideRelease(good({ prerelease: true }), pass, cfg, "0.3.0").ok).toBe(false);
    expect(decideRelease(good({ tag_name: "nightly" }), pass, cfg, "0.3.0").ok).toBe(false);
    expect(decideRelease(good({ tag_name: "v0.3.0" }), pass, cfg, "0.3.0").ok).toBe(false);
    expect(decideRelease(good(), { check_runs: [] }, cfg, "0.3.0")).toMatchObject({ ok: false, waiting: true });
    expect(decideRelease(good(), { check_runs: [{ name: "x", status: "in_progress" }] }, cfg, "0.3.0")).toMatchObject({ ok: false, waiting: true });
    const failed = { check_runs: [...pass.check_runs, { name: "build (macos-latest)", status: "completed", conclusion: "failure" }] };
    expect(decideRelease(good(), failed, cfg, "0.3.0")).toMatchObject({ ok: false });
    expect(decideRelease(good({ author: { login: "Yurii7812" } }), pass, cfg, "0.3.0").ok).toBe(true);
    expect(decideRelease(good({ author: { login: "someone" } }), pass, { ...cfg, requireAuthor: false }, "0.3.0").ok).toBe(true);
  });
  it("アプリが動いていて、操作されているあいだは、入れ替えない", () => {
    const now = 10_000_000;
    const alive = () => true;
    expect(decideRestart(null, now, cfg, alive).go).toBe(true);
    expect(decideRestart({ pid: 5, lastActivityAt: now - 2 * 60000 }, now, cfg, alive)).toMatchObject({ go: false, running: true });
    expect(decideRestart({ pid: 5, lastActivityAt: now - 11 * 60000 }, now, cfg, alive)).toMatchObject({ go: true, running: true });
    expect(decideRestart({ pid: 5, lastActivityAt: now - 60 * 60000, busy: true }, now, cfg, alive).go).toBe(false);
    expect(decideRestart({ pid: 5, lastActivityAt: now }, now, cfg, () => false).go).toBe(true); // 状況ファイルだけ残っていて、アプリは無い
  });
});

/** 作り物の世界: ファイル(辞書)・時計・プロセス・GitHub */
function world(opt: { current?: string; rel?: Record<string, unknown>; checks?: unknown; headSha?: string; newAppStarts?: boolean; status?: Record<string, unknown> | null; dev?: boolean; failCmd?: string; mainChecks?: unknown; mainVersion?: string } = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/r/src", "/r/src/node_modules"]);
  files.set("/r/src/package.json", JSON.stringify({ version: opt.current ?? "0.3.0" }));
  files.set("/r/src/package-lock.json", "lock-A");
  if (opt.dev) dirs.add("/r/src/.git");
  if (opt.status !== null) files.set("/u/status.json", JSON.stringify(opt.status ?? { pid: 100, version: "0.3.0", lastActivityAt: 0, startedAt: 0, vault: "/vault" }));
  dirs.add("/vault");
  let clock = 1_000_000_000_000;
  const log: string[] = [];
  const alive = new Set<number>([100]);
  const moves = (a: string, b: string) => {
    for (const k of [...files.keys()]) if (k.startsWith(a + "/")) (files.set(b + k.slice(a.length), files.get(k)!), files.delete(k));
    for (const k of [...dirs]) if (k === a || k.startsWith(a + "/")) (dirs.add(b + k.slice(a.length)), dirs.delete(k));
  };
  const d = {
    log: (m: string) => log.push(m),
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
      // アプリ: SIGTERM されていれば終わる / 新しい版は、起動後に状況ファイルを書く
      for (const [pid, t] of killed) if (clock >= t) alive.delete(pid);
      if (launched && opt.newAppStarts !== false && clock >= launched.at + 4000) files.set("/u/status.json", JSON.stringify({ pid: launched.pid, version: launched.version, lastActivityAt: clock, startedAt: clock, vault: "/vault" }));
    },
    api: async (p: string) => {
      if (p.endsWith("/releases/latest")) return opt.rel ?? good();
      if (p.includes("/git/ref/tags/")) return { object: { type: "commit", sha: SHA } };
      if (p.endsWith("/commits/main")) return { sha: SHA };
      if (p.includes("/check-runs")) return opt.mainChecks ?? opt.checks ?? pass;
      throw new Error("unexpected " + p);
    },
    sh: (cmd: string, args: string[], o: { cwd?: string } = {}) => {
      const line = `${cmd} ${args.join(" ")}`;
      log.push(`sh: ${line}`);
      if (opt.failCmd && line.includes(opt.failCmd)) return { code: 1, out: "boom" };
      if (cmd === "git" && args[0] === "clone") {
        const to = args[args.length - 1];
        dirs.add(to);
        dirs.add(to + "/.git");
        files.set(to + "/package.json", JSON.stringify({ version: args.includes("main") ? (opt.mainVersion ?? opt.current ?? "0.3.0") : String(args[args.indexOf("--branch") + 1]).replace(/^v/, "") }));
        files.set(to + "/package-lock.json", "lock-A");
        return { code: 0, out: "" };
      }
      if (cmd === "git" && args[0] === "rev-parse") return { code: 0, out: (opt.headSha ?? SHA) + "\n" };
      void o;
      return { code: 0, out: "" };
    },
    alive: (pid: number) => alive.has(pid),
    kill: (pid: number, sig: string) => {
      log.push(`kill ${pid} ${sig}`);
      if (sig === "SIGTERM") killed.set(pid, clock + 3000);
    },
    readJson: (f: string) => (files.has(f) ? JSON.parse(files.get(f)!) : null),
    writeJson: (f: string, o: unknown) => files.set(f, JSON.stringify(o)),
    exists: (f: string) => files.has(f) || dirs.has(f) || [...files.keys()].some((k) => k.startsWith(f + "/")),
    rename: (a: string, b: string) => moves(a, b),
    rm: (p: string) => {
      for (const k of [...files.keys()]) if (k === p || k.startsWith(p + "/")) files.delete(k);
      for (const k of [...dirs]) if (k === p || k.startsWith(p + "/")) dirs.delete(k);
    },
    copyTree: (a: string, b: string) => log.push(`copy ${a} -> ${b}`),
    hardlinkTree: () => true,
    mkdir: (p: string) => dirs.add(p),
    readText: (f: string) => {
      if (!files.has(f)) throw new Error("ENOENT " + f);
      return files.get(f)!;
    },
    writeText: (f: string, t: string) => files.set(f, t),
    launch: (appDir: string) => {
      const pid = 200 + launches.length;
      launches.push(appDir);
      alive.add(pid);
      launched = { pid, at: clock, version: JSON.parse(files.get(appDir + "/package.json")!).version };
      return pid;
    },
    envOf: () => ({ DISPLAY: ":0" }),
  };
  const killed = new Map<number, number>();
  const launches: string[] = [];
  let launched: { pid: number; at: number; version: string } | null = null;
  return { d, files, dirs, log, launches, alive };
}

describe("更新の流れ", () => {
  it("承認された新しい版: 取る → 組み立て → 試験 → 手が止まっているので写す → 終わってもらう → 入れ替え → 新しい版で動いたことを確かめる", async () => {
    const w = world();
    const r = await update(w.d, cfg, {});
    expect(r.last).toMatchObject({ kind: "updated", from: "0.3.0", to: "v0.3.1" });
    expect(JSON.parse(w.files.get("/r/src/package.json")!).version).toBe("0.3.1");
    expect(w.dirs.has("/r/src/.git")).toBe(false);
    expect(w.dirs.has("/r/src-old")).toBe(false); // 確かめられたので、前の版は消す
    expect(w.log.some((l) => l.includes("sh: git clone --depth 1 --branch v0.3.1"))).toBe(true);
    expect(w.log.some((l) => l.includes("sh: npx vitest run"))).toBe(true);
    expect(w.log.some((l) => l.startsWith("copy /vault ->"))).toBe(true); // 入れ替えの前に、保管フォルダを写した
    expect(w.log.some((l) => l === "kill 100 SIGTERM")).toBe(true);
    expect(w.log.findIndex((l) => l.startsWith("copy /vault")) < w.log.findIndex((l) => l === "kill 100 SIGTERM")).toBe(true); // 写してから終わらせる
    expect(w.launches).toEqual(["/r/src"]);
    expect(JSON.parse(w.files.get("/u/update-result.json")!)).toMatchObject({ kind: "updated", seen: false });
  });

  it("新しい版が立ち上がらなければ、前の版へ戻して、失敗を残す(データも前の版もそのまま)", async () => {
    const w = world({ newAppStarts: false });
    const r = await update(w.d, cfg, {});
    expect(r.last.kind).toBe("rolledback");
    expect(JSON.parse(w.files.get("/r/src/package.json")!).version).toBe("0.3.0");
    expect(w.launches).toEqual(["/r/src", "/r/src"]); // 新しい版 → 戻した前の版
    expect(JSON.parse(w.files.get("/u/update-result.json")!)).toMatchObject({ kind: "rolledback" });
  });

  it("操作されているあいだは待ち、止まらなければ入れ替えずに次の見回りへ(--now なら待たない)", async () => {
    const recent = { pid: 100, version: "0.3.0", vault: "/vault", get lastActivityAt() { return 1_000_000_000_000; }, startedAt: 0 };
    const w = world({ status: recent });
    const r = await update(w.d, { ...cfg, idleMinutes: 10_000, maxWaitMinutes: 2 }, {});
    expect(r.last.kind).toBe("waiting");
    expect(w.log.some((l) => l.startsWith("kill "))).toBe(false);
    expect(JSON.parse(w.files.get("/r/src/package.json")!).version).toBe("0.3.0");
    const w2 = world({ status: recent });
    expect((await update(w2.d, { ...cfg, idleMinutes: 10_000 }, { now: true })).last.kind).toBe("updated");
  });

  it("入れ替えない場合: 新しくない・検査が通らない・開発用の作業フォルダ・取ったコミットが違う・試験に通らない・--dry-run", async () => {
    expect((await update(world({ current: "0.3.1" }).d, cfg, {})).last.kind).toBe("none");
    const bad = { check_runs: [{ name: "x", status: "completed", conclusion: "failure" }] };
    const wb = world({ checks: bad });
    expect((await update(wb.d, cfg, {})).last).toMatchObject({ kind: "none" });
    expect(wb.log.some((l) => l.startsWith("sh:"))).toBe(false); // 検査が通らない版は、取りにも行かない
    expect((await update(world({ dev: true }).d, cfg, {})).last.kind).toBe("skipped");
    const ws = world({ headSha: "b".repeat(40) });
    expect((await update(ws.d, cfg, {})).last).toMatchObject({ kind: "failed" });
    expect(ws.dirs.has("/r/src-new")).toBe(false);
    const wt = world({ failCmd: "vitest" });
    const rt = await update(wt.d, cfg, {});
    expect(rt.last.kind).toBe("failed");
    expect(rt.last.reason).toContain("試験に通りません");
    expect(wt.log.some((l) => l.startsWith("kill "))).toBe(false); // アプリには触っていない
    const wd = world();
    expect((await update(wd.d, cfg, { dryRun: true })).last.kind).toBe("dry-run");
    expect(wd.log.some((l) => l.startsWith("sh:"))).toBe(false);
  });

  it("アプリが終わってくれなければ、強制的には止めず、入れ替えをやめる", async () => {
    const w = world();
    const origKill = w.d.kill;
    w.d.kill = (pid: number, sig: string) => (origKill(pid, sig), void 0);
    // 終わらないアプリ: alive を常に true に
    w.d.alive = () => true;
    const r = await update(w.d, cfg, {});
    expect(r.last.kind).toBe("failed");
    expect(r.last.reason).toContain("終わらなかった");
    expect(JSON.parse(w.files.get("/r/src/package.json")!).version).toBe("0.3.0");
    expect(w.log.some((l) => l.includes("SIGKILL"))).toBe(false);
  });

  it("check は GitHub に聞くだけで、何も変えない", async () => {
    const w = world();
    const r = await check(w.d, cfg);
    expect(r).toMatchObject({ ok: true, tag: "v0.3.1", sha: SHA, current: "0.3.0" });
    expect(w.log).toEqual([]);
  });
});

describe("開発更新", () => {
  const mainPass = { check_runs: ["test", "test-windows"].map(name => ({name, head_sha: SHA, app: {slug: "github-actions"}, status: "completed", conclusion: "success"})) };
  it("リリースなしで同じ版番号のmainを更新し、次回はコミットIDで判定する", async () => {
    const w = world({ mainChecks: mainPass });
    expect(await checkDev(w.d, cfg)).toMatchObject({ok:true,sha:SHA});
    const r = await update(w.d,cfg,{dev:true});
    expect(r.last.kind).toBe("updated");
    expect(r.channel).toBe("dev");
    expect(w.files.get("/r/src/.prepared")).toBe(SHA);
    expect(w.log.some(l=>l.includes("git clone --depth 1 --branch main"))).toBe(true);
    expect((await checkDev(w.d,cfg)).same).toBe(true);
    expect((await update(w.d,cfg,{})).last.reason).toContain("開発版");
  });
  it("mainのCI未完了・失敗は取得しない。releaseチェックは不要",async()=>{
    const w=world({mainChecks:{check_runs:[]}});
    expect((await update(w.d,cfg,{dev:true})).last.kind).toBe("waiting");
    const bad=world({mainChecks:{check_runs:mainPass.check_runs.map(r=>({...r,conclusion:"failure"}))}});
    expect((await update(bad.d,cfg,{dev:true})).last.kind).toBe("none");
    expect(bad.log.some(l=>l.startsWith("sh:"))).toBe(false);
    const releasePending=world({mainChecks:{check_runs:[...mainPass.check_runs,{name:"release",status:"in_progress"}]}});
    expect((await checkDev(releasePending.d,cfg)).ok).toBe(true);
  });
  it("開発版のローカル検査失敗は旧版を保持し、安定版の自動監視は開発版を上書きしない",async()=>{
    const w=world({mainChecks:mainPass,failCmd:"vitest"});
    expect((await update(w.d,cfg,{dev:true})).last.kind).toBe("failed");
    expect(w.launches).toEqual([]);
    expect(w.files.get("/r/src/package.json")).toContain("0.3.0");
  });
});
