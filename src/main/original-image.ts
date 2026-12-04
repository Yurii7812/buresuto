import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import type { OriginalImageInput, VerifiedImage } from "../core/aitools";
import { imageExt, MAX_IMAGE } from "./aiconnect";
import { ASSETS_DIR, atomicWrite, type FsVaultIO } from "./fsio";

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
type FetchFile = (url: string, init: RequestInit) => Promise<Response>;

function originalUrl(s: string): URL {
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("invalid ChatGPT file URL");
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".oaiusercontent.com") ||
      url.port || url.username || url.password || url.hash) {
    throw new Error("original file URL must use an OpenAI file host over HTTPS");
  }
  return url;
}

async function download(url: URL, fetchFile: FetchFile): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetchFile(url.href, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error("could not download the original file from ChatGPT");
  }
  if (response.status !== 200 || !response.body || response.headers.has("content-range")) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`ChatGPT did not return the complete original file (HTTP ${response.status})`);
  }
  const length = response.headers.get("content-length");
  const expectedLength = length && !response.headers.get("content-encoding") ? Number(length) : undefined;
  if (expectedLength !== undefined && expectedLength > MAX_IMAGE) {
    await response.body.cancel().catch(() => {});
    throw new Error("original image exceeds 15 MiB");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read().catch(() => { throw new Error("the original file download was interrupted"); });
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > MAX_IMAGE) throw new Error("original image exceeds 15 MiB");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (expectedLength !== undefined && bytes !== expectedLength) throw new Error("downloaded file size does not match Content-Length");
  return Buffer.concat(chunks, bytes);
}

export async function saveOriginalImage(io: FsVaultIO, input: OriginalImageInput, fetchFile: FetchFile): Promise<VerifiedImage> {
  const data = await download(originalUrl(input.downloadUrl), fetchFile);
  const ext = imageExt(data);
  if (ext !== ".png" && ext !== ".jpg") throw new Error("the original file must be PNG or JPEG");
  const mime = input.mimeType?.split(";")[0].trim().toLowerCase();
  if (mime && mime !== "application/octet-stream" && mime !== (ext === ".png" ? "image/png" : "image/jpeg")) {
    throw new Error("the original file does not match its declared image format");
  }
  const bytes = data.length;
  const sha256 = hash(data);
  if (input.expectedBytes !== undefined && bytes !== input.expectedBytes) throw new Error("the original file size does not match");
  if (input.expectedSha256 !== undefined && sha256 !== input.expectedSha256.toLowerCase()) throw new Error("the original file SHA-256 does not match");

  const rel = `${ASSETS_DIR}/original-${sha256}${ext}`;
  const file = io.assetPath(rel)!;
  const existing = await fs.readFile(file).catch(() => null);
  if (!existing?.equals(data)) await atomicWrite(file, data);
  const saved = await fs.readFile(file);
  if (saved.length !== bytes || hash(saved) !== sha256) throw new Error("could not verify the saved original image");
  return { rel, bytes, sha256 };
}
