import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";

export async function updateStatus(home: string, runningVersion: string | null): Promise<{ text: string }> {
  const read = async (file: string) => {
    try { return JSON.parse(await fs.readFile(file, "utf8")); }
    catch { return null; }
  };
  const cfg = await read(path.join(home, ".config/buresuto-updater/config.json"));
  const root = typeof cfg?.root === "string" && path.isAbsolute(cfg.root) ? cfg.root : path.join(home, ".local/share/buresuto");
  const state = await read(path.join(root, "updater/state.json"));
  const installed = await read(path.join(root, "src/package.json"));
  const last = state?.last;
  // 更新ログにはファイル名やコマンドの出力も含まれるため、公開する項目を限定する
  const safe = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value) ? value : undefined;
  const version = /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
  return { text: JSON.stringify({
    running_version: runningVersion,
    installed_version: safe(installed?.version, version),
    managed_install: !!installed && !existsSync(path.join(root, "src/.git")),
    last: last ? {
      kind: safe(last.kind, /^(skipped|error|waiting|none|dry-run|failed|updated|rolledback)$/),
      at: safe(last.at, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      current: safe(last.current, version),
      target: safe(last.to ?? last.tag, version),
    } : null,
  }) };
}
