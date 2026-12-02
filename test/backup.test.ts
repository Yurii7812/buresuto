// バックアップ(2026-12-03): 一時ディレクトリの中だけで
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupDirFor, backupNow, snapshot, stampOf, toPrune } from "../src/main/backup";
import { tempDir } from "./helpers";

let t: ReturnType<typeof tempDir>;
let vault = "", root = "";
beforeEach(() => {
  t = tempDir();
  vault = path.join(t.dir, "っっっｔ");
  root = path.join(t.dir, "BURESUTO-backup");
  mkdirSync(path.join(vault, "assets"), { recursive: true });
  mkdirSync(path.join(vault, ".buresuto"), { recursive: true });
  writeFileSync(path.join(vault, "root.md"), "---\nid: root\n---\n");
  writeFileSync(path.join(vault, "abc.md"), "a");
  writeFileSync(path.join(vault, "assets", "x.png"), Buffer.alloc(5000, 1));
  writeFileSync(path.join(vault, ".buresuto", "state.json"), "{}");
});
afterEach(() => t.cleanup());

describe("バックアップ", () => {
  it("保管フォルダの外に、時刻の名前で丸ごと写す。変わっていなければ写さない。変わらないファイルはハードリンク", async () => {
    const dest = backupDirFor(root, vault);
    expect(dest.startsWith(root)).toBe(true);
    expect(path.basename(dest)).toMatch(/^っっっｔ-[0-9a-f]{6}$/);
    const a = await snapshot(vault, dest, new Date(2026, 11, 3, 1, 0, 0));
    expect(a).toBe("2026-12-03_010000");
    expect(readFileSync(path.join(dest, a!, "abc.md"), "utf8")).toBe("a");
    expect(existsSync(path.join(dest, a!, ".buresuto", "state.json"))).toBe(true);
    expect(await snapshot(vault, dest, new Date(2026, 11, 3, 3, 0, 0))).toBeNull(); // 何も変わっていない
    writeFileSync(path.join(vault, "abc.md"), "b");
    utimesSync(path.join(vault, "abc.md"), new Date(), new Date(Date.now() + 5000));
    const b = await snapshot(vault, dest, new Date(2026, 11, 3, 5, 0, 0));
    expect(b).toBe("2026-12-03_050000");
    expect(readFileSync(path.join(dest, a!, "abc.md"), "utf8")).toBe("a"); // 前の写しはそのまま
    expect(readFileSync(path.join(dest, b!, "abc.md"), "utf8")).toBe("b");
    expect(statSync(path.join(dest, b!, "assets", "x.png")).ino).toBe(statSync(path.join(dest, a!, "assets", "x.png")).ino); // 同じ物はリンク
    expect(readdirSync(dest).some((n) => n.includes("partial"))).toBe(false);
  });

  it("間引き: 2 日以内は全部・30 日以内は 1 日 1 つ・1 年以内は 1 月に 1 つ", () => {
    const now = new Date(2026, 11, 3, 12, 0, 0);
    const at = (d: number, h = 0) => stampOf(new Date(now.getTime() - d * 86400000 + h * 3600000));
    const names = [at(0.1), at(0.5), at(1.5), at(5, 0), at(5, 2), at(10), at(40, 0), at(41, 0), at(70), at(400)];
    const gone = toPrune(names, now);
    expect(gone).toEqual(expect.arrayContaining([at(5, 0), at(400)]));
    expect(gone).not.toContain(at(5, 2));
    expect(gone).not.toContain(at(0.1));
    expect(gone).not.toContain(at(10));
    // 40 日前と 41 日前は同じ月なら 1 つだけ残る
    const m40 = at(40).slice(0, 7), m41 = at(41).slice(0, 7);
    if (m40 === m41) expect(gone.filter((n) => n === at(40) || n === at(41))).toHaveLength(1);
  });

  it("backupNow は写して間引き、最後の写しと数を返す", async () => {
    const r = await backupNow(vault, root, new Date());
    expect(r.made).toBeTruthy();
    expect(r.info.count).toBe(1);
    expect(r.info.last).toBe(r.made);
    const again = await backupNow(vault, root, new Date(Date.now() + 60000));
    expect(again.made).toBeNull();
    expect(again.info.count).toBe(1);
  });
});
