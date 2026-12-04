// 画面(renderer)に渡す、限られた API
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { OriginalImageInput, VerifiedImage } from "../core/aitools";

type AiInfoView = { on: boolean; fixed?: boolean; local: string | null; public: string | null; tunnelError?: string; starting?: boolean };

const api = {
  getConfig: () => ipcRenderer.invoke("config:get"),
  setConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke("config:set", patch),
  initialVault: (): Promise<string | null> => ipcRenderer.invoke("vault:initial"),
  chooseVault: (): Promise<string | null> => ipcRenderer.invoke("vault:choose"),
  readAll: (): Promise<{ name: string; content: string }[]> => ipcRenderer.invoke("vault:readAll"),
  watch: () => ipcRenderer.invoke("vault:watch"),
  write: (name: string, content: string) => ipcRenderer.invoke("vault:write", name, content),
  trash: (name: string, content: string) => ipcRenderer.invoke("vault:trash", name, content),
  readApp: (name: string): Promise<string | null> => ipcRenderer.invoke("vault:readApp", name),
  writeApp: (name: string, content: string) => ipcRenderer.invoke("vault:writeApp", name, content),
  saveAsset: (ext: string, data: Uint8Array): Promise<string> => ipcRenderer.invoke("vault:saveAsset", ext, data),
  saveAttachment: (name: string, data: Uint8Array): Promise<string> => ipcRenderer.invoke("vault:saveAttachment", name, data),
  bookletRead: (kind: string): Promise<Uint8Array> => ipcRenderer.invoke("booklet:read", kind),
  bookletVolumes: (): Promise<Record<"full" | "upright", { pages: number; vols: { n: number; from: number; to: number; pages: number; sheets: number }[] }>> => ipcRenderer.invoke("booklet:volumes"),
  deckImage: (deck: string, file: string): Promise<Uint8Array | null> => ipcRenderer.invoke("deck:image", deck, file),
  readAsset: (rel: string): Promise<Uint8Array | null> => ipcRenderer.invoke("asset:read", rel),
  openAsset: (rel: string): Promise<string> => ipcRenderer.invoke("asset:open", rel),
  urlTitle: (url: string): Promise<string | null> => ipcRenderer.invoke("url:title", url),
  exportSave: (name: string, label: string, exts: string[], data: string | Uint8Array): Promise<string | null> =>
    ipcRenderer.invoke("export:save", name, label, exts, data),
  openExternal: (url: string) => ipcRenderer.invoke("shell:open", url),
  /** 窓の中の、その四角(CSS の px)を写した PNG(書き出しを画面と同じ見た目にする。2026-11-27) */
  phoneDevices: (): Promise<{ serial: string; state: string }[]> => ipcRenderer.invoke("phone:devices"),
  phoneInstall: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke("phone:install"),
  phonePull: (): Promise<{ ok: true; files: { name: string; data: Uint8Array }[] } | { ok: false; message: string }> => ipcRenderer.invoke("phone:pull"),
  phoneMark: (names: string[]): Promise<boolean> => ipcRenderer.invoke("phone:mark", names),
  phoneKinds: (kinds: string[]): Promise<boolean> => ipcRenderer.invoke("phone:kinds", kinds),
  phoneTasksDone: (ids: string[]): Promise<boolean> => ipcRenderer.invoke("phone:tasksDone", ids),
  phoneSavePapers: (list: { name: string; data: Uint8Array }[]): Promise<string[]> => ipcRenderer.invoke("phone:savePapers", list),
  // バックアップ(2026-12-03)
  backupInfo: (): Promise<{ dir: string; count: number; last: string | null } | null> => ipcRenderer.invoke("backup:info"),
  backupNow: (): Promise<{ dir: string; count: number; last: string | null }> => ipcRenderer.invoke("backup:now"),
  backupOpen: () => ipcRenderer.invoke("backup:open"),
  backupChoose: (): Promise<{ dir: string; count: number; last: string | null } | null> => ipcRenderer.invoke("backup:choose"),
  // AI につなぐ(2026-12-03)
  aiStart: (outside: boolean): Promise<AiInfoView> => ipcRenderer.invoke("ai:start", outside),
  aiStop: (): Promise<AiInfoView> => ipcRenderer.invoke("ai:stop"),
  aiInfo: (): Promise<AiInfoView> => ipcRenderer.invoke("ai:info"),
  aiSetNgrok: (ng: { authtoken: string; domain: string } | null): Promise<AiInfoView> => ipcRenderer.invoke("ai:setNgrok", ng),
  aiNgrok: (): Promise<{ domain: string } | null> => ipcRenderer.invoke("ai:ngrok"),
  phoneLink: (): Promise<string | null> => ipcRenderer.invoke("phone:link"),
  aiFetchImage: (url: string): Promise<{ rel: string; name: string }> => ipcRenderer.invoke("ai:fetchImage", url),
  aiFetchOriginalImage: (file: OriginalImageInput): Promise<VerifiedImage> => ipcRenderer.invoke("ai:fetchOriginalImage", file),
  onAiInfo: (fn: (i: AiInfoView) => void) => ipcRenderer.on("ai:info", (_e, i) => fn(i)),
  onAiCall: (fn: (c: { id: number; name: string; args: Record<string, unknown> }) => Promise<{ text: string; isError?: boolean }>) =>
    ipcRenderer.on("ai:call", async (_e, c) => {
      let r: { text: string; isError?: boolean };
      try {
        r = await fn(c);
      } catch (e) {
        r = { text: (e as Error).message, isError: true };
      }
      ipcRenderer.send("ai:result", { id: c.id, ...r });
    }),
  shareStart: (title: string, initial?: unknown) => ipcRenderer.invoke("share:start", title, initial),
  shareStop: () => ipcRenderer.invoke("share:stop"),
  shareInfo: () => ipcRenderer.invoke("share:info"),
  capture: (r: { x: number; y: number; width: number; height: number }): Promise<Uint8Array> => ipcRenderer.invoke("win:capture", r),
  // 紙PKM
  paperIndex: () => ipcRenderer.invoke("paper:index"),
  paperStage: (files: string[]) => ipcRenderer.invoke("paper:stage", files),
  paperCommit: (batch: string, decisions: { key: string; fz: string | null; include: boolean }[]) => ipcRenderer.invoke("paper:commit", batch, decisions),
  paperDiscard: (batch: string) => ipcRenderer.invoke("paper:discard", batch),
  paperSetFz: (pid: string, fz: string | null) => ipcRenderer.invoke("paper:setFz", pid, fz),
  paperRemove: (pid: string) => ipcRenderer.invoke("paper:remove", pid),
  paperOcrSettings: () => ipcRenderer.invoke("paper:ocrSettings"),
  paperSetOcrSettings: (s: Record<string, unknown>) => ipcRenderer.invoke("paper:setOcrSettings", s),
  paperPickFiles: (): Promise<string[]> => ipcRenderer.invoke("paper:pickFiles"),
  paperExport: (): Promise<{ dir: string; n: number } | null> => ipcRenderer.invoke("paper:export"),
  onPaperProgress: (fn: (p: { batch: string; phase: string; done: number; total: number; message?: string }) => void) =>
    ipcRenderer.on("paper:progress", (_e, p) => fn(p)),
  /** 落としたファイルの、ディスク上の場所 */
  pathOf: (f: File): string => webUtils.getPathForFile(f),
  onChanged: (fn: (e: { name: string; content: string | null }) => void) =>
    ipcRenderer.on("vault:changed", (_e, arg) => fn(arg)),
  /** 更新管理(tools/updater)が残した結果。開いたときに 1 回(2026-12-03 修正22) */
  onUpdateResult: (fn: (r: { kind: string; reason?: string; from?: string; to?: string }) => void) => ipcRenderer.on("update:result", (_e, r) => fn(r)),
  onFlush: (fn: () => Promise<void>) =>
    ipcRenderer.on("app:flush", async () => {
      try {
        await fn();
      } finally {
        ipcRenderer.send("app:flushed");
      }
    }),
};

contextBridge.exposeInMainWorld("buresuto", api);
export type BuresutoApi = typeof api;
