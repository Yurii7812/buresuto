// バックアップ(2026-12-03 利用者「定期的に取るような仕組み」「影響を受けない場所に」)。
// 保管フォルダの外(いつもは ~/BURESUTO-backup/<フォルダの名前>-<短い印>/)に、時刻の名前のフォルダで丸ごと写す。
// - 変わっていないファイルは、前の写しへのハードリンク(場所をとらない。rsync --link-dest と同じ)。何も変わっていなければ写さない
// - 写している途中は「.partial」の名前で、終わってから名前を付ける(途中で止まっても半端な写しが残らない)
// - 残す数: 2 日以内は全部・30 日以内は 1 日 1 つ・1 年以内は 1 月に 1 つ
// AI や同期・アプリの失敗で中身が壊れても戻せるように。同じディスクなので、ディスクが壊れたときは場所を USB などに変える
import { createHash } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import * as path from "node:path";

const SKIP_DIRS = new Set([".git", "node_modules"]);

export interface BackupInfo {
  dir: string;
  count: number;
  last: string | null; // 最後の写しの名前(時刻)
}

/** その保管フォルダの写しを置くフォルダ */
export function backupDirFor(root: string, vault: string): string {
  const name = path.basename(path.resolve(vault)).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_") || "vault";
  const tag = createHash("sha1").update(path.resolve(vault)).digest("hex").slice(0, 6);
  return path.join(root, `${name}-${tag}`);
}

/** 時刻の名前(並べると古い順)。2026-12-03_0130 */
export function stampOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})$/;
function dateOf(s: string): Date | null {
  const m = STAMP_RE.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

async function list(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((n) => STAMP_RE.test(n)).sort();
  } catch {
    return [];
  }
}

/** 保管フォルダの中のファイル(相対の場所 → 大きさ・時刻) */
async function walk(root: string): Promise<Map<string, Stats>> {
  const out = new Map<string, Stats>();
  const go = async (rel: string) => {
    let ents: import("node:fs").Dirent[];
    try {
      ents = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await go(r);
      } else if (e.isFile() && !e.name.endsWith(".tmp") && !e.name.includes(".partial")) {
        try {
          out.set(r, await fs.stat(path.join(root, r)));
        } catch {
          /* 消えた */
        }
      }
    }
  };
  await go("");
  return out;
}

const same = (a: Stats, b: Stats | undefined) => !!b && a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2;

/** 1 回写す。写したら名前、何も変わっていなければ null */
export async function snapshot(vault: string, dest: string, now = new Date()): Promise<string | null> {
  const files = await walk(vault);
  if (!files.size) return null;
  await fs.mkdir(dest, { recursive: true });
  const prevName = (await list(dest)).pop();
  const prev = prevName ? path.join(dest, prevName) : null;
  const prevFiles = prev ? await walk(prev) : new Map<string, Stats>();
  // 画面の見た目の記録(.buresuto/ の今見ている場所など)だけが変わったときは、写さない(写すときは一緒に写す)
  const counts = (r: string) => !r.startsWith(".buresuto/");
  const keys = (m: Map<string, Stats>) => [...m.keys()].filter(counts);
  if (prev && keys(prevFiles).length === keys(files).length && [...files].filter(([r]) => counts(r)).every(([r, s]) => same(s, prevFiles.get(r)))) return null;
  let name = stampOf(now);
  if (prevName && name <= prevName) name = stampOf(new Date((dateOf(prevName)?.getTime() ?? now.getTime()) + 1000));
  const tmp = path.join(dest, name + ".partial");
  await fs.rm(tmp, { recursive: true, force: true });
  for (const [r, s] of files) {
    const to = path.join(tmp, r);
    await fs.mkdir(path.dirname(to), { recursive: true });
    if (prev && same(s, prevFiles.get(r))) {
      try {
        await fs.link(path.join(prev, r), to);
        continue;
      } catch {
        /* ハードリンクできない場所(FAT の USB など)は写す */
      }
    }
    try {
      await fs.copyFile(path.join(vault, r), to);
      await fs.utimes(to, s.atime, s.mtime);
    } catch {
      /* 写している間に消えた */
    }
  }
  await fs.rename(tmp, path.join(dest, name));
  return name;
}

/** 古い写しを間引く: 2 日以内は全部・30 日以内は 1 日 1 つ・365 日以内は 1 月に 1 つ(どれも、その日・月の一番新しい物) */
export function toPrune(names: string[], now = new Date()): string[] {
  const keep = new Set<string>();
  const day = new Set<string>(), month = new Set<string>();
  const t = now.getTime();
  for (const n of [...names].sort().reverse()) {
    const d = dateOf(n);
    if (!d) continue;
    const age = (t - d.getTime()) / 86400000;
    if (age <= 2) keep.add(n);
    else if (age <= 30) {
      const k = n.slice(0, 10);
      if (!day.has(k)) (day.add(k), keep.add(n));
    } else if (age <= 365) {
      const k = n.slice(0, 7);
      if (!month.has(k)) (month.add(k), keep.add(n));
    }
  }
  if (!keep.size && names.length) keep.add([...names].sort().pop()!); // 一番新しい物はいつも残す
  return names.filter((n) => !keep.has(n));
}

/** 写して、古い物を間引く */
export async function backupNow(vault: string, root: string, now = new Date()): Promise<{ made: string | null; info: BackupInfo }> {
  const dest = backupDirFor(root, vault);
  const made = await snapshot(vault, dest, now);
  for (const n of toPrune(await list(dest), now)) await fs.rm(path.join(dest, n), { recursive: true, force: true });
  return { made, info: await backupInfo(vault, root) };
}

export async function backupInfo(vault: string, root: string): Promise<BackupInfo> {
  const dir = backupDirFor(root, vault);
  const names = await list(dir);
  return { dir, count: names.length, last: names.pop() ?? null };
}
