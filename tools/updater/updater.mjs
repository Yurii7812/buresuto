#!/usr/bin/env node
// BURESUTO の更新管理(Linux。2026-12-03 修正22「外出先から AI に修正を頼み、GitHub に反映 → 自宅の PC が更新を見つけて入れ替え、立ち上がり直す」)
//
// 本体(アプリ)とは別のプロセス。アプリの再起動中も動いていて、更新の結果を残す。依存なし(Node 22 以上)。
//   node updater.mjs check            新しい承認済みの版があるか見る(何も変えない)
//   node updater.mjs update [--dry-run] [--now]   あれば取って、組み立てて、試験して、入れ替える。--now = 手が止まるのを待たない
//   node updater.mjs status           今の版・最後の結果
//   node updater.mjs watch            一定の間隔で update を繰り返す(systemd の常駐用)
//
// 「承認済みの版」= GitHub の公開リポジトリの Releases で、公開(下書き・先行版でない)され、公開した人が、許した名前(持ち主か GitHub Actions)で、
//   そのタグのコミットの検査(GitHub Actions: 型・試験・組み立て)がすべて成功している版。(リリースは GitHub Actions が作るので、公開した人は github-actions[bot] のことも多い)
//   公開リポジトリの勝手な更新・他人のブランチは、見に行かない。検査は GitHub の側で動かし、自宅の PC では、承認済みの版の試験だけを動かす。
// 入れ替えの前に、手が止まっている(10 分操作がない)ことを確かめ、保管フォルダ・設定を写してから、アプリにきれいに終わってもらう(未保存を書かせる)。
// 立ち上がり直して、新しい版で動いていることを確かめられなければ、前の版へ戻す。結果は state.json に残し、アプリが次に開いたときに知らせる。
// 作業フォルダ(git で動かしている開発用の buresuto)は、触らない。
import { spawnSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const DEFAULTS = {
  owner: "Yurii7812",
  repo: "buresuto",
  /** 入れてある場所(install/get-linux.sh と同じ) */
  root: path.join(os.homedir(), ".local/share/buresuto"),
  /** アプリの設定・状況の置き場(Electron の userData) */
  userData: path.join(os.homedir(), ".config/buresuto"),
  backupRoot: path.join(os.homedir(), "BURESUTO-backup"),
  /** 何分、操作がなければ、入れ替えてよいか */
  idleMinutes: 10,
  /** 手が止まるのを、最大で何分待つか(過ぎたら、次の見回りに回す) */
  maxWaitMinutes: 120,
  /** watch の見回りの間隔(分) */
  checkEveryMinutes: 30,
  /** 組み立てたあとに、単体の試験を動かす */
  runTests: true,
  /** 公開した人が、この中になければ、承認しない(リポジトリに書き込めるのは持ち主だけ。リリースは GitHub Actions が作るので、その名前も入れてある) */
  allowedAuthors: ["Yurii7812", "github-actions[bot]"],
  requireAuthor: true,
  /** 開いているアプリの状況ファイルが、立ち上がり直したあと、この秒数までに新しい版で更新されなければ失敗 */
  verifySeconds: 90,
};

// ---------- 版の比べ方・承認の判断(純粋な関数。試験する) ----------
export function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(s).trim());
  return m ? [+m[1], +m[2], +m[3]] : null;
}
export function isNewer(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** 最新の Releases と、そのコミットの検査から、入れてよい版か。{ ok, reason, tag?, sha? } */
export function decideRelease(rel, checks, cfg, current, allowSame = false) {
  if (!rel || !rel.tag_name) return { ok: false, reason: "Releases に版がありません" };
  if (rel.draft || rel.prerelease) return { ok: false, reason: `${rel.tag_name} は下書き・先行版です` };
  if (!parseVersion(rel.tag_name)) return { ok: false, reason: `${rel.tag_name} は、v0.3.1 の形の版ではありません` };
  if (cfg.requireAuthor && !(cfg.allowedAuthors ?? [cfg.owner]).includes(rel.author?.login)) return { ok: false, reason: `${rel.tag_name} を公開したのは ${rel.author?.login ?? "不明な人"} で、許した人(${(cfg.allowedAuthors ?? [cfg.owner]).join("・")})ではありません` };
  if (!isNewer(rel.tag_name, current) && !(allowSame && rel.tag_name.replace(/^v/, "") === current)) return { ok: false, reason: `${rel.tag_name} は、今の版(${current})より新しくありません`, tag: rel.tag_name, same: true };
  const runs = checks?.check_runs ?? [];
  if (!runs.length) return { ok: false, reason: `${rel.tag_name} のコミットに、検査の結果がまだありません(検査が終わるのを待ちます)`, tag: rel.tag_name, waiting: true };
  const pending = runs.filter((r) => r.status !== "completed");
  if (pending.length) return { ok: false, reason: `検査の途中です(${pending.map((r) => r.name).join("・")})`, tag: rel.tag_name, waiting: true };
  const bad = runs.filter((r) => !["success", "neutral", "skipped"].includes(r.conclusion));
  if (bad.length) return { ok: false, reason: `検査が通っていません(${bad.map((r) => `${r.name}: ${r.conclusion}`).join("・")})`, tag: rel.tag_name };
  return { ok: true, reason: `${rel.tag_name} は、許した人が公開し、検査がすべて成功しています`, tag: rel.tag_name, sha: rel.target_commitish };
}

/** アプリの状況から、いま入れ替えてよいか。status = アプリが書く status.json(無い = 動いていない) */
export function decideRestart(status, now, cfg, aliveFn) {
  if (!status || !status.pid || !aliveFn(status.pid)) return { go: true, running: false, reason: "アプリは動いていません" };
  const idle = (now - (status.lastActivityAt ?? status.startedAt ?? 0)) / 60000;
  if (status.busy) return { go: false, running: true, reason: "アプリが、書き込みなどの途中です" };
  if (idle < cfg.idleMinutes) return { go: false, running: true, reason: `つい ${Math.floor(idle)} 分前まで操作されています(${cfg.idleMinutes} 分止まるのを待ちます)` };
  return { go: true, running: true, reason: `${Math.floor(idle)} 分、操作がありません` };
}

/** 作業フォルダ(開発用)か。git の作業フォルダなら、触らない */
export function isDevInstall(appDir) {
  return fs.existsSync(path.join(appDir, ".git"));
}

// ---------- 道具(試験では、差し替える) ----------
export function realDeps(cfg) {
  const log = (m) => {
    const line = `${new Date().toISOString()} ${m}`;
    console.log(line);
    try {
      fs.mkdirSync(path.join(cfg.root, "updater"), { recursive: true });
      fs.appendFileSync(path.join(cfg.root, "updater/updater.log"), line + "\n");
    } catch {
      /* 書けなくても動く */
    }
  };
  return {
    log,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async api(p) {
      const res = await fetch(`https://api.github.com${p}`, { headers: { accept: "application/vnd.github+json", "user-agent": "buresuto-updater" }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`GitHub ${p}: HTTP ${res.status}`);
      return res.json();
    },
    /** コマンドを動かす。失敗(0 以外)なら { code, out } */
    sh(cmd, args, opts = {}) {
      const r = spawnSync(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...(opts.env ?? {}) }, encoding: "utf8", timeout: opts.timeout ?? 20 * 60000, maxBuffer: 64 * 1024 * 1024 });
      return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    kill: (pid, sig) => process.kill(pid, sig),
    readJson: (f) => {
      try {
        return JSON.parse(fs.readFileSync(f, "utf8"));
      } catch {
        return null;
      }
    },
    writeJson: (f, o) => {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f + ".tmp", JSON.stringify(o, null, 2));
      fs.renameSync(f + ".tmp", f);
    },
    exists: fs.existsSync,
    rename: fs.renameSync,
    rm: (p) => fs.rmSync(p, { recursive: true, force: true }),
    copyTree: (a, b) => fs.cpSync(a, b, { recursive: true, preserveTimestamps: true }),
    hardlinkTree: (a, b) => spawnSync("cp", ["-al", a, b]).status === 0,
    mkdir: (p) => fs.mkdirSync(p, { recursive: true }),
    readText: (f) => fs.readFileSync(f, "utf8"),
    writeText: (f, t) => fs.writeFileSync(f, t),
    /** 起動(アプリが動いていたときの画面の環境をそのまま渡す。systemd からでも、画面に出る) */
    launch(appDir, env) {
      const electron = path.join(appDir, "node_modules/electron/dist/electron");
      const child = spawn(electron, [appDir], { detached: true, stdio: "ignore", env: { ...process.env, ...env } });
      child.unref();
      return child.pid;
    },
    /** 動いているアプリの、画面まわりの環境(DISPLAY など)。/proc から */
    envOf(pid) {
      try {
        const raw = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        const keep = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "XAUTHORITY", "XDG_CURRENT_DESKTOP", "HOME", "PATH", "LANG"];
        return Object.fromEntries(raw.map((l) => l.split(/=(.*)/s).slice(0, 2)).filter(([k]) => keep.includes(k)));
      } catch {
        return {};
      }
    },
  };
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// ---------- 更新の流れ ----------
export function paths(cfg) {
  return {
    app: path.join(cfg.root, "src"),
    next: path.join(cfg.root, "src-new"),
    old: path.join(cfg.root, "src-old"),
    state: path.join(cfg.root, "updater/state.json"),
    status: path.join(cfg.userData, "status.json"),
    result: path.join(cfg.userData, "update-result.json"),
  };
}

export function currentVersion(d, cfg) {
  const p = paths(cfg);
  try {
    return JSON.parse(d.readText(path.join(p.app, "package.json"))).version;
  } catch {
    return null;
  }
}

/** 新しい版があるか(何も変えない) */
export async function check(d, cfg, allowSame = false) {
  const cur = currentVersion(d, cfg);
  const rel = await d.api(`/repos/${cfg.owner}/${cfg.repo}/releases/latest`);
  // タグが指すコミットを、名前でなく、中身(sha)で取る(あとで取った物と照らし合わせる)
  const ref = await d.api(`/repos/${cfg.owner}/${cfg.repo}/git/ref/tags/${rel.tag_name}`);
  let sha = ref.object?.sha;
  if (ref.object?.type === "tag") sha = (await d.api(`/repos/${cfg.owner}/${cfg.repo}/git/tags/${sha}`)).object?.sha;
  const checks = await d.api(`/repos/${cfg.owner}/${cfg.repo}/commits/${sha}/check-runs?per_page=100`);
  const dec = decideRelease(rel, checks, cfg, cur ?? "0.0.0", allowSame);
  return { ...dec, sha: dec.ok ? sha : undefined, current: cur };
}

/** main の検査済みコミットだけを対象とする。release のビルド・公開は待たない。 */
export async function checkDev(d, cfg) {
  const p = paths(cfg);
  const cur = currentVersion(d, cfg);
  const commit = await d.api(`/repos/${cfg.owner}/${cfg.repo}/commits/main`);
  const sha = commit.sha;
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("main のコミットIDが不正です");
  const tag = `main@${sha.slice(0, 8)}`;
  const installed = path.join(p.app, ".prepared");
  if (d.exists(installed) && d.readText(installed).trim() === sha) return { ok: false, same: true, current: cur, tag, reason: "同じコミットが既に入っています" };
  const checks = await d.api(`/repos/${cfg.owner}/${cfg.repo}/commits/${sha}/check-runs?per_page=100`);
  const runs = checks?.check_runs ?? [];
  for (const name of ["test", "test-windows"]) {
    const run = runs.find(r => r.name === name && r.app?.slug === "github-actions" && r.head_sha === sha);
    if (!run || run.status !== "completed") return { ok: false, waiting: true, tag, reason: `${tag}: ${name} の検査が未完了です` };
    if (run.conclusion !== "success") return { ok: false, tag, reason: `${tag}: ${name} の検査に失敗しています` };
  }
  return { ok: true, tag, sha, current: cur, reason: `${tag}: main の検査が成功しています(リリース不要)` };
}

function finish(d, cfg, state, result) {
  const p = paths(cfg);
  const now = new Date(d.now()).toISOString();
  const next = { ...state, lastCheck: now, last: { at: now, ...result } };
  d.writeJson(p.state, next);
  // アプリが次に開いたときに知らせる
  if (result.kind === "updated" || result.kind === "failed" || result.kind === "rolledback") d.writeJson(p.result, { at: now, ...result, seen: false });
  return next;
}

/** 取って、組み立てて、試験して、入れ替える。opts: { dryRun, now(手が止まるのを待たない) } */
export async function update(d, cfg, opts = {}) {
  const p = paths(cfg);
  const state = d.readJson(p.state) ?? {};
  const say = d.log;
  if (!d.exists(p.app)) return finish(d, cfg, state, { kind: "skipped", reason: `${p.app} がありません(install/get-linux.sh で入れた物だけを更新します)` });
  if (d.exists(path.join(p.app, ".git"))) return finish(d, cfg, state, { kind: "skipped", reason: "git の作業フォルダ(開発用)なので、触りません" });
  const cur = currentVersion(d, cfg);
  let dec;
  try {
    // 開発版の利用中は、常駐の安定版監視が勝手に入れ替えない。
    if (!opts.dev && !opts.stable && state.channel === "dev") return finish(d, cfg, state, { kind: "none", reason: "開発版を使用中。安定版へ戻すには buresuto --update", current: cur });
    dec = opts.dev ? await checkDev(d, cfg) : await check(d, cfg, opts.stable && state.channel === "dev");
  } catch (e) {
    return finish(d, cfg, state, { kind: "error", reason: `GitHub に聞けませんでした: ${e.message}` });
  }
  say(`確認: ${dec.reason}`);
  if (!dec.ok) return finish(d, cfg, state, { kind: dec.waiting ? "waiting" : "none", reason: dec.reason, current: cur });
  if (opts.dryRun) return finish(d, cfg, state, { kind: "dry-run", reason: `入れ替えます: ${cur} → ${dec.tag}(--dry-run なので、何もしません)`, current: cur, tag: dec.tag });

  // 1. 取って、組み立てる(まだ今の版には触らない)
  const prepared = path.join(p.next, ".prepared");
  if (!(d.exists(prepared) && d.readText(prepared).trim() === dec.sha)) {
    say(`取っています: ${dec.tag}(${dec.sha.slice(0, 8)})`);
    d.rm(p.next);
    const url = `https://github.com/${cfg.owner}/${cfg.repo}.git`;
    let r = d.sh("git", ["clone", "--depth", "1", "--branch", opts.dev ? "main" : dec.tag, url, p.next]);
    if (r.code) return finish(d, cfg, state, { kind: "failed", reason: `取れませんでした: ${r.out.slice(-300)}`, tag: dec.tag });
    r = d.sh("git", ["rev-parse", "HEAD"], { cwd: p.next });
    if (r.out.trim() !== dec.sha) {
      d.rm(p.next);
      return finish(d, cfg, state, { kind: "failed", reason: `取ったコミット(${r.out.trim().slice(0, 8)})が、承認されたもの(${dec.sha.slice(0, 8)})と違います`, tag: dec.tag });
    }
    // 部品: 依存の一覧(package-lock.json)が同じなら、今の物を引き継ぐ(ハードリンク)。違えば入れ直す
    const lockSame = d.exists(path.join(p.app, "package-lock.json")) && sha256(d.readText(path.join(p.app, "package-lock.json"))) === sha256(d.readText(path.join(p.next, "package-lock.json")));
    let ok = false;
    if (lockSame && d.exists(path.join(p.app, "node_modules"))) {
      // 開発版の試験・ビルドで旧版の依存を変更しない。
      if (opts.dev) {
        try { d.copyTree(path.join(p.app, "node_modules"), path.join(p.next, "node_modules")); ok = true; }
        catch { d.rm(path.join(p.next, "node_modules")); }
      } else ok = d.hardlinkTree(path.join(p.app, "node_modules"), path.join(p.next, "node_modules"));
    }
    if (!ok) {
      say("部品を入れています…");
      r = d.sh("npm", ["ci", "--no-audit", "--no-fund"], { cwd: p.next });
      if (r.code) return fail(d, cfg, state, p, `部品を入れられませんでした: ${r.out.slice(-300)}`, dec.tag);
    }
    r = d.sh(process.execPath, ["node_modules/electron/install.js"], { cwd: p.next });
    if (r.code) return fail(d, cfg, state, p, `Electron を用意できませんでした: ${r.out.slice(-300)}`, dec.tag);
    r = d.sh(process.execPath, ["build.mjs"], { cwd: p.next });
    if (r.code) return fail(d, cfg, state, p, `組み立てに失敗しました: ${r.out.slice(-300)}`, dec.tag);
    if (cfg.runTests || opts.dev) {
      say("試験をしています…");
      r = d.sh("npx", ["tsc", "--noEmit"], { cwd: p.next });
      if (r.code) return fail(d, cfg, state, p, `型の検査に通りません: ${r.out.slice(-300)}`, dec.tag);
      r = d.sh("npx", ["vitest", "run"], { cwd: p.next, env: { TMPDIR: os.tmpdir() } });
      if (r.code) return fail(d, cfg, state, p, `試験に通りません: ${r.out.slice(-400)}`, dec.tag);
    }
    d.writeText(prepared, dec.sha);
  }
  let targetVersion;
  try { targetVersion = JSON.parse(d.readText(path.join(p.next, "package.json"))).version; }
  catch { return fail(d, cfg, state, p, "新しい package.json を読めません", dec.tag); }
  if (!parseVersion(targetVersion) || (!opts.dev && targetVersion !== dec.tag.replace(/^v/, ""))) return fail(d, cfg, state, p, "バージョンが不正です", dec.tag);
  // 次の更新で、検証済みの配布用コピーを開発用チェックアウトと誤認しないようにする。
  d.rm(path.join(p.next, ".git"));

  // 2. 手が止まるのを待つ(編集中に突然、立ち上がり直さない)
  const started = d.now();
  for (;;) {
    const status = d.readJson(p.status);
    const go = decideRestart(status, d.now(), cfg, d.alive);
    if (go.go || (opts.now && !status?.busy)) break;
    if ((d.now() - started) / 60000 > cfg.maxWaitMinutes) return finish(d, cfg, state, { kind: "waiting", reason: `${go.reason}。${cfg.maxWaitMinutes} 分待ちましたが、止まらないので、次の見回りにします`, tag: dec.tag, current: cur });
    say(`待っています: ${go.reason}`);
    await d.sleep(30000);
  }

  // 3. 写す(保管フォルダ・設定)。アプリが動いているときだけ、保管フォルダが分かる
  const status = d.readJson(p.status);
  const running = status?.pid && d.alive(status.pid);
  if (status?.vault && d.exists(status.vault)) {
    const to = path.join(cfg.backupRoot, "before-update", `${new Date(d.now()).toISOString().replace(/[:.]/g, "-")}-${cur}`);
    try {
      d.mkdir(to);
      d.copyTree(status.vault, path.join(to, "vault"));
      if (d.exists(cfg.userData)) d.copyTree(cfg.userData, path.join(to, "config"));
      say(`写しました: ${to}`);
    } catch (e) {
      return finish(d, cfg, state, { kind: "failed", reason: `入れ替えの前の写しを作れなかったので、やめました: ${e.message}`, tag: dec.tag });
    }
  } else say("保管フォルダの場所が分からない(アプリが動いていない)ので、写しは作りません");

  // 4. きれいに終わってもらう(未保存を書かせてから)。終わらなければ、入れ替えない(強制的には止めない)
  const env = running ? d.envOf(status.pid) : {};
  if (running) {
    say(`アプリ(${status.pid})に終わってもらいます`);
    d.kill(status.pid, "SIGTERM");
    for (let i = 0; i < 45 && d.alive(status.pid); i++) await d.sleep(1000);
    if (d.alive(status.pid)) return finish(d, cfg, state, { kind: "failed", reason: "アプリが 45 秒で終わらなかったので、入れ替えをやめました(強制的には止めません)", tag: dec.tag, current: cur });
  }

  // 5. 入れ替える → 起動 → 確かめる。だめなら戻す
  d.rm(p.old);
  d.rename(p.app, p.old);
  d.rename(p.next, p.app);
  say("入れ替えました。起動します");
  const t0 = d.now();
  const pid = d.launch(p.app, env);
  let verified = false;
  while ((d.now() - t0) / 1000 < cfg.verifySeconds) {
    await d.sleep(2000);
    const s = d.readJson(p.status);
    if (s && s.pid === pid && s.version === targetVersion) {
      verified = true;
      break;
    }
  }
  if (verified) {
    d.rm(p.old);
    // 独立した更新管理も、対応する検査済みソースがある場合だけ次回用に更新する。
    const nextUpdater = path.join(p.app, "tools/updater/updater.mjs");
    const managedUpdater = path.join(cfg.root, "updater/updater.mjs");
    try {
      if (d.exists(managedUpdater) && d.exists(nextUpdater)) {
        const source = d.readText(nextUpdater);
        if (source.includes('cmd === "update-dev"')) {
          d.writeText(managedUpdater + ".tmp", source);
          d.rename(managedUpdater + ".tmp", managedUpdater);
        }
      }
    } catch (e) { say(`更新管理の更新に失敗: ${e.message}`); }
    return finish(d, cfg, { ...state, channel: opts.dev ? "dev" : "stable", installedSha: dec.sha }, { kind: "updated", reason: `${cur} → ${dec.tag} に更新しました`, from: cur, to: dec.tag });
  }
  say("新しい版が立ち上がらなかったので、前の版へ戻します");
  try {
    d.kill(pid, "SIGTERM");
  } catch {
    /* もう無い */
  }
  await d.sleep(3000);
  d.rm(p.next + ".failed");
  d.rename(p.app, p.next + ".failed");
  d.rename(p.old, p.app);
  d.launch(p.app, env);
  return finish(d, cfg, state, { kind: "rolledback", reason: `${dec.tag} が ${cfg.verifySeconds} 秒で立ち上がらなかったので、${cur} に戻しました`, from: cur, to: dec.tag });
}

function fail(d, cfg, state, p, reason, tag) {
  d.rm(p.next);
  return finish(d, cfg, state, { kind: "failed", reason, tag });
}

// ---------- 設定・CLI ----------
export function loadConfig(file = path.join(os.homedir(), ".config/buresuto-updater/config.json")) {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* 無ければ初期値 */
  }
  return { ...DEFAULTS, ...user };
}

async function main(argv) {
  const [cmd = "status", ...rest] = argv;
  const cfg = loadConfig();
  const d = realDeps(cfg);
  if (cmd === "check") {
    const r = await check(d, cfg);
    console.log(JSON.stringify(r, null, 1));
  } else if (cmd === "update" || cmd === "update-dev") {
    // 手動更新と常駐更新の同時実行を防ぐ。flock は Debian/util-linux に含まれる。
    if (process.env.BURESUTO_UPDATE_LOCKED !== "1") {
      const dir = path.join(cfg.root, "updater");
      fs.mkdirSync(dir, { recursive: true });
      const child = spawnSync("flock", ["-n", "-E", "75", path.join(dir, "update.lock"), process.execPath, process.argv[1], cmd, ...rest], { stdio: "inherit", env: { ...process.env, BURESUTO_UPDATE_LOCKED: "1" } });
      if (child.status === 75) console.error("別の更新が実行中です");
      if (child.error) console.error(child.error.message);
      process.exitCode = child.status ?? 1;
      return;
    }
    const r = await update(d, cfg, { dev: cmd === "update-dev", stable: rest.includes("--stable"), dryRun: rest.includes("--dry-run"), now: rest.includes("--now") });
    console.log(JSON.stringify(r.last, null, 1));
    if (["failed", "error", "rolledback"].includes(r.last.kind)) process.exitCode = 1;
  } else if (cmd === "status") {
    console.log(JSON.stringify({ current: currentVersion(d, cfg), state: d.readJson(paths(cfg).state), app: d.readJson(paths(cfg).status) }, null, 1));
  } else if (cmd === "watch") {
    for (;;) {
      try {
        // 新しい updater を次の見回りから使い、手動更新と同じロックを通る。
        await new Promise(resolve => {
          const child = spawn(process.execPath, [process.argv[1], "update"], { stdio: "inherit" });
          child.once("error", resolve);
          child.once("exit", resolve);
        });
      } catch (e) {
        d.log(`エラー: ${e.message}`);
      }
      await d.sleep(cfg.checkEveryMinutes * 60000);
    }
  } else {
    console.log("使い方: updater.mjs check | update [--stable] [--dry-run] [--now] | update-dev [--dry-run] [--now] | status | watch");
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) void main(process.argv.slice(2));
