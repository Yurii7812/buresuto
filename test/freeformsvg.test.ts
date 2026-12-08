import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_INSTRUCTIONS, AI_TOOLS, runAiTool, type AiHost } from "../src/core/aitools";
import { safeDiagramSvg } from "../src/core/freeformsvg";
import { ROOT_ID } from "../src/core/types";
import type { Vault } from "../src/core/vault";
import { openVault, tempDir } from "./helpers";

const example = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320"><defs><marker id="arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="#64748b"/></marker><linearGradient id="grad"><stop offset="0%" stop-color="#dbeafe"/><stop offset="100%" stop-color="#dcfce7"/></linearGradient></defs><rect x="10" y="10" width="620" height="300" rx="12" fill="url(#grad)"/><ellipse cx="230" cy="150" rx="120" ry="80" fill="#7db7ad" fill-opacity=".4"/><ellipse cx="400" cy="150" rx="120" ry="80" fill="#e7b46a" fill-opacity=".4"/><path d="M210 240 Q320 280 430 240" stroke="#64748b" fill="none" marker-end="url(#arr)"/><text x="320" y="45" font-size="24" text-anchor="middle" font-family="sans-serif">一つの理論 &amp; 実践</text><text x="230" y="150"><tspan x="190">自由自在</tspan></text></svg>';

describe("freeform SVG", () => {
  it("allows mixed shapes, curves, labels, internal arrowheads and gradients", () => {
    const d = safeDiagramSvg(example);
    expect(d).toMatchObject({ width: 640, height: 320 });
    expect(d.svg).toContain("一つの理論 &amp; 実践");
    expect(d.svg).toContain('marker-end="url(#arr)"');
    expect(d.svg).toContain("<ellipse");
    expect(d.svg).toContain('width="640"');
    expect(safeDiagramSvg(d.svg)).toEqual(d);
  });
  it("keeps the aspect ratio and caps raster dimensions", () => {
    expect(safeDiagramSvg('<svg viewBox="0 0 3200 1600"><rect width="3200" height="1600"/></svg>')).toMatchObject({ width: 1600, height: 800 });
  });
  it.each([
    '<script>alert(1)</script>',
    '<foreignObject/>',
    '<image href="https://example.org/x"/>',
    '<style>text{fill:red}</style>',
    '<rect onload="alert(1)"/>',
    '<rect style="fill:red"/>',
    '<rect fill="url(https://example.org/a)"/>',
    '<rect fill="&#117;rl(https://example.org/a)"/>',
    '<path marker-end="url(https://example.org/a)"/>',
    '<g xmlns="http://example.org"/>',
    '<use href="#x"/>',
    '<g><text>mismatch</g></text>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>',
    '<text>&unknown;</text>',
  ])("rejects unsupported or unsafe SVG: %s", (body) => {
    expect(() => safeDiagramSvg('<svg viewBox="0 0 640 320">' + body + '</svg>')).toThrow();
  });
  it.each(['<svg/>', '<svg viewBox="0 0 0 100"></svg>', '<svg viewBox="0 0 10000000 10000000"></svg>', '<svg viewBox="0 0 100 100"></svg><svg viewBox="0 0 100 100"></svg>'])("rejects invalid roots and dimensions", (svg) => {
    expect(() => safeDiagramSvg(svg)).toThrow();
  });
});

let t: ReturnType<typeof tempDir>;
let v: Vault;
beforeEach(async () => { t = tempDir(); ({ v } = await openVault(t.dir)); });
afterEach(() => t.cleanup());

describe("MCP add_svg_diagram", () => {
  const host = (): AiHost => ({
    v, size: () => ({ w: 240, h: 180 }),
    rasterize: vi.fn(async () => "data:image/jpeg;base64,/9j/"),
    fetchImage: vi.fn(async () => ({ rel: "assets/example.jpg", name: "example.jpg" })),
  });
  it("is discoverable and explained to all AI clients", () => {
    expect(AI_TOOLS.some(t => t.name === "add_svg_diagram")).toBe(true);
    expect(AI_INSTRUCTIONS).toContain("add_svg_diagram");
  });
  it("rasterizes locally, saves JPG and recoverable source, links and undoes", async () => {
    const h = host();
    const hub = v.create({ type: "text", title: "論点", group: ROOT_ID, x: 0, y: 0 });
    const r = await runAiTool(h, "add_svg_diagram", { board_id: ROOT_ID, title: "概念図", svg: example, link_to: hub.id });
    expect(r.isError).toBeUndefined();
    const data = JSON.parse(r.text);
    expect(data).toMatchObject({ format: "jpg", width: 640, height: 320, kind: "svg" });
    expect(h.rasterize).toHaveBeenCalledWith(expect.stringContaining("<ellipse"), 640, 320);
    expect(h.fetchImage).toHaveBeenCalledWith(expect.stringMatching(/^data:image\/jpeg;base64,/));
    expect(v.get(data.id)?.file).toBe("assets/example.jpg");
    expect(v.findLine(hub.id, data.id)).not.toBeNull();
    const read = await runAiTool(h, "read_item", { id: data.id });
    expect(JSON.parse(read.text).diagram.svg).toContain("一つの理論");
    v.undo();
    expect(v.get(data.id)).toBeFalsy();
  });
  it("does not rasterize or write invalid SVG", async () => {
    const h = host();
    const r = await runAiTool(h, "add_svg_diagram", { board_id: ROOT_ID, title: "bad", svg: '<svg viewBox="0 0 640 320"><script/></svg>' });
    expect(r.isError).toBe(true);
    expect(h.rasterize).not.toHaveBeenCalled();
    expect(h.fetchImage).not.toHaveBeenCalled();
  });
  it("does not silently substitute SVG when JPEG rendering is unavailable", async () => {
    const h = host();
    const r = await runAiTool({ ...h, rasterize: undefined }, "add_svg_diagram", { board_id: ROOT_ID, title: "図", svg: example });
    expect(r.isError).toBe(true);
    expect(h.fetchImage).not.toHaveBeenCalled();
  });
});
