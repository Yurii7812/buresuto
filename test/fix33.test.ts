import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runAiTool, type AiHost } from "../src/core/aitools";
import { handleMcp } from "../src/core/mcp";
import { ROOT_ID } from "../src/core/types";
import { saveOriginalImage } from "../src/main/original-image";
import { openVault, tempDir } from "./helpers";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR8sAAAAASUVORK5CYII=", "base64");
const sha256 = createHash("sha256").update(png).digest("hex");
const url = "https://files.oaiusercontent.com/example?signature=test";
let dir: ReturnType<typeof tempDir>;
beforeEach(() => { dir = tempDir(); });
afterEach(() => dir.cleanup());

it("advertises ChatGPT's file input and saves original bytes only once per board, even for concurrent requests", async () => {
  const { v, io } = await openVault(dir.dir);
  const fetchFile = vi.fn(async () => new Response(png, { headers: { "content-length": String(png.length) } }));
  const host: AiHost = {
    v, size: () => ({ w: 240, h: 180 }),
    fetchImage: async () => { throw new Error("must use the original-file flow"); },
    fetchOriginalImage: (file) => saveOriginalImage(io, file, fetchFile),
  };
  const exec = (name: string, args: Record<string, unknown>) => runAiTool(host, name, args);
  const list = await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, exec, "test");
  expect(list).toMatchObject({ result: { tools: expect.arrayContaining([expect.objectContaining({
    name: "attach_original_image", _meta: { "openai/fileParams": ["image_file"] },
  })]) } });
  const board = v.create({ type: "group", group: ROOT_ID, title: "写真", x: 0, y: 0 });
  const args = { board_id: board.id, image_file: { download_url: url, file_id: "file_example", mime_type: "image/png" }, expected_bytes: png.length, expected_sha256: sha256 };
  const responses = await Promise.all([exec("attach_original_image", args), exec("attach_original_image", args)]);
  const [first, second] = responses.map((response) => {
    expect(response.isError, response.text).toBeFalsy();
    return JSON.parse(response.text);
  });
  expect(first).toMatchObject({ bytes: png.length, sha256 });
  expect(second.id).toBe(first.id);
  expect([first.reused, second.reused].sort()).toEqual([false, true]);
  expect(v.itemsOf(board.id)).toHaveLength(1);
  expect(v.findLine(board.id, first.id)).toBeTruthy();
  expect(await fs.readFile(io.assetPath(first.asset)!)).toEqual(png);
  expect(await fs.readdir(`${dir.dir}/assets`)).toHaveLength(1);
  expect(fetchFile).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: "error" }));
});

it("reports bad sources, interrupted or wrong files and leaves the board and assets empty", async () => {
  const { v, io } = await openVault(dir.dir);
  const fetchFile = vi.fn(async () => new Response(png));
  const host: AiHost = {
    v, size: () => ({ w: 240, h: 180 }),
    fetchImage: async () => { throw new Error("must use the original-file flow"); },
    fetchOriginalImage: (file) => saveOriginalImage(io, file, fetchFile),
  };
  const args = { board_id: ROOT_ID, image_file: { download_url: url, file_id: "file_example" } };
  const attach = (params: Record<string, unknown>) => runAiTool(host, "attach_original_image", params);
  expect(await attach({ board_id: ROOT_ID })).toMatchObject({ isError: true, text: expect.stringContaining("original file reference") });
  expect(await attach({ ...args, image_file: { ...args.image_file, download_url: "https://files.oaiusercontent.com.example.net/image" } })).toMatchObject({ isError: true });
  expect(fetchFile).not.toHaveBeenCalled();
  expect(await attach({ ...args, expected_sha256: "0".repeat(64) })).toMatchObject({ isError: true, text: expect.stringContaining("SHA-256") });
  expect(await attach({ ...args, expected_bytes: png.length - 1 })).toMatchObject({ isError: true, text: expect.stringContaining("size") });
  fetchFile.mockResolvedValueOnce(new Response(png, { headers: { "content-length": String(png.length + 1) } }));
  expect(await attach(args)).toMatchObject({ isError: true, text: expect.stringContaining("Content-Length") });
  fetchFile.mockResolvedValueOnce(new Response("<html>expired</html>"));
  expect(await attach(args)).toMatchObject({ isError: true, text: expect.stringContaining("PNG or JPEG") });
  expect(v.itemsOf(ROOT_ID)).toEqual([]);
  await expect(fs.access(`${dir.dir}/assets`)).rejects.toMatchObject({ code: "ENOENT" });
});
