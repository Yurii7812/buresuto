// AI につなぐ(2026-12-03 利用者): 画面の側。main から来た道具の呼び出しを、今の Vault で動かす。設定の画面も
import { runAiTool, type AiHost } from "../core/aitools";
import { wrappedSize } from "../core/textwrap";
import type { Vault } from "../core/vault";
import type { Canvas } from "./canvas";
import { T } from "./strings";
import { api, h, toast } from "./ui";

type AiInfo = { on: boolean; fixed?: boolean; local: string | null; public: string | null; tunnelError?: string; starting?: boolean };

let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(s: string, px: number): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return s.length * px;
  const font = getComputedStyle(document.body).getPropertyValue("--font") || "sans-serif";
  measureCtx.font = `${px}px ${font}`;
  return measureCtx.measureText(s).width;
}

const DIAGRAM_FONT = `'Noto Sans CJK JP','Noto Sans JP','Hiragino Sans','Yu Gothic','Meiryo',sans-serif`;
let diagramCtx: CanvasRenderingContext2D | null = null;
/** 図解(add_diagram)の文字の幅。SVG と同じ書体で測る */
function diagramTextWidth(s: string, px: number, bold = false): number {
  diagramCtx ??= document.createElement("canvas").getContext("2d");
  if (!diagramCtx) return s.length * px;
  diagramCtx.font = `${bold ? "bold " : ""}${px}px ${DIAGRAM_FONT}`;
  // 太字・書体の違いで少しはみ出さないよう、少し余裕を持たせる
  return diagramCtx.measureText(s).width * 1.06;
}

/** 図解の SVG を、白地の JPG(2 倍の解像度)にする */
async function svgToJpeg(svg: string, width: number, height: number): Promise<string> {
  // blob: の URL は、画面の安全設定(CSP の img-src)で止められる。data: は許可されているので、こちらで読む(2026-12-09 実機で「SVG を描けなかった」)
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  const img = new Image();
  await new Promise<void>((ok, ng) => {
    img.onload = () => ok();
    img.onerror = () => ng(new Error("SVG を描けなかった"));
    img.src = url;
  });
  const scale = Math.min(2, 8000 / Math.max(width, height));
  const c = document.createElement("canvas");
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.92);
}

export class AiBridge {
  info: AiInfo = { on: false, local: null, public: null };
  private dialogRefresh: (() => void) | null = null;

  constructor(
    private vault: () => Vault,
    private canvas: () => Canvas | null,
  ) {}

  /** 起動時: 呼び出しを受ける。前につないでいたら、またつなぐ */
  async init(saved: { on: boolean; outside: boolean } | undefined): Promise<void> {
    api().onAiCall((c) => this.call(c.name, c.args));
    api().onAiInfo((i) => {
      this.info = i;
      this.dialogRefresh?.();
    });
    this.info = await api().aiInfo();
    if (saved?.on && !this.info.on) this.info = await api().aiStart(saved.outside);
  }

  private host(): AiHost {
    const v = this.vault();
    return {
      v,
      recentReview: {
        read: () => api().readApp("recent-items-review.txt"),
        write: (at) => api().writeApp("recent-items-review.txt", at),
      },
      size: (group, id) => {
        const c = this.canvas();
        const r = c && c.group === group ? c.rectOf(id) : undefined;
        if (r) return { w: r.w, h: r.h };
        const n = v.get(id);
        const pos = v.itemPos(group, id);
        if (!n) return { w: 120, h: 30 };
        if (n.file && /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(n.file)) {
          const w = pos?.w ?? 240;
          return { w, h: Math.round(w * 0.75) };
        }
        const lines = (n.title || " ").split("\n");
        const tw = Math.max(...lines.map((l) => textWidth(l, 15)));
        if (n.type === "group") return { w: Math.round(Math.max(120, tw + 48)), h: 44 };
        if (n.type === "note") return { w: Math.round(Math.min(260, tw + 30)), h: 64 };
        return wrappedSize(n.title, (l) => textWidth(l, 15));
      },
      labelSize: (label, size) => ({ w: textWidth(label, size) + 14, h: size * 1.2 + 6 }),
      fetchImage: (url) => api().aiFetchImage(url),
      fetchOriginalImage: (file) => api().aiFetchOriginalImage(file),
      textWidth: (s, px) => diagramTextWidth(s, px),
      rasterize: svgToJpeg,
    };
  }

  private async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
    const r = await runAiTool(this.host(), name, args);
    if (r.changed) toast(T.aiDid(r.changed), 3500);
    return r;
  }

  // ---------- 設定の画面 ----------
  showDialog(): void {
    const body = h("div", { class: "ai-body" });
    const outside = h("input", { type: "checkbox" }) as HTMLInputElement;
    outside.checked = true;
    const toggle = h("button", { class: "btn primary" });
    const row = (label: string, v: string | null, help?: string) => {
      const inp = h("input", { class: "share-invite", value: v ?? "", readonly: "" }) as HTMLInputElement;
      const copy = h("button", { class: "btn", text: T.copyShort });
      copy.addEventListener("click", () => void navigator.clipboard.writeText(inp.value).then(() => toast(T.aiCopied)));
      return h("div", { class: "share-row" }, h("div", { class: "share-label", text: label }), h("div", { class: "share-line" }, inp, copy), help ? h("div", { class: "muted small", text: help }) : "");
    };
    const refresh = () => {
      const i = this.info;
      toggle.textContent = i.on ? T.aiOff : T.aiOn;
      const parts: (HTMLElement | string)[] = [h("p", { class: i.on ? "ai-state on" : "ai-state", text: i.on ? T.aiStateOn : T.aiStateOff })];
      if (i.on) {
        if (i.starting) parts.push(h("p", { class: "muted small", text: T.aiStarting }));
        else if (i.public) parts.push(row(T.aiPublic, i.public, i.fixed ? T.aiPublicFixedHelp : T.aiPublicHelp));
        else if (i.tunnelError) parts.push(h("p", { class: "muted small", text: T.aiNoPublic(i.tunnelError) }));
        if (i.local) {
          parts.push(row(T.aiLocal, i.local));
          parts.push(row(T.aiLocalCmd, `claude mcp add --transport http buresuto ${i.local}`));
        }
        // スマホの受け口(修正25)。スマホのアプリに入れる
        const phoneBox = h("div");
        parts.push(phoneBox);
        void api().phoneLink().then((u) => u && phoneBox.replaceChildren(row(T.aiPhoneLink, u, T.aiPhoneLinkHelp)));
        parts.push(h("p", { class: "small ai-warn", text: T.aiWarn }));
      }
      parts.push(ngBox);
      body.replaceChildren(...parts);
    };
    // URL を変わらないようにする(ngrok。2026-12-03 利用者「url固定したい」)
    const ngBox = h("div", { class: "ai-ngrok" });
    const drawNg = async () => {
      const cur = await api().aiNgrok();
      if (cur) {
        const off = h("button", { class: "btn", text: T.aiNgrokOff });
        off.addEventListener("click", async () => {
          this.info = await api().aiSetNgrok(null);
          await drawNg();
          refresh();
        });
        ngBox.replaceChildren(h("div", { class: "share-label", text: T.aiNgrokTitle }), h("p", { class: "small", text: T.aiNgrokUsing(cur.domain) }), off);
        return;
      }
      const tok = h("input", { class: "share-invite", type: "password", placeholder: "Authtoken", autocomplete: "off" }) as HTMLInputElement;
      const dom = h("input", { class: "share-invite", placeholder: "〜.ngrok-free.app", autocomplete: "off" }) as HTMLInputElement;
      const save = h("button", { class: "btn primary", text: T.aiNgrokSave });
      save.addEventListener("click", async () => {
        if (!tok.value.trim() || !dom.value.trim()) return void toast(T.aiNgrokNeed);
        save.disabled = true;
        this.info = { ...this.info, starting: this.info.on };
        refresh();
        try {
          this.info = await api().aiSetNgrok({ authtoken: tok.value, domain: dom.value });
        } catch (e) {
          toast((e as Error).message);
        }
        await drawNg();
        refresh();
      });
      ngBox.replaceChildren(
        h("div", { class: "share-label", text: T.aiNgrokTitle }),
        h("p", { class: "muted small", text: T.aiNgrokHelp }),
        h("div", { class: "share-line" }, tok),
        h("div", { class: "share-line" }, dom, save),
      );
    };
    void drawNg();
    toggle.addEventListener("click", async () => {
      toggle.disabled = true;
      try {
        if (this.info.on) this.info = await api().aiStop();
        else {
          this.info = { on: true, local: null, public: null, starting: outside.checked };
          refresh();
          this.info = await api().aiStart(outside.checked);
        }
      } catch (e) {
        toast((e as Error).message);
      }
      toggle.disabled = false;
      refresh();
    });
    const ok = h("button", { class: "btn", text: "OK" });
    const box = h(
      "div",
      { class: "modal share-modal ai-modal" },
      h("div", { class: "modal-title", text: T.aiTitle }),
      h("p", { class: "muted small", text: T.aiHelp }),
      h("label", { class: "ai-outside" }, outside, " " + T.aiOutside),
      body,
      h("div", { class: "modal-actions" }, toggle, ok),
    );
    const back = h("div", { class: "backdrop" }, box);
    const close = () => ((this.dialogRefresh = null), back.remove());
    ok.addEventListener("click", close);
    back.addEventListener("mousedown", (e) => e.target === back && close());
    this.dialogRefresh = refresh;
    refresh();
    document.body.append(back);
  }
}
