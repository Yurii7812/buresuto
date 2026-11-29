// 以前の名前で保存したボードの設定を引き継ぐ。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsVaultIO } from "../src/main/fsio";
import { tempDir } from "./helpers";

describe("前の名前のアプリの置き場所", () => {
  let cleanup = () => {};
  afterEach(() => cleanup());
  it.each([".bresuto", ".thinkdraw"])("%s/ を .buresuto/ にして、中身はそのまま読める", async (old) => {
    const t = tempDir();
    cleanup = t.cleanup;
    mkdirSync(path.join(t.dir, old));
    writeFileSync(path.join(t.dir, old, "record-kinds.json"), "[1]");
    const io = new FsVaultIO(t.dir);
    expect(existsSync(path.join(t.dir, old))).toBe(false);
    expect(readFileSync(path.join(t.dir, ".buresuto", "record-kinds.json"), "utf8")).toBe("[1]");
    expect(await io.readAppFile("record-kinds.json")).toBe("[1]");
  });
  it("もう .buresuto/ があれば何もしない", () => {
    const t = tempDir();
    cleanup = t.cleanup;
    mkdirSync(path.join(t.dir, ".thinkdraw"));
    mkdirSync(path.join(t.dir, ".buresuto"));
    new FsVaultIO(t.dir);
    expect(existsSync(path.join(t.dir, ".thinkdraw"))).toBe(true);
  });
});
