// 画面全体: 上部バー・キャンバス・右の欄(詳細|グラフ)・ペン・履歴・状態の保存・自動保存
import { NEW_LINK_KINDS, noteKind, ROOT_ID } from "../core/types";
import { kindPreview } from "./edgeshape";
import { Vault } from "../core/vault";
import { anchorIn, parseMarkdown, serializeMarkdown } from "./mdschema";
import type { PassageClip } from "./clip";
import { isImageFile, Canvas, groupPrefs, PRESET_COLORS, refClipboard, type PenState, type View } from "./canvas";
import { BodyPopup } from "./editor";
import type { GraphMode } from "./graph";
import { DEFAULT_IMAGE, exportGroup, type ExportKind, type ImageOpts } from "./exporter";
import { cleanKind, dayGroupTitle, parseRecordTitle } from "../core/records";
import { attentionItems, attentionOf, ensureAttention, previousAttentionDay, setAttention } from "../core/attention";
import { allTags } from "../core/tags";
import { CUSTOM_FILE, parseCustomSets, setCustomPromptSets, type CustomPromptSet } from "../decks/prompts";
import { adjacentDays, dayGroups, findDayGroup, findRecordNote, isDayGroup, KINDS_FILE, parseKinds, RecordsView, type RecordEntry, type RecordKind } from "./records";
import { showGroupTree } from "./grouptree";
import type { Rect } from "../core/placement";
import { openPicker } from "./picker";
import { SidePanel, type SideTab } from "./side";
import { languageOfBrowser, localizedShortcuts, PT, setLanguage, T } from "./strings";
import { PaperView } from "./paperview";
import { paperStore } from "./paperstore";
import { cardTip, closeDrawMenu, DEFAULT_CONFIG, drawLabel, drawMenuOpen, openDrawMenu, runDraw, type DrawConfig, type DrawKind } from "./tarot";
import { AiBridge } from "./ai";
import { api, askText, closeMenu, h, menuOpen, showMenu, svg, toast, type MenuItem } from "./ui";
import { parseInvite, SharedClient, type Me } from "./shared";
import { PhoneSync } from "./phonesync";
import { authorOf, boardOf, type BoardState } from "../core/session";
import { toJsonCanvas, toOutlineText } from "../core/share";
import { parseNode } from "../core/frontmatter";
import type { TDNode } from "../core/types";
import { ensureDayBranches } from "../core/dayboard";
import { TaskPanel } from "./tasks";

type Theme = "system" | "light" | "dark";
interface AppState {
  views: Record<string, View>;
  graphOpen: boolean; // 右の欄を手で開いているか(名前は前の版のまま)。カードを選んで自動で開いた分は含めない
  graphMode: GraphMode;
  sideTab: SideTab;
  lastGroup: string;
  peekGroup?: string | null; // 横に開いているグループ
  recordKind?: string | null; // (前の版)記録一覧の種類の絞り込み
  recordMarker?: string | null; // 時系列記録のマーカーの絞り込み
  splitRatio?: number; // 画面を分けたときの左の幅の割合
  surround?: boolean; // 左の画面で「まわり」を出しているか
  islandScope?: number | null; // 島の範囲(0・1・2・全部 = null)
  tabs?: TabState[]; // タブ(2026-11-24)。1 つのときも覚える
  activeTab?: number;
  rtabs?: TabState[]; // 右側のタブ(2026-11-26 修正14)
  ractive?: number;
}
/** タブ 1 枚: 開いているグループと、そのタブの戻る・進む */
interface TabState {
  group: string;
  back: Loc[];
  fwd: Loc[];
  /** ノートのタブ(2026-11-26 修正14)。group はその下のボード */
  note?: string;
}
type Side = "left" | "right";
/** 履歴の 1 つ(2026-11-24 統合仕様 1): グループ・見ていた場所と倍率・選んでいた物。前の版はグループの ID だけ */
interface Loc {
  g: string;
  v?: View;
  sel?: string[];
}
function toLoc(x: unknown): Loc | null {
  if (typeof x === "string") return { g: x };
  if (x && typeof x === "object" && typeof (x as Loc).g === "string") return x as Loc;
  return null;
}
interface Config {
  theme?: Theme;
  draw?: Partial<DrawConfig>;
  pen?: Partial<PenState>;
  /** 線の種類ごとのいつもの色(2026-11-24) */
  edgeColors?: Record<string, number>;
  /** 画像の書き出しの画質(2026-11-25) */
  image?: Partial<ImageOpts>;
  /** 束ねたときに題にする文字の背景の色(0 = しない。無ければ赤 = 1。2026-11-26 修正13) */
  groupTitleFill?: number;
  /** AI につなぐ(2026-12-03) */
  aiConnect?: { on: boolean; outside: boolean };
}
/** 線の種類のいつもの色の初期値(2026-11-25 利用者の設定から): 矢印 6・点線 4・両矢印 1・部分と全体 5・通常の線は色なし */
const DEFAULT_EDGE_COLORS: Record<string, number> = { arrow: 6, dashed: 4, double: 1, part: 5 };
const STATE_FILE = "state.json";
const HISTORY_MAX = 50; // 戻る・進むで覚える数
const HISTORY_MENU = 12; // 右クリックの一覧に出す数
/** 履歴に足す。直前と同じ場所なら足さない。古いものから捨てる */
function pushHist(stack: Loc[], loc: Loc): void {
  const top = stack[stack.length - 1];
  if (top && top.g === loc.g && JSON.stringify(top.v) === JSON.stringify(loc.v)) return;
  stack.push(loc);
  if (stack.length > HISTORY_MAX) stack.splice(0, stack.length - HISTORY_MAX);
}

/** 右上のボタンの絵(線だけの小さな SVG) */
const TOP_ICONS: Record<string, string> = {
  attach: '<path d="M20 11.5 12.5 19a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 16.7a1.7 1.7 0 0 1-2.4-2.4L14.5 7.6"/>',
  pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  paper: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4M10 11h6M10 15h6M4 6v15h12"/>',
  records: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  tasks: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
  beside: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>',
  surround: '<circle cx="12" cy="12" r="2.5"/><circle cx="5" cy="6" r="1.5"/><circle cx="19" cy="7" r="1.5"/><circle cx="6" cy="19" r="1.5"/><path d="M10 11 6 7M14 11l4-3M10.5 14 7 18"/>',
  whole: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  export: '<path d="M12 4v11M8 8l4-4 4 4"/><path d="M5 14v6h14v-6"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  share: '<circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M3 19c.6-3 2.6-5 5-5s4.4 2 5 5M13.5 18c.4-2.2 1.8-3.6 3.5-3.6s3.1 1.4 3.5 3.6"/>',
  draw: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="m12 8 1.2 2.6 2.8.4-2 2 .5 2.8-2.5-1.4-2.5 1.4.5-2.8-2-2 2.8-.4z"/>',
};

let paperHooked = false;

class App {
  vault!: Vault;
  canvas!: Canvas;
  /** 横に開いている、もう 1 枚のキャンバス(見ながら書く・右から左へドラッグで引用) */
  peek: Canvas | null = null;
  private peekWrap: HTMLElement | null = null;
  records: RecordsView | null = null;
  /** タスクの画面(修正25) */
  tasks = new TaskPanel({
    vault: () => this.vault,
    reveal: (g, id) => {
      this.openGroup(g);
      this.canvas.renderNow();
      this.canvas.centerOn(id);
      this.canvas.setSelection([id]);
    },
  });
  paper: PaperView | null = null;
  /** 紙PKM の画面が出ているか(閉じても取り込みの途中は残すので、画面は消さずに外すだけ) */
  paperOpen = false;
  private kinds: RecordKind[] = [];
  private customSets: CustomPromptSet[] = [];
  private leftPane!: HTMLElement;
  private leftTitle!: HTMLElement;
  private splitBar: HTMLElement | null = null;
  /** 全体の画面(見るだけ)。分割の右側か、全画面 */
  whole: Canvas | null = null;
  private wholeWrap: HTMLElement | null = null;
  private peekTitle: HTMLElement | null = null;
  side!: SidePanel;
  popup: BodyPopup | null = null;
  /** 分割の右側で開いているノート(2026-11-26 修正14。左右に 1 つずつ開ける) */
  popupR: BodyPopup | null = null;
  private sideAuto = false; // カードを選んで自動で開いている間だけ true(保存しない)
  private sidePrevTab: SideTab | null = null; // 自動で開く前の欄(自動で閉じるとき、これに戻す)
  state: AppState = { views: {}, graphOpen: false, graphMode: "local", sideTab: "map", lastGroup: ROOT_ID };
  config: Config = {};
  /** 上のバーの「バックリンク」を押したのと同じ(Ctrl+Shift+B) */
  private toggleBacklinks: () => void = () => {};
  draw: DrawConfig = { ...DEFAULT_CONFIG };
  dir = "";
  private tabs: TabState[] = [];
  private activeTab = 0;
  private rtabs: TabState[] = [];
  private peekNew = false;
  private ractive = 0;
  /** 左右の画面のタブの列(分けたときだけ使う) */
  private lStrip!: HTMLElement;
  private rStrip: HTMLElement | null = null;
  /** popup / popupR がノートのタブか(小さなポップアップではないか) */
  private popupTab: Record<Side, boolean> = { left: false, right: false };
  private tabBar!: HTMLElement;
  private backStack: Loc[] = [];
  private fwdStack: Loc[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private stateTimer: ReturnType<typeof setTimeout> | undefined;
  private sideTimer: ReturnType<typeof setTimeout> | undefined;
  private titleEl!: HTMLElement;
  private titleBox!: HTMLElement;
  private renameBtn!: HTMLElement;
  private upBtn!: HTMLButtonElement;
  private btnBack!: HTMLButtonElement;
  private btnFwd!: HTMLButtonElement;
  private dayNav!: HTMLElement;
  private dayButtons!: [HTMLButtonElement, HTMLButtonElement];
  private dayTargets: [string | null, string | null] = [null, null];
  private btnDraw!: HTMLButtonElement;
  private btnPen!: HTMLButtonElement;
  private backlinksMode = false;
  private penBar!: HTMLElement;
  private main!: HTMLElement;

  async boot(): Promise<void> {
    setLanguage(languageOfBrowser());
    this.config = (await api().getConfig()) ?? {};
    // 線の種類のいつもの色の初期値(利用者が決めた色。2026-11-25 修正11)。設定で変えたらそちら
    if (!this.config.edgeColors) this.config.edgeColors = { ...DEFAULT_EDGE_COLORS };
    groupPrefs.titleFill = this.config.groupTitleFill ?? 1;
    this.draw = { ...DEFAULT_CONFIG, ...(this.config.draw ?? {}) };
    this.applyTheme();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.applyTheme());
    const dir = await api().initialVault();
    if (dir) await this.start(dir);
    else this.welcome();
  }

  // ---------- テーマ ----------
  private applyTheme(): void {
    const t = this.config.theme ?? "system";
    const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }
  private setTheme(t: Theme): void {
    this.config.theme = t;
    api().setConfig({ theme: t });
    this.applyTheme();
  }

  // ---------- 最初の画面(SPEC 12 章で未決。いまはフォルダを選ぶだけ) ----------
  private welcome(): void {
    const b = h("button", { class: "btn primary big", text: T.openFolder });
    b.addEventListener("click", async () => {
      const d = await api().chooseVault();
      if (d) {
        document.body.replaceChildren();
        await this.start(d);
      }
    });
    document.body.replaceChildren(
      h("div", { class: "welcome" }, h("h1", { text: T.appName }), h("p", { text: T.welcomeTitle }), h("p", { class: "muted", text: T.welcomeBody }), b),
    );
  }

  private async start(dir: string): Promise<void> {
    this.dir = dir;
    const files = await api().readAll();
    this.vault = new Vault({ write: (n, c) => api().write(n, c), trash: (n, c) => api().trash(n, c) });
    this.vault.load(files);
    void paperStore.load();
    this.phone.startAuto(); // スマホを USB でつなぐと、自動で取り込む
    if (!paperHooked) {
      paperHooked = true;
      api().onPaperProgress((p) => this.paper?.onProgress(p));
      // 紙のページの ID を直したら、キャンバスの「紙」ノードの名前も変わる
      paperStore.on(() => {
        this.canvas?.requestRender();
        this.peek?.requestRender();
      });
    }
    try {
      const st = JSON.parse((await api().readApp(STATE_FILE)) ?? "{}");
      if (st.graphMode !== "local" && st.graphMode !== "groups") delete st.graphMode;
      this.state = { ...this.state, ...st };
    } catch {
      /* 壊れていたら初期値 */
    }
    this.kinds = parseKinds(await api().readApp(KINDS_FILE));
    this.customSets = parseCustomSets(await api().readApp(CUSTOM_FILE));
    setCustomPromptSets(this.customSets);
    this.buildUi();
    if (this.vault.broken.length) toast(T.brokenFiles(this.vault.broken.length), 5000);
    this.vault.onChange((ids) => this.onVaultChange(ids));
    api().onChanged(({ name, content }) => {
      if (this.vault.applyExternal(name, content)) toast(T.externalChange);
    });
    api().onFlush(() => this.flushAll());
    // 更新管理(tools/updater)が残した結果を、開いたときに 1 回知らせる(2026-12-03 修正22)
    api().onUpdateResult((r) => toast(r.kind === "updated" ? T.updDone(r.to ?? "") : r.kind === "rolledback" ? T.updRolledBack(r.to ?? "", r.from ?? "") : T.updFailed(r.reason ?? ""), 9000));
    await api().watch();
    void this.ai.init(this.config.aiConnect).catch((e) => toast((e as Error).message));
    const isGroup = (id: string) => this.vault.get(id)?.type === "group";
    const locs = (a: unknown[] | undefined) => (a ?? []).map(toLoc).filter((l): l is Loc => !!l && isGroup(l.g));
    const isNote = (id: string | undefined) => !!id && this.vault.get(id)?.type === "note";
    const restore = (a: TabState[] | undefined) => (a ?? []).filter((t) => t && isGroup(t.group)).map((t) => ({ group: t.group, back: locs(t.back), fwd: locs(t.fwd), ...(isNote(t.note) ? { note: t.note } : {}) }));
    this.tabs = restore(this.state.tabs);
    if (!this.tabs.length) this.tabs = [{ group: isGroup(this.state.lastGroup) ? this.state.lastGroup : ROOT_ID, back: [], fwd: [] }];
    this.activeTab = Math.min(Math.max(0, this.state.activeTab ?? 0), this.tabs.length - 1);
    this.backStack = [...this.tabs[this.activeTab].back];
    this.fwdStack = [...this.tabs[this.activeTab].fwd];
    const g = this.tabs[this.activeTab].group;
    this.canvas.show(g, this.state.views[g] ?? null);
    // 「まわり」は 2026-11-27 にバックリンクへ置き換え(押したときだけ出す。覚えない)
    // 右のタブ(2026-11-26 修正14)。前の版の「横のグループ」も右のタブにする
    const rt = restore(this.state.rtabs);
    const pg = this.state.peekGroup;
    if (!rt.length && pg && isGroup(pg)) rt.push({ group: pg, back: [], fwd: [] });
    if (rt.length) {
      this.ensureRight();
      this.rtabs = rt;
      this.loadRTab(Math.min(Math.max(0, this.state.ractive ?? 0), rt.length - 1));
    }
    if (this.tabs[this.activeTab].note) this.loadTab(this.activeTab);
    this.updateBar();
    this.scheduleFlush(); // 根を作ったとき・迷子を根に入れたときに書く
  }

  private buildUi(): void {
    // 右上のボタンは絵だけ(名前はホバーの説明。2026-11-23 利用者「文字はなるべく無くていい」)
    const btn = (cls: string, title: string, fn: () => void, text = "", icon = "") => {
      const b = h("button", { class: "tbtn " + cls + (icon ? " has-ico" : ""), title, "aria-label": title });
      if (icon) {
        const ico = svg("svg", { viewBox: "0 0 24 24", width: 18, height: 18, "aria-hidden": "true", class: "tb-ico" });
        ico.innerHTML = TOP_ICONS[icon] ?? "";
        b.append(ico);
      } else if (text) b.append(h("span", { class: "tb-text", text }));
      if (icon && text) b.dataset.label = text;
      b.addEventListener("click", fn);
      return b;
    };
    this.btnBack = btn("i-back", T.back + " (Ctrl+[)", () => this.back());
    this.btnFwd = btn("i-fwd", T.forward + " (Ctrl+])", () => this.forward());
    // 右クリックで一覧(2026-11-23 利用者の希望): ← は戻れる先、→ は進める先
    this.btnBack.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.historyMenu(this.btnBack, "back");
    });
    this.btnFwd.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.historyMenu(this.btnFwd, "fwd");
    });
    this.titleEl = h("button", { class: "group-title" });
    // 題を押すと上のグループの一覧(本文はノートだけなので、グループの本文は開かない)
    this.titleEl.addEventListener("click", () => this.ancestorMenu(this.titleEl));
    // 横の鉛筆で名前を変える(2026-11-24 統合仕様 10)。題を押すと上のグループの一覧なのはそのまま
    this.renameBtn = h("button", { class: "tbtn title-edit", title: T.groupRename, "aria-label": T.groupRename });
    this.renameBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/></svg>';
    this.renameBtn.addEventListener("click", () => this.editTitle());

    // 上のグループへ(← → の右隣。2026-11-23 利用者の希望)。所属先が 1 つならすぐ上がり、複数なら選ぶ
    this.upBtn = h("button", { class: "tbtn group-up", title: T.upMenu + " (Ctrl+↑)", "aria-label": T.upMenu, text: "↑" });
    this.upBtn.addEventListener("click", () => this.goUp());
    this.upBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.ancestorMenu();
    });
    const dayButton = (direction: 0 | 1, label: string, arrow: string, key: string): HTMLButtonElement => {
      const button = h("button", { class: "tbtn day-step", type: "button", text: arrow,
        title: `${label} (Ctrl+Shift+${arrow})`, "aria-label": label, "aria-keyshortcuts": `Control+Shift+${key}` });
      button.addEventListener("click", () => this.goAdjacentDay(direction));
      return button;
    };
    this.dayButtons = [dayButton(0, T.dayPrevious, "←", "ArrowLeft"), dayButton(1, T.dayNext, "→", "ArrowRight")];
    this.dayNav = h("nav", { class: "day-nav", hidden: true, "aria-label": T.dayNavigation }, ...this.dayButtons);
    this.titleBox = h("div", { class: "tb-center" }, this.titleEl, this.renameBtn, this.dayNav);
    const search = h("button", { class: "searchbox", text: T.searchPlaceholder });
    search.addEventListener("click", () => {
      if (this.sharedActive) this.showSharedTab(false);
      this.search();
    });
    this.btnDraw = btn("draw", T.drawMenu, () => this.openDraw(), T.draw, "draw");
    this.btnPen = btn("i-pen", T.penOn, () => this.togglePen(), T.pen, "pen");
    // ボードに添付(ファイル・チェックリスト・表をノードとして置く)。いま使っている画面に入る
    const attachBtn = btn("attach-btn", T.attachBtnTip, () => {
      if (this.sharedActive) this.showSharedTab(false);
      (this.peek && this.main.dataset.active === "right" ? this.peek : this.canvas).openAttachMenu(attachBtn);
    }, T.attachBtn, "attach");
    const backlinks = btn("backlinks-btn", T.backlinksBtn, () => {
      this.backlinksMode = !this.backlinksMode;
      backlinks.classList.toggle("on", this.backlinksMode);
      backlinks.setAttribute("aria-pressed", String(this.backlinksMode));
      this.canvas.setBacklinksMode(this.backlinksMode);
      this.peek?.setBacklinksMode(this.backlinksMode);
    }, T.backlinksBtn + " (Ctrl+Shift+B)", "surround");
    backlinks.setAttribute("aria-pressed", "false");
    this.toggleBacklinks = () => backlinks.click();
    const bar = h(
      "header",
      { class: "topbar" },
      h("div", { class: "tb-left" }, this.btnBack, this.btnFwd, this.upBtn, btn("i-home", T.goHome + " (Ctrl+Home)", () => this.openGroup(ROOT_ID))),
      this.titleBox,
      h(
        "div",
        { class: "tb-right" },
        search,
        btn("records-btn", T.recordsTip, () => this.toggleRecords(), T.recordsBtn, "records"),
        btn("tasks-btn", T.tasksTip, () => this.tasks.toggle(), T.tasksBtn, "tasks"),
        btn("paper-btn", PT.btnTip, () => this.togglePaper(), PT.title, "paper"),
        attachBtn,
        this.btnPen,
        backlinks,
        btn("share-btn", T.shareTip, () => this.shareMenu(), T.shareBtn, "share"),
        btn("phone-btn", T.phoneTip, () => this.phoneMenu(), T.phoneBtn, "phone"),
        btn("export", T.exportTip, () => {
          if (this.sharedActive) this.openSharedExport();
          else this.openExport();
        }, T.exportBtn, "export"),
        h("div", { class: "split" }, this.btnDraw),
        btn("i-theme", T.theme, () => this.setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")),
        btn("i-settings", T.settings + " (Ctrl+/)", () => this.settings()),
      ),
    );
    this.updateDrawTitle();
    this.main = h("main", { class: "main" });
    this.penBar = h("div", { class: "penbar" });
    // 左の画面(分けていないときは、これ 1 枚)。分けたときだけ見出しを出す
    this.leftTitle = h("button", { class: "pane-title", title: T.panePick });
    this.leftTitle.addEventListener("click", async () => {
      const r = await openPicker(this.vault, { title: T.panePick, mode: "group" });
      if (r && "id" in r) this.openGroup(r.id);
    });
    const leftUp = h("button", { class: "tbtn pane-up", title: T.upMenu, "aria-label": T.upMenu, text: "↑" });
    leftUp.addEventListener("click", () => this.goUp());
    this.lStrip = h("div", { class: "pane-tabs", role: "tablist" });
    this.bindStrip(this.lStrip, "left");
    this.leftPane = h("div", { class: "pane left-pane" }, h("div", { class: "pane-head" }, leftUp, this.leftTitle, this.lStrip));
    this.bindPaneDrop(this.leftPane, "left");
    this.leftPane.addEventListener("pointerdown", () => this.setActivePane("left"), true);
    this.main.append(this.leftPane);
    // タブ(2026-11-24)。1 枚だけのときは出さない
    this.tabBar = h("nav", { class: "tabbar hidden", "aria-label": T.tabsLabel });
    this.bindStrip(this.tabBar, "left");
    document.body.replaceChildren(bar, this.tabBar, this.main);
    this.canvas = new Canvas(
      {
        vault: this.vault,
        // 共有ボードから貼った物(複製)に「元: 誰・どの共有ボード」、自分が持ち込んだ物は元へ飛べる(2026-11-28)
        foreignExtra: (src) => this.sharedPasteExtra(src),
        nodeDecor: (n, el) => this.decorAuthorAndOrigin(n, el),
        kindColor: (k: string) => this.config.edgeColors?.[k] ?? 0,
        openGroup: (id) => this.openGroup(id),
        openBody: (id) => this.openBody(id),
        editInline: (id, mount, done) => this.editInline(id, mount, done),
        anchorPassage: (c) => this.anchorPassage(c),
        openCite: (note, anchor) => this.openCite(note, anchor, "left"),
        goToNode: (id) => this.goToNode(id, false, true),
        goToBacklink: (group, id, body) => this.goToBacklink("left", group, id, body),
        pickGroup: async (title) => {
          const r = await openPicker(this.vault, { title, mode: "group" });
          return r && "id" in r ? r.id : null;
        },
        cardHover: (id, e) => cardTip(this.vault, id, e),
        onViewChange: (g, v) => {
          this.state.views[g] = v;
          this.saveState();
        },
        onSelectionChange: (ids) => this.onSelection(ids),
        dropOutside: (ids, cx, cy, link) => (this.peek ? this.dropInto(this.canvas, this.peek, ids, cx, cy, link) : false),
        dragOutside: (ids, cx, cy) => this.dragOver(this.peek, cx, cy, ids),
        quoteToOther: (ids) => this.peek && this.quoteAcross(this.canvas, this.peek, ids),
        hasOther: () => !!this.peek,
        openBeside: (id) => this.openInTab(id),
        openTabBehind: (id) => this.openInTab(id, false),
        jump: (target, from) => this.jump(target, from),
        tagCandidates: () => this.tagCandidates(),
        openLineSettings: () => this.lineSettings(),
        extraEmptyMenu: (g, x, y) => this.dayMenu(g, x, y),
        extraNodeMenu: (ids) => this.attentionMenu(ids),
        groupTree: (id, el) => showGroupTree(this.vault, id, el, (g) => this.openGroup(g)),
        openFile: (rel) => void api().openAsset(rel),
        openPaper: (pid) => this.togglePaper(pid),
        onScopeChange: (n) => this.saveScope(n),
      },
      this.leftPane,
    );
    this.canvas.el.addEventListener("focusin", () => this.setActivePane("left"));
    this.canvas.el.addEventListener("pointerdown", () => this.setActivePane("left"));
    this.main.append(this.penBar);
    this.side = new SidePanel(
      {
        vault: this.vault,
        currentGroup: () => this.canvas.group,
        selectedNode: () => (this.canvas.selection.size === 1 ? [...this.canvas.selection][0] : null),
        selection: () => [...this.canvas.selection],
        openGroup: (id) => this.openGroup(id),
        goToNode: (id) => this.goToNode(id, false),
        onModeChange: (m) => {
          this.state.graphMode = m;
          this.saveState();
        },
        addConnected: (from, text, edit) => this.canvas.addConnected(from, text, edit),
        select: (id) => this.canvas.setSelection([id]),
        openBody: (id) => this.openBody(id),
        openNode: (id) => this.canvas.open(id),
        bundleSelection: () => this.canvas.bundleSelection(),
        onTabChange: (t) => {
          this.state.sideTab = t;
          this.saveState();
        },
      },
      this.main,
    );
    this.side.graph.mode = this.state.graphMode;
    // 右の欄はカード(タロット・易・発想カード)の詳細だけ(2026-11-23 利用者「地図やグラフは要らない」)
    this.state.graphOpen = false;
    this.state.sideTab = "detail";
    this.side.setTab("detail", false);
    this.applySide();
    this.canvas.setPen({ ...this.config.pen, on: false });
    this.renderPenBar();
    this.bindKeys();
  }

  // ---------- 選択と右の欄 ----------
  private onSelection(ids: string[]): void {
    // カードを 1 つ選んだときだけ、右の欄の「詳細」を自動で開く(文字では開かない)。
    // 自動で開いた分は、選択を外すか別の種類を選ぶと閉じる(手で開いたものは閉じない・保存もしない)
    const one0 = ids.length === 1 ? this.vault.get(ids[0]) : undefined;
    // ボードの中の引用は、元の物として扱う(タロットなら右の欄が出る)
    const one = one0?.type === "alias" && one0.target ? this.vault.get(one0.target) : one0;
    // 発想カードは問いを札の下に出すので、右の欄は開かない(2026-11-24)
    const t = one?.card?.deck === "prompt" ? "text" : one?.type;
    if (t === "card") {
      if (!this.sideVisible()) {
        this.sideAuto = true;
        this.sidePrevTab = this.side.tab;
        this.applySide();
      }
      // 手で開いている欄でも、カードを選んだら「詳細」へ(保存はしない)
      if (this.side.tab !== "detail") {
        this.sidePrevTab ??= this.side.tab;
        this.side.setTab("detail", false);
      }
    } else if (this.sideAuto && t !== "text") {
      // 空きをクリックして選択が外れたとき、複数選択、グループ・ノートを選んだときに閉じる。
      // 文字は閉じない(欄の語を押して置いた文字や、読みながら書き直す文字で、欄が消えないように)
      this.sideAuto = false;
      this.restoreSideTab();
      this.applySide();
    }
    this.renderSideSoon();
  }
  private renderSideSoon(): void {
    if (!this.sideVisible()) return;
    clearTimeout(this.sideTimer);
    this.sideTimer = setTimeout(() => this.side.render(), 60);
  }

  // ---------- 保存 ----------
  private onVaultChange(ids: Set<string>): void {
    this.canvas.requestRender();
    this.records?.render();
    this.wholeSoon();
    this.renderTabs(); // ノートの題が変わったらタブの名前も
    if (this.peek) {
      if (this.vault.exists(this.peek.group)) {
        this.peek.requestRender();
        this.updatePeekTitle();
      } else this.closePeek();
    }
    this.scheduleFlush();
    this.renderSideSoon();
    if (!this.vault.exists(this.canvas.group)) {
      // 開いていたグループが消えた
      this.backStack = this.backStack.filter((l) => this.vault.exists(l.g));
      this.canvas.show(ROOT_ID, this.state.views[ROOT_ID] ?? null);
    }
    if (ids.has(this.canvas.group)) this.updateBar();
  }
  private scheduleFlush(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.vault.flush().catch((e) => toast(T.saveFailed(String(e?.message ?? e)), 6000));
    }, 300);
  }
  async flushAll(): Promise<void> {
    this.popup?.save();
    this.popupR?.save();
    this.canvas.commitDraft("esc");
    clearTimeout(this.flushTimer);
    await this.vault.flush();
    clearTimeout(this.stateTimer);
    await api().writeApp(STATE_FILE, JSON.stringify(this.state));
  }
  private saveState(): void {
    clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => api().writeApp(STATE_FILE, JSON.stringify(this.state)), 800);
  }

  // ---------- 移動 ----------
  private updateBar(): void {
    if (this.sharedActive && this.shared) {
      this.titleEl.textContent = this.shared.title || T.shareUntitled;
      document.title = `${this.titleEl.textContent} — ${T.appName}`;
      this.renameBtn.hidden = true;
      this.btnBack.disabled = this.btnFwd.disabled = this.upBtn.disabled = true;
      return;
    }
    const g = this.vault.get(this.canvas.group);
    this.titleEl.textContent = this.canvas.group === ROOT_ID ? T.home : g?.title || T.untitledGroup;
    this.btnBack.disabled = !this.backStack.length;
    this.btnFwd.disabled = !this.fwdStack.length;
    document.title = `${this.titleEl.textContent} — ${T.appName}`;
    this.upBtn.disabled = this.canvas.group === ROOT_ID;
    this.renameBtn.hidden = this.canvas.group === ROOT_ID; // ホームの名前は変えない(今までどおり)
    this.leftTitle.textContent = this.titleEl.textContent + " ▾";
    this.syncTab();
    this.renderSideSoon();
  }

  /** 上のグループ名をその場で直す。Enter で決める・Esc でやめる。日付グループは日付をそのまま、題だけ */
  private editTitle(): void {
    const g = this.canvas.group;
    const n = this.vault.get(g);
    if (!n || g === ROOT_ID || this.titleBox.querySelector("input")) return;
    const day = isDayGroup(this.vault, g);
    const input = h("input", { class: "title-input", type: "text", spellcheck: "false", placeholder: day ? T.recordsTitlePh : T.untitledGroup }) as HTMLInputElement;
    input.value = day ? day.title : n.title;
    const ok = h("button", { class: "tbtn title-ok", title: "OK (Enter)", "aria-label": "OK", text: "✓" });
    const wrap = h("div", { class: "title-edit-row" }, day ? h("span", { class: "title-date", text: day.date + "-" }) : null, input, ok);
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      if (save && this.vault.exists(g)) {
        const t = day ? dayGroupTitle(day.date, input.value) : input.value.replace(/\s*\n\s*/g, " ").trim();
        if (t !== n.title) this.vault.update(g, { title: t });
      }
      this.titleBox.replaceChildren(this.titleEl, this.renameBtn);
      this.updateBar();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => setTimeout(() => finish(true), 0));
    ok.addEventListener("mousedown", (e) => e.preventDefault());
    ok.addEventListener("click", () => finish(true));
    this.titleBox.replaceChildren(wrap);
    input.focus();
    input.select();
  }

  // ---------- タブ(2026-11-24 利用者。2026-11-26 修正14: ノートもタブ・左右それぞれにタブの列・ドラッグで分ける) ----------
  private tabsOf(side: Side): TabState[] {
    return side === "left" ? this.tabs : this.rtabs;
  }
  private activeOf(side: Side): number {
    return side === "left" ? this.activeTab : this.ractive;
  }
  /** 今使っている側(右があって右を触っていれば右) */
  activeSide(): Side {
    return this.peek && this.main.dataset.active === "right" ? "right" : "left";
  }
  /** 今のタブに、今のグループと戻る・進むを書き戻し、タブの列を描き直す */
  private syncTab(): void {
    const cur = this.tabs[this.activeTab];
    if (cur) this.tabs[this.activeTab] = { ...cur, group: this.canvas.group, back: [...this.backStack], fwd: [...this.fwdStack] };
    if (this.peek && this.rtabs.length) {
      const r = this.rtabs[this.ractive];
      if (r) r.group = this.peek.group;
    }
    this.state.tabs = this.tabs;
    this.state.activeTab = this.activeTab;
    this.state.rtabs = this.peek ? this.rtabs : [];
    this.state.ractive = this.ractive;
    this.saveState();
    this.renderTabs();
  }
  private loadTab(i: number): void {
    this.activeTab = i;
    const t = this.tabs[i];
    this.backStack = [...t.back];
    this.fwdStack = [...t.fwd];
    if (this.records) this.closeRecords();
    const g = this.vault.get(t.group)?.type === "group" ? t.group : ROOT_ID;
    if (g !== this.canvas.group) this.showGroup(g, "in");
    if (t.note && this.vault.get(t.note)?.type === "note") this.showNoteIn("left", t.note);
    else {
      this.dropPopup("left");
      this.updateBar();
    }
    this.syncTab();
  }
  private loadRTab(i: number): void {
    if (!this.peek) return;
    this.ractive = i;
    const t = this.rtabs[i];
    const g = this.vault.get(t.group)?.type === "group" ? t.group : ROOT_ID;
    if (this.peekNew || this.peek.group !== g || !this.peek.el.isConnected) this.peek.show(g, this.state.views[g] ?? null);
    this.peekNew = false;
    if (t.note && this.vault.get(t.note)?.type === "note") this.showNoteIn("right", t.note);
    else this.dropPopup("right");
    this.syncTab();
  }
  private activate(side: Side, i: number): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (side === "left") {
      if (i < 0 || i >= this.tabs.length) return;
      this.syncTab();
      this.loadTab(i);
    } else {
      if (i < 0 || i >= this.rtabs.length) return;
      this.syncTab();
      this.loadRTab(i);
    }
    this.setActivePane(side);
  }
  switchTab(i: number, side: Side = "left"): void {
    if (i === this.activeOf(side)) return;
    this.activate(side, i);
  }
  /** 新しいタブでグループを開く。activate = false なら後ろで開く(中ボタン) */
  newTab(group: string = this.canvas.group, activate = true, focusNode?: string, atEnd = false): void {
    if (this.vault.get(group)?.type !== "group") return;
    this.syncTab();
    const at = atEnd ? this.tabs.length : this.activeTab + 1;
    this.tabs.splice(at, 0, { group, back: [], fwd: [] });
    if (activate) {
      if (this.sharedActive) this.showSharedTab(false);
      this.loadTab(at);
      if (focusNode) {
        this.canvas.centerOn(focusNode);
        this.canvas.setSelection([focusNode]);
      }
    } else {
      this.syncTab();
      toast(T.tabOpenedBehind(this.groupName(group)));
    }
  }
  /** タブを閉じる。左の最後の 1 枚は閉じない(ノートなら、そのボードに戻す)。右の最後の 1 枚なら分割をやめる */
  closeTab(i: number = this.activeTab, side: Side = "left"): void {
    const tabs = this.tabsOf(side);
    const t = tabs[i];
    if (!t) return;
    if (side === "right" && tabs.length <= 1) return this.closePeek();
    if (side === "left" && tabs.length <= 1) {
      if (!t.note) return;
      tabs[0] = { group: t.group, back: t.back, fwd: t.fwd };
      return this.activate("left", 0);
    }
    this.syncTab();
    const act = this.activeOf(side);
    tabs.splice(i, 1);
    if (i === act) {
      // 閉じたら、ひとつ前(開いた元)のタブへ
      const n = Math.max(0, i - 1);
      if (side === "left") this.loadTab(n);
      else this.loadRTab(n);
    } else {
      if (i < act) side === "left" ? this.activeTab-- : this.ractive--;
      this.syncTab();
    }
  }
  /** このタブ以外を全部閉じる / このタブより右を閉じる(左の列) */
  closeTabs(keep: number, which: "others" | "right"): void {
    this.syncTab();
    const cur = this.tabs[this.activeTab];
    this.tabs = which === "others" ? [this.tabs[keep]] : this.tabs.slice(0, keep + 1);
    const at = this.tabs.indexOf(cur);
    if (at >= 0) {
      this.activeTab = at;
      this.syncTab();
    } else this.loadTab(which === "others" ? 0 : keep);
  }
  /**
   * タブを動かす(ドラッグ・Ctrl+\)。同じ列なら並べ替え、反対側なら移す(右が無ければ作る)。
   * 左の最後の 1 枚を右へ出すときは、左にも残す(左は空にしない)。右が空になったら分割をやめる
   */
  moveTab(from: Side, i: number, to: Side, at?: number): void {
    this.syncTab();
    const src = this.tabsOf(from);
    const t = src[i];
    if (!t) return;
    if (from === to) {
      const j = Math.max(0, Math.min(at ?? src.length, src.length));
      if (j === i || j === i + 1) return;
      src.splice(i, 1);
      const k = j > i ? j - 1 : j;
      src.splice(k, 0, t);
      if (from === "left") this.activeTab = k;
      else this.ractive = k;
      this.syncTab();
      return;
    }
    const copy: TabState = { ...t, back: [...t.back], fwd: [...t.fwd] };
    const keepLeft = from === "left" && src.length <= 1;
    if (!keepLeft) {
      const act = this.activeOf(from);
      src.splice(i, 1);
      const na = Math.min(i < act ? act - 1 : i === act ? Math.max(0, i - 1) : act, Math.max(0, src.length - 1));
      if (src.length) {
        if (from === "left") {
          if (i === act) this.loadTab(na);
          else this.activeTab = na;
        } else {
          if (i === act) this.loadRTab(na);
          else this.ractive = na;
        }
      }
    }
    if (to === "right") {
      this.ensureRight();
      const j = Math.min(at ?? this.rtabs.length, this.rtabs.length);
      this.rtabs.splice(j, 0, copy);
      this.loadRTab(j);
    } else {
      const j = Math.min(at ?? this.tabs.length, this.tabs.length);
      this.tabs.splice(j, 0, copy);
      this.loadTab(j);
    }
    if (from === "right" && !this.rtabs.length) this.closePeek();
    this.setActivePane(to);
  }
  /** Ctrl+\: 今のタブを反対側へ(分けていなければ右へ出して分ける) */
  moveActiveTabAcross(): void {
    const side = this.activeSide();
    this.moveTab(side, this.activeOf(side), side === "left" ? "right" : "left");
  }

  // ---------- ノートのタブ ----------
  /** ノートをタブで開く(その側にもう開いていれば、そのタブへ)。anchor があればその所を見せる */
  private openNoteTab(side: Side, id: string, anchor?: string): void {
    if (side === "right") this.ensureRight();
    this.syncTab();
    const tabs = this.tabsOf(side);
    let i = tabs.findIndex((t) => t.note === id);
    if (i < 0) {
      i = this.activeOf(side) + 1;
      tabs.splice(i, 0, { group: side === "left" ? this.canvas.group : this.peek!.group, back: [], fwd: [], note: id });
    }
    this.activate(side, i);
    if (anchor) (side === "left" ? this.popup : this.popupR)?.scrollToAnchor(anchor);
  }
  /** その側の画面に、ノートを大画面で出す(タブの中身) */
  private showNoteIn(side: Side, id: string): void {
    const cur = side === "left" ? this.popup : this.popupR;
    if (cur && cur.id === id && this.popupTab[side]) return;
    this.dropPopup(side);
    const right = side === "right";
    const cv = right ? this.peek! : this.canvas;
    cv.commitDraft("esc");
    const pop: BodyPopup = new BodyPopup(
      {
        vault: this.vault,
        goToGroup: (g, focus) => (right ? this.openPeek(g, focus) : this.openGroup(g, focus)),
        goToNode: (n, ob, anchor) => this.goToNode(n, ob, false, anchor, side),
        closedEditor: () => {
          if ((right ? this.popupR : this.popup) !== pop) return; // タブを切り替えて閉じた
          if (right) this.popupR = null;
          else this.popup = null;
          this.popupTab[side] = false;
          // × でノートを閉じた: そのタブを閉じて、開いた元へ(Esc では閉じない。2026-11-27)
          const tabs = this.tabsOf(side);
          const i = tabs.findIndex((t) => t.note === id);
          if (i >= 0) this.closeTab(i, side);
          cv.el.focus();
        },
        openSearch: () => this.search(),
        anchorPassage: (c) => this.anchorPassage(c),
        backFromNote: () => this.leaveNoteTab(side),
      },
      id,
      right ? this.peekWrap! : this.leftPane,
      true,
    );
    if (right) this.popupR = pop;
    else this.popup = pop;
    this.popupTab[side] = true;
  }
  /** その側の画面の本文(ノートのタブ・小さなポップアップ)を、タブは閉じずに片付ける */
  private dropPopup(side: Side): void {
    const p = side === "left" ? this.popup : this.popupR;
    if (side === "left") this.popup = null;
    else this.popupR = null;
    this.popupTab[side] = false;
    p?.close();
  }
  /** 左でノートのタブを見ているときにグループへ移る: ボードのタブ(前のもの)へ切り替える。無ければ作る */
  private leaveNoteTab(side: Side = "left"): void {
    const tabs = this.tabsOf(side);
    const at = this.activeOf(side);
    const t = tabs[at];
    if (!t?.note) return;
    // ノートのタブは残したまま、ボードのタブ(開いた元に近いもの)へ(2026-11-27 Ctrl+←)
    for (let k = at - 1; k >= 0; k--) if (!tabs[k].note) return this.activate(side, k);
    for (let k = at + 1; k < tabs.length; k++) if (!tabs[k].note) return this.activate(side, k);
    this.syncTab();
    tabs.splice(at, 0, { group: t.group, back: [], fwd: [] });
    if (side === "left") this.loadTab(at);
    else this.loadRTab(at);
    this.setActivePane(side);
  }

  // ---------- タブの列(左右それぞれ)とドラッグ ----------
  private tabDrag: { side: Side; i: number } | null = null;
  private tabLabel(t: TabState): string {
    return t.note ? "📄 " + (this.vault.get(t.note)?.title || T.untitled) : this.groupName(t.group);
  }
  private tabStrip(side: Side): HTMLElement[] {
    const tabs = this.tabsOf(side);
    const act = this.activeOf(side);
    const els = tabs.map((t, i) => {
      const x = h("button", { class: "tab-x", title: T.tabClose + " (Ctrl+W)", "aria-label": T.tabClose, text: "×" });
      const label = this.tabLabel(t);
      const active = i === act && !this.sharedActive;
      const el = h("div", { class: "tab" + (active ? " active" : "") + (t.note ? " note-tab" : ""), role: "tab", "aria-selected": String(active), title: label, draggable: "true", "data-side": side, "data-i": String(i) }, h("span", { class: "tab-t", text: label }), x);
      el.addEventListener("mousedown", (e) => {
        if (e.button === 1) e.preventDefault(); // 中ボタンのスクロールを出さない
      });
      el.addEventListener("click", (e) => {
        if (e.target === x) return this.closeTab(i, side);
        if (this.sharedActive) this.activate(side, i);
        else if (i === act) this.setActivePane(side);
        else this.switchTab(i, side);
      });
      el.addEventListener("auxclick", (e) => e.button === 1 && this.closeTab(i, side));
      el.addEventListener("dragstart", (e) => {
        this.tabDrag = { side, i };
        e.dataTransfer?.setData("application/x-td-tab", `${side}:${i}`);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        document.body.classList.add("tab-dragging");
      });
      el.addEventListener("dragend", () => this.endTabDrag());
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const items: MenuItem[] = [
          { label: T.tabClose, hint: "Ctrl+W", action: () => this.closeTab(i, side) },
          ...(side === "left"
            ? [
                { label: T.tabCloseOthers, action: () => this.closeTabs(i, "others") },
                { label: T.tabCloseRight, disabled: i === tabs.length - 1, action: () => this.closeTabs(i, "right") },
              ]
            : []),
          { separator: true, label: "" },
          { label: side === "left" ? T.tabToRight : T.tabToLeft, hint: "Ctrl+\\", action: () => this.moveTab(side, i, side === "left" ? "right" : "left") },
        ];
        if (side === "left" && !t.note) items.push({ label: T.tabDuplicate, hint: "Ctrl+T", action: () => this.newTab(t.group) });
        showMenu(e.clientX, e.clientY, items);
      });
      return el;
    });
    const plus = h("button", { class: "tab-new", title: T.tabNew + " (Ctrl+T)", "aria-label": T.tabNew, text: "＋" });
    plus.addEventListener("click", () => {
      if (side === "left") return this.newTab(undefined, true, undefined, true);
      this.syncTab();
      this.rtabs.splice(this.ractive + 1, 0, { group: this.peek?.group ?? ROOT_ID, back: [], fwd: [] });
      this.activate("right", this.ractive + 1);
    });
    return [...els, plus];
  }
  /** タブの列にドラッグを受ける(並べ替え・反対側から移す) */
  private bindStrip(strip: HTMLElement, side: Side): void {
    // タブの上でホイール: 下(奥)へ回すと右のタブ、上へ回すと左のタブ(2026-11-27 利用者)
    strip.addEventListener(
      "wheel",
      (e) => {
        const n = this.tabsOf(side).length;
        const hasShared = strip === this.tabBar && !!this.shared;
        if (n < 2 && !hasShared) return;
        const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (!d) return;
        e.preventDefault();
        const i = (hasShared && this.sharedActive ? n : this.activeOf(side)) + (d > 0 ? 1 : -1);
        if (i === n && hasShared) this.showSharedTab(true);
        else if (i >= 0 && i < n) this.activate(side, i);
      },
      { passive: false },
    );
    const indexAt = (cx: number) => {
      const ts = [...strip.querySelectorAll<HTMLElement>(".tab")];
      const k = ts.findIndex((t) => cx < t.getBoundingClientRect().left + t.getBoundingClientRect().width / 2);
      return k < 0 ? ts.length : k;
    };
    strip.addEventListener("dragover", (e) => {
      if (!this.tabDrag) return;
      e.preventDefault();
      e.stopPropagation();
      this.showDropHint(null);
      const k = indexAt(e.clientX);
      strip.querySelectorAll(".tab").forEach((t, j) => t.classList.toggle("drop-before", j === k));
      strip.classList.toggle("drop-end", k === strip.querySelectorAll(".tab").length);
    });
    strip.addEventListener("dragleave", () => {
      strip.querySelectorAll(".drop-before").forEach((t) => t.classList.remove("drop-before"));
      strip.classList.remove("drop-end");
    });
    strip.addEventListener("drop", (e) => {
      if (!this.tabDrag) return;
      e.preventDefault();
      e.stopPropagation();
      const d = this.tabDrag;
      const k = indexAt(e.clientX);
      this.endTabDrag();
      this.moveTab(d.side, d.i, side, k);
    });
  }
  /** 画面の中に落とす: 分けていなければ左の右半分で「右に分ける」、分けていれば反対側へ移す */
  private bindPaneDrop(pane: HTMLElement, side: Side): void {
    const target = (e: DragEvent): Side | null => {
      if (!this.tabDrag) return null;
      if (!this.peek) {
        if (side !== "left") return null;
        const r = pane.getBoundingClientRect();
        return e.clientX > r.left + r.width / 2 ? "right" : null;
      }
      return this.tabDrag.side === side ? null : side;
    };
    pane.addEventListener(
      "dragover",
      (e) => {
        const to = target(e);
        if (!this.tabDrag) return;
        if (!to) return this.showDropHint(null);
        e.preventDefault();
        const r = pane.getBoundingClientRect();
        this.showDropHint(!this.peek ? { x: r.left + r.width / 2, y: r.top, w: r.width / 2, h: r.height } : { x: r.left, y: r.top, w: r.width, h: r.height });
      },
      true,
    );
    pane.addEventListener(
      "drop",
      (e) => {
        const to = target(e);
        if (!to || !this.tabDrag) return;
        e.preventDefault();
        e.stopPropagation();
        const d = this.tabDrag;
        this.endTabDrag();
        this.moveTab(d.side, d.i, to);
      },
      true,
    );
  }
  private dropHint: HTMLElement | null = null;
  private showDropHint(r: { x: number; y: number; w: number; h: number } | null): void {
    if (!r) {
      this.dropHint?.remove();
      this.dropHint = null;
      return;
    }
    if (!this.dropHint) {
      this.dropHint = h("div", { class: "tab-drop-hint" });
      document.body.append(this.dropHint);
    }
    Object.assign(this.dropHint.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
  }
  private endTabDrag(): void {
    this.tabDrag = null;
    document.body.classList.remove("tab-dragging");
    this.showDropHint(null);
    document.querySelectorAll(".drop-before").forEach((t) => t.classList.remove("drop-before"));
    document.querySelectorAll(".drop-end").forEach((t) => t.classList.remove("drop-end"));
  }
  private renderTabs(): void {
    if (!this.tabBar || this.tabDrag) return; // ドラッグの間は作り直さない
    this.updateDayNavigation();
    const split = !!this.peek;
    // 分けていないときは上に 1 列(1 枚なら出さない)。分けたときは、左右それぞれの見出しにタブの列
    const top = !!this.shared || (!split && this.tabs.length >= 2);
    this.tabBar.classList.toggle("hidden", !top);
    const tabs = top ? this.tabStrip("left") : [];
    if (this.shared) {
      const label = "👥 " + (this.shared.title || T.shareUntitled);
      const title = h("button", { class: "tab-t shared-tab-title", text: label });
      title.addEventListener("click", () => this.showSharedTab(true));
      const close = h("button", { class: "tab-x", text: "×", title: this.shared.host ? T.shareEnd : T.shareLeave, "aria-label": this.shared.host ? T.shareEnd : T.shareLeave });
      close.addEventListener("click", () => void this.endShared());
      const tab = h("div", { class: "tab shared-tab" + (this.sharedActive ? " active" : ""), role: "tab", "aria-selected": String(this.sharedActive), title: label }, title, close);
      tabs.splice(tabs.length - 1, 0, tab);
    }
    this.tabBar.replaceChildren(...tabs);
    this.lStrip.replaceChildren(...(split && !top ? this.tabStrip("left") : []));
    this.rStrip?.replaceChildren(...this.tabStrip("right"));
  }
  /** 題の横の▾: 所属先とホームへ移る */
  goUp(): void {
    const g = this.canvas.group;
    if (g === ROOT_ID) return;
    const parents = this.vault.parentsOf(g).filter((p) => this.vault.get(p)?.type === "group" || p === ROOT_ID);
    if (parents.length === 1) return this.openGroup(parents[0]);
    this.openUpMenu();
  }

  // ---------- 日記(Ctrl+D): ホーム › 記録 › 2026 › 2026-11 › 2026-11-23 のグループと、その中の「日記」ノート ----------
  /** 今日の日のグループ(なければ作る)。前の版でホームに直接作った年のグループは「記録」の中へ移す */
  private today(): string {
    const d = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  }
  todayGroup(): string {
    return this.dayGroupFor(this.today());
  }
  /** その日の日付グループ(なければ ホーム › 記録 › 年 › 月 の下に作る) */
  dayGroupFor(ymd: string): string {
    const y = ymd.slice(0, 4), ym = ymd.slice(0, 7);
    let day = "";
    this.vault.tx(() => {
      const rec = this.childGroup(ROOT_ID, T.recordsGroup);
      for (const it of this.vault.itemsOf(ROOT_ID)) {
        const n = this.vault.get(it.id);
        if (!it.ref && n?.type === "group" && /^\d{4}$/.test(n.title) && !this.vault.itemPos(rec, it.id)) {
          const others = this.vault.itemsOf(rec).filter((i) => !i.ref);
          this.vault.moveToGroup(ROOT_ID, rec, it.id, 0, others.length ? Math.max(...others.map((i) => i.y)) + 80 : 0);
        }
      }
      const year = this.childGroup(rec, y);
      const month = this.childGroup(year, ym);
      // 題の付いた日付グループ(2026-11-24-○○)もその日のグループとして使い、日付だけのものを重ねて作らない(統合仕様 11)
      const found = findDayGroup(this.vault, ymd);
      day = found ?? this.childGroup(month, ymd);
      // 新しい日: 中心と 5 つの枝(予定・記録・相談・調べもの・決定)を置く(2026-12-04 修正23)
      if (!found && !this.vault.itemsOf(day).length) ensureDayBranches(this.vault, day);
      // 新しい日: 直前の日の「今日、意識したいこと」を引き継ぐ(2026-12-03 修正21)
      if (!found && !attentionOf(this.vault, day) && previousAttentionDay(this.vault, dayGroups(this.vault), ymd, day)) ensureAttention(this.vault, day, dayGroups(this.vault));
    });
    return day;
  }
  // ---------- 紙PKM(Ctrl+P) ----------
  togglePaper(start?: string): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (this.paperOpen && !start) return this.closePaper();
    if (this.records) this.closeRecords();
    this.closePopup();
    this.canvas.commitDraft("esc");
    if (this.paper) {
      if (start) this.paper.show(start);
      this.main.append(this.paper.el);
      this.paperOpen = true;
      this.paper.el.focus();
      return;
    }
    this.paper = new PaperView(
      {
        close: () => this.closePaper(),
        place: (pid) => this.placePaper(pid),
        usedIn: (pid) =>
          [...this.vault.nodes.values()]
            .filter((n) => n.paper === pid)
            .flatMap((n) => this.vault.parentsOf(n.id).map((g) => ({ id: n.id, group: g, groupTitle: g === ROOT_ID ? T.home : this.vault.get(g)?.title || T.untitledGroup }))),
        goTo: (g, id) => {
          this.closePaper();
          this.openGroup(g);
          this.canvas.renderNow();
          this.canvas.centerOn(id);
          this.canvas.setSelection([id]);
        },
      },
      start,
    );
    this.main.append(this.paper.el);
    this.paperOpen = true;
    this.paper.el.focus();
  }
  closePaper(): void {
    if (!this.paper || !this.paperOpen) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    this.paper.el.remove();
    this.paperOpen = false;
    this.canvas.el.focus({ preventScroll: true });
  }
  /** 紙のページを、いま使っている画面のグループの真ん中に置く(文字のノードが内部IDで指す) */
  private placePaper(pid: string): void {
    const c = this.peek && this.main.dataset.active === "right" ? this.peek : this.canvas;
    const fz = paperStore.fzOf(pid);
    const p = c.visibleCenter();
    const n = this.vault.create({ type: "text", title: PT.nodeLabel(fz ?? "?"), group: c.group, x: Math.round(p.x), y: Math.round(p.y), paper: pid });
    this.closePaper();
    c.renderNow();
    c.setSelection([n.id]);
    toast(PT.placed(fz ?? "?"));
  }
  // ---------- 記録一覧(Ctrl+J) ----------
  toggleRecords(): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (this.records) return this.closeRecords();
    this.closePopup();
    this.canvas.commitDraft("esc");
    const app = this;
    this.records = new RecordsView({
      vault: this.vault,
      get kinds() {
        return app.kinds;
      },
      marker: this.state.recordMarker ?? null,
      onMarker: (m) => {
        this.state.recordMarker = m;
        this.records!["host"].marker = m;
        this.saveState();
      },
      open: (e) => this.openRecord(e),
      newNote: (date, kind) => this.writeRecord(kind, date),
      renameDay: (date, title) => {
        const g = this.dayGroupFor(date);
        this.vault.update(g, { title: dayGroupTitle(date, title) });
        this.records?.render();
      },
      dayGroup: (date) => this.dayGroupFor(date),
      setMarkers: (date, markers) => this.vault.setMarkers(this.dayGroupFor(date), markers),
      preview: (el, g) => this.showPreview(el, g),
      saveKinds: (ks) => this.saveKinds(ks),
      close: () => this.closeRecords(),
    });
    this.main.append(this.records.el);
    this.records.el.focus();
  }
  closeRecords(): void {
    this.records?.el.remove();
    this.records = null;
    this.previewCanvas?.el.remove();
    this.canvas.el.focus({ preventScroll: true });
  }
  /** Ctrl+J の、その日のボードの縮小(見るだけ。押した物の所へ開く)。キャンバスの部品をそのまま使う(データは写さない) */
  private previewCanvas: Canvas | null = null;
  private showPreview(el: HTMLElement, g: string | null): void {
    if (!g) {
      this.previewCanvas?.el.remove();
      return;
    }
    if (!this.previewCanvas) {
      const open = (grp: string, node?: string) => {
        this.closeRecords();
        this.openGroup(grp, node);
      };
      const pc: Canvas = new Canvas(
        {
          vault: this.vault,
          kindColor: (k: string) => this.config.edgeColors?.[k] ?? 0,
          openGroup: (id) => open(id),
          openBody: (id) => open(pc.group, id),
          goToNode: (id) => open(pc.group, id),
          pickGroup: async () => null,
          cardHover: () => {},
          onViewChange: () => {},
          onSelectionChange: () => {},
        },
        el,
      );
      pc.readOnly = true;
      pc.el.classList.add("preview-canvas");
      this.previewCanvas = pc;
    }
    const pc = this.previewCanvas;
    el.prepend(pc.el);
    pc.show(g, null);
    requestAnimationFrame(() => pc.fitAll());
  }
  private openRecord(e: RecordEntry): void {
    this.closeRecords();
    if (e.type === "note") {
      // 日記は新しいタブで開く。今のボードはそのまま(その日のボードへは移らない。2026-11-27 利用者)
      this.openBody(e.id);
    } else if (e.type === "day" && e.id !== e.day && this.vault.exists(e.id)) {
      // しるしの一覧から: その文字のあるグループを開いて、その文字を見せる
      this.openGroup(e.day);
      this.canvas.renderNow();
      this.canvas.centerOn(e.id);
    } else this.openGroup(e.type === "group" ? e.id : e.day);
  }
  /** 今日のその種類の記録(ノート「2026-11-23-種類」)を開く。なければ作り、上位・下位の記録と線でつなぐ */
  writeRecord(kind: string, date?: string): void {
    if (this.records) this.closeRecords();
    const ymd = date ?? this.today();
    const day = this.dayGroupFor(ymd);
    let note = "";
    this.vault.tx(() => {
      note = this.ensureRecordNote(day, ymd, kind);
    });
    // 日記は新しいタブで開く。今のボードはそのまま(2026-11-27 利用者)
    this.openBody(note);
  }
  /** ノードの右クリック: 今日の日記の「今日、意識したいこと」に入れる・外す(元のノードは複製しない。今日の日付グループに引用して、見出しから線をつなぐ。2026-12-03 修正21) */
  private attentionMenu(ids: string[]): MenuItem[] {
    const v = this.vault;
    const ok = ids.filter((i) => v.exists(i) && i !== ROOT_ID && !isDayGroup(v, i) && v.get(i)?.title.trim() !== T.attnTitle);
    if (!ok.length || ok.length !== ids.length) return [];
    const today = findDayGroup(v, this.today());
    const cur = today ? new Set(attentionItems(v, today)) : new Set<string>();
    const all = ok.every((i) => cur.has(i));
    return [
      {
        label: all ? T.attnOut : T.attnIn,
        desc: T.attnDesc,
        action: () => {
          const day = this.todayGroup();
          v.tx(() => ok.forEach((i) => setAttention(v, day, i, !all, dayGroups(v))));
          toast(all ? T.attnOutDone : T.attnInDone);
        },
      },
    ];
  }
  /** 日のグループ(2026-11-23・2026-11-23-題)の空きの右クリック: 種類ごとに、その日の記録を新しく作る。新しい種類でも作れる */
  private dayMenu(group: string, x: number, y: number): MenuItem[] {
    const day = isDayGroup(this.vault, group);
    if (!day) return [];
    const date = day.date;
    const make = (kind: string) => () => {
      let note = "";
      this.vault.tx(() => (note = this.ensureRecordNote(group, date, kind, { x, y })));
      this.openBody(note);
    };
    const items: MenuItem[] = [{ label: T.dayMenuHead(date), disabled: true }];
    if (!attentionOf(this.vault, group)) items.push({ label: T.attnPut, desc: T.attnPutDesc, action: () => this.vault.tx(() => ensureAttention(this.vault, group, dayGroups(this.vault))) });
    for (const k of this.kinds) items.push({ label: T.dayMenuNew(k.name), action: make(k.name) });
    items.push({
      label: T.dayMenuNewKind,
      action: async () => {
        const name = cleanKind((await askText(T.dayMenuNewKindAsk)) ?? "");
        if (!name) return;
        if (!this.kinds.some((k) => k.name === name)) this.saveKinds([...this.kinds, { name, parents: [] }]);
        make(name)();
      },
    });
    return items;
  }
  saveKinds(ks: RecordKind[]): void {
    this.kinds = ks;
    void api().writeApp(KINDS_FILE, JSON.stringify({ kinds: ks }, null, 2));
    this.records?.render();
  }

  /** その日の記録ノートを新しく作る(同じ日・同じ種類でも、毎回新しいノート。統合仕様 13) */
  private ensureRecordNote(day: string, ymd: string, kind: string, at?: { x: number; y: number }): string {
    const def = this.kinds.find((k) => k.name === kind);
    const parentNotes = (def?.parents ?? []).map((p) => findRecordNote(this.vault, day, p)).filter((x): x is string => !!x);
    const childNotes = this.kinds.filter((k) => k.parents.includes(kind)).map((k) => findRecordNote(this.vault, day, k.name)).filter((x): x is string => !!x);
    // 置き場所: 上位のノートの右に、なければ下位の左に、どちらもなければ下に足す
    const items = this.vault.itemsOf(day).filter((i) => !i.ref);
    const posOf = (id: string) => this.vault.itemPos(day, id)!;
    let x = 0, y = items.length ? Math.max(...items.map((i) => i.y)) + 120 : 0;
    if (parentNotes.length) {
      const p = posOf(parentNotes[0]);
      const sibs = items.filter((i) => i.x > p.x + 100 && Math.abs(i.y - p.y) < 400).length;
      (x = p.x + 300), (y = p.y + sibs * 110);
    } else if (childNotes.length) {
      const c = posOf(childNotes[0]);
      (x = c.x - 300), (y = c.y);
    }
    if (at && !parentNotes.length) ((x = at.x), (y = at.y));
    // 置いてある物と重ならない所へ
    const taken = items.map((i) => ({ x: i.x, y: i.y, w: 200, h: 60 }));
    for (let k = 0; k < 50 && taken.some((r) => Math.abs(r.x - x) < 200 && Math.abs(r.y - y) < 60); k++) y += 70;
    const id = this.vault.create({ type: "note", title: `${ymd}-${kind}`, group: day, x, y }).id;
    // 上位のノート 1 枚からだけ線を引く(全部へ自動ではつながない)
    if (parentNotes[0]) this.vault.addLink(parentNotes[0], id);
    if (childNotes.length && !parentNotes.length && !findRecordNote(this.vault, day, kind, id)) for (const c of childNotes) this.vault.addLink(id, c);
    return id;
  }

  /** 日付ボード、または日付ボード内の記録ノートを読んでいるときの起点。 */
  private dayContext(): { date: string; kind?: string } | null {
    if (this.sharedActive) return null;
    const side = this.activeSide();
    const tab = this.tabsOf(side)[this.activeOf(side)];
    const note = tab?.note ? this.vault.get(tab.note) : undefined;
    if (note) {
      const parents = this.vault.parentsOf(note.id).map((id) => isDayGroup(this.vault, id)).filter((day) => day !== null);
      const parsed = parseRecordTitle(note.title);
      const parent = parents.find((day) => day.date === parsed?.date) ?? parents[0];
      return parent ? { date: parent.date, kind: parsed?.kind || note.title } : null;
    }
    return isDayGroup(this.vault, side === "left" ? this.canvas.group : this.peek!.group);
  }

  private updateDayNavigation(): void {
    if (!this.dayNav || !this.canvas || !this.main) return;
    const day = this.dayContext();
    this.dayNav.hidden = !day;
    this.dayTargets = day ? adjacentDays(this.vault, day.date) : [null, null];
    for (const [i, button] of this.dayButtons.entries()) {
      const target = this.dayTargets[i];
      const name = i ? T.dayNext : T.dayPrevious;
      button.disabled = !target;
      const date = target && isDayGroup(this.vault, target)?.date;
      button.title = `${name}${date ? " " + date : ""} (Ctrl+Shift+${i ? "→" : "←"})`;
    }
  }

  private goAdjacentDay(direction: 0 | 1): boolean {
    const day = this.dayContext();
    const target = this.dayTargets[direction];
    if (!day || !target || !this.vault.exists(target)) return false;
    if (this.records) this.closeRecords();
    if (this.paperOpen) this.closePaper();
    const side = this.activeSide();
    const note = day.kind && findRecordNote(this.vault, target, day.kind);
    if (note) {
      const tabs = this.tabsOf(side);
      const open = tabs.findIndex((tab) => tab.note === note);
      if (open >= 0) this.activate(side, open);
      else {
        const i = this.activeOf(side);
        this.dropPopup(side);
        tabs[i].note = note;
        this.activate(side, i);
      }
    } else if (side === "right") this.openPeek(target);
    else this.openGroup(target);
    return true;
  }

  /** Ctrl+D: 今日のグループ(ホーム › 記録 › 年 › 月 › 日)を開く。日記のノートは開かない(2026-11-23 利用者) */
  openToday(): void {
    if (this.records) this.closeRecords();
    this.openGroup(this.todayGroup());
  }
  /** parent の中の、名前が title のグループ(なければ作る。並びは日付順になるよう、下へ足す) */
  private childGroup(parent: string, title: string): string {
    const items = this.vault.itemsOf(parent).filter((i) => !i.ref);
    const hit = items.find((i) => this.vault.get(i.id)?.type === "group" && this.vault.get(i.id)?.title === title);
    if (hit) return hit.id;
    const x = items.length ? Math.min(...items.map((i) => i.x)) : 0;
    const y = items.length ? Math.max(...items.map((i) => i.y)) + 80 : 0;
    return this.vault.create({ type: "group", title, group: parent, x, y }).id;
  }

  private openUpMenu(): void {
    const g = this.canvas.group;
    const name = (id: string) => (id === ROOT_ID ? T.home : this.vault.get(id)?.title || T.untitledGroup);
    const parents = this.vault.parentsOf(g).filter((p) => this.vault.get(p)?.type === "group" || p === ROOT_ID);
    // ↑↓ と Enter、1〜9 の数字でも選べる(2026-11-26 利用者)
    const targets = [...parents, ...(parents.includes(ROOT_ID) ? [] : [ROOT_ID])];
    const items: MenuItem[] = targets.map((p, i) => ({ label: name(p), key: i < 9 ? String(i + 1) : undefined, action: () => this.openGroup(p) }));
    if (!parents.includes(ROOT_ID)) items.splice(parents.length, 0, { separator: true } as MenuItem);
    const r = this.upBtn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, items, { nav: true });
  }
  openGroup(id: string, focusNode?: string): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (this.vault.get(id)?.type !== "group") return;
    this.leaveNoteTab(); // ノートのタブを見ていたら、ボードのタブへ
    this.closePopup();
    if (id !== this.canvas.group) {
      pushHist(this.backStack, this.here());
      this.fwdStack = [];
      this.showGroup(id, "in");
    }
    if (focusNode) this.canvas.centerOn(focusNode);
  }
  /** 今いる場所(グループ・見ている場所・選んでいる物) */
  private here(): Loc {
    return { g: this.canvas.group, v: this.canvas.getView(), sel: [...this.canvas.selection] };
  }
  /** 履歴の場所へ(グループ・見ていた場所・選んでいた物を戻す) */
  private restoreLoc(loc: Loc, anim: "in" | "out"): void {
    const g = this.vault.exists(loc.g) ? loc.g : ROOT_ID;
    if (g !== this.canvas.group) this.showGroup(g, anim);
    if (loc.v) this.canvas.setView(loc.v);
    const sel = (loc.sel ?? []).filter((i) => this.canvas.rectOf(i));
    if (sel.length) this.canvas.setSelection(sel);
    this.updateBar();
  }

  /** 線の設定: 種類ごとに、見本の線と色の見本を並べ、1 つずつ決める(2026-11-24 利用者) */
  lineSettings(): void {
    const rows = h("div", { class: "ls-rows" });
    const fill = () => {
      rows.replaceChildren(
        ...NEW_LINK_KINDS.map((k) => {
          const cur = this.config.edgeColors?.[k] ?? 0;
          const pv = svg("svg", { class: "ls-preview" + (cur ? " c" + cur : ""), viewBox: "0 0 64 14", width: 96, height: 21, "aria-hidden": "true" });
          pv.innerHTML = kindPreview(k);
          const sws = h("div", { class: "ls-sws" });
          for (let c = 0; c <= PRESET_COLORS; c++) {
            const b = h("button", { class: `sw c${c}${c === cur ? " active" : ""}`, title: c ? `${T.color} ${c}` : T.colorNoDefault, "aria-label": `${T.kinds[k]}: ${c ? T.color + " " + c : T.colorNoDefault}` });
            b.addEventListener("click", () => {
              this.setKindColor(k, c);
              fill();
            });
            sws.append(b);
          }
          return h("div", { class: "ls-row", "data-kind": k }, pv, h("span", { class: "ls-name", text: T.kinds[k] }), sws);
        }),
      );
    };
    fill();
    const ok = h("button", { class: "btn primary", text: "OK" });
    const box = h("div", { class: "modal line-settings" }, h("div", { class: "modal-title", text: T.lineSettingsTitle }), h("p", { class: "muted small", text: T.lineSettingsHelp }), rows, h("div", { class: "row-end" }, ok));
    const back = h("div", { class: "backdrop" }, box);
    const close = () => {
      back.remove();
      removeEventListener("keydown", onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") {
        e.stopPropagation();
        close();
      }
    };
    ok.addEventListener("click", close);
    back.addEventListener("mousedown", (e) => e.target === back && close());
    addEventListener("keydown", onKey, true);
    document.body.append(back);
    ok.focus();
  }

  /** 線の種類のいつもの色を変える(アプリの設定に覚える。開いている画面を描き直す) */
  private setKindColor(kind: string, c: number): void {
    const m = { ...(this.config.edgeColors ?? {}) };
    if (c) m[kind] = c;
    else delete m[kind];
    this.config.edgeColors = m;
    api().setConfig({ edgeColors: m });
    for (const cv of [this.canvas, this.peek, this.whole]) cv?.requestRender();
  }

  /** @ の候補: 使ったしるし(マーカー・文字とノートの @)と、時系列記録の種類。よく使う順 */
  tagCandidates(): string[] {
    return allTags(this.vault, this.kinds.map((k) => k.name)).map((t) => t.tag);
  }

  // ---------- 引用から飛ぶ・戻る(2026-11-24 利用者・統合仕様 1) ----------
  // 飛ぶのも履歴に入れる(同じボードの中でも)。飛んだ直後は左下に「↩ 戻る」(押すと Ctrl+← と同じ)
  private returnBtn: HTMLElement | null = null;
  private jumped = false;
  private jumping = false;
  /** 引用の ↗: 元の場所へ。同じボードにあればそこを見せ、無ければ所属しているグループへ */
  jump(target: string, from: string): void {
    if (!this.vault.exists(target)) return;
    const c = this.canvas;
    const here = this.vault.itemPos(c.group, target);
    this.jumping = true;
    try {
      if (here && from !== target) {
        pushHist(this.backStack, this.here());
        this.fwdStack = [];
        c.centerOn(target);
        this.updateBar();
      } else this.goToNode(target, false, true);
    } finally {
      this.jumping = false;
    }
    this.jumped = true;
    this.renderReturn();
  }
  private renderReturn(): void {
    if (!this.jumped || !this.backStack.length) {
      this.returnBtn?.remove();
      this.returnBtn = null;
      return;
    }
    if (!this.returnBtn) {
      this.returnBtn = h("button", { class: "return-btn", title: T.returnTip, text: T.returnBtn });
      this.returnBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      this.returnBtn.addEventListener("click", () => this.back());
    }
    if (this.returnBtn.parentElement !== this.canvas.el) this.canvas.el.append(this.returnBtn);
  }

  private showGroup(id: string, anim: "in" | "out"): void {
    if (!this.jumping && this.jumped) {
      // ほかの方法で移ったら、戻るボタンは消す
      this.jumped = false;
      this.renderReturn();
    }
    this.canvas.show(id, this.state.views[id] ?? null, anim);
    if (this.whole) {
      // 全体の画面(右)は、左の画面と同じグループを見せる
      this.whole.show(id, null);
      this.whole.fitAll();
    }
    this.state.lastGroup = id;
    this.saveState();
    this.updateBar();
    this.renderSideSoon();
  }
  back(): void {
    const loc = this.backStack.pop();
    if (!loc) return;
    pushHist(this.fwdStack, this.here());
    this.restoreLoc(loc, "out");
    this.jumped = false;
    this.renderReturn();
  }
  /** ← / → の右クリック: 履歴の一覧。近い順。押すとそこまで一度に戻る/進む */
  private historyMenu(anchor: HTMLElement, dir: "back" | "fwd"): void {
    const stack = dir === "back" ? this.backStack : this.fwdStack;
    // ブラウザと同じく、近いものから決まった数だけ(古い分は「ほか N 件」)
    const all = [...stack].reverse();
    const items: MenuItem[] = all.slice(0, HISTORY_MENU).map((loc, i) => ({
      label: this.groupName(loc.g),
      action: () => {
        const from = dir === "back" ? this.backStack : this.fwdStack;
        const to = dir === "back" ? this.fwdStack : this.backStack;
        let cur = this.here(); // 途中は表示せずに通り過ぎる
        for (let k = 0; k <= i && from.length; k++) {
          pushHist(to, cur);
          cur = from.pop()!;
        }
        this.restoreLoc(cur, dir === "back" ? "out" : "in");
      },
    }));
    if (all.length > HISTORY_MENU) items.push({ separator: true } as MenuItem, { label: T.historyMore(all.length - HISTORY_MENU), disabled: true } as MenuItem);
    if (!items.length) items.push({ label: T.historyEmpty, disabled: true } as MenuItem);
    const r = anchor.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, items);
  }
  /** ↑ の右クリック: 上のグループの一覧(親、その親…ホームまで。近い順。字下げで段を示す) */
  private ancestorMenu(anchor: HTMLElement = this.upBtn): void {
    const items: MenuItem[] = [];
    const seen = new Set<string>([this.canvas.group]);
    let level = [this.canvas.group];
    for (let depth = 0; level.length && depth < 20; depth++) {
      const next: string[] = [];
      for (const g of level)
        for (const p of this.vault.parentsOf(g)) {
          if (seen.has(p) || (p !== ROOT_ID && this.vault.get(p)?.type !== "group")) continue;
          seen.add(p);
          next.push(p);
          items.push({ label: "　".repeat(depth) + this.groupName(p), action: () => this.openGroup(p) });
        }
      level = next;
    }
    if (!items.length) items.push({ label: T.historyEmpty, disabled: true } as MenuItem);
    const r = anchor.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, items);
  }
  private groupName(id: string): string {
    return id === ROOT_ID ? T.home : this.vault.get(id)?.title || T.untitledGroup;
  }

  forward(): void {
    const loc = this.fwdStack.pop();
    if (!loc) return;
    pushHist(this.backStack, this.here());
    this.restoreLoc(loc, "in");
    this.jumped = false;
    this.renderReturn();
  }
  /** そのノード(が含まれるグループ)へ移る。home = 引用ではなく、所属しているグループへ */
  private goToBacklink(side: Side, group: string, id: string, body: boolean): void {
    if (side === "right" && this.peek) this.openPeek(group, id);
    else this.openGroup(group, id);
    if (body) this.openBody(id, { pane: side });
  }

  /**
   * ショートカットのキーボードの絵(2026-11-30 利用者「? から見れるショートカットが見づらい」)。
   * Ctrl・Ctrl+Shift・Alt・キーだけ の段を切り替えると、キーの上に何をするかが出る。押す(乗せる)と下に説明
   */
  private keyboardMap(): HTMLElement {
    const MODS = ["Ctrl", "Shift", "Alt"];
    type Hit = { desc: string };
    const layers = new Map<string, Map<string, Hit[]>>();
    const norm = (k: string) => (k.length === 1 ? k.toUpperCase() : k);
    for (const sec of localizedShortcuts(languageOfBrowser()))
      for (const it of sec.items)
        for (const [ci, chord] of it.keys.entries()) {
          // 「A / B」の書き方で押し方が 2 つなら、説明も「/」で分ける(Ctrl+Tab 次 / Ctrl+Shift+Tab 前)
          const parts = it.desc.split("/");
          const desc = parts.length === it.keys.length ? parts[ci].trim() : it.desc;
          const mods = chord.filter((k) => MODS.includes(k));
          const rest = chord.filter((k) => !MODS.includes(k));
          if (rest.length !== 1) continue;
          const layer = MODS.filter((m) => mods.includes(m)).join("+");
          const key = norm(rest[0]);
          const m = layers.get(layer) ?? layers.set(layer, new Map()).get(layer)!;
          (m.get(key) ?? m.set(key, []).get(key)!).push({ desc });
        }
    const short = (d: string) => {
      const s = d.split(/[(（・、。/]/)[0].trim();
      return [...s].length > 9 ? [...s].slice(0, 8).join("") + "…" : s;
    };
    const ROWS = [
      ["Esc", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
      ["Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\"],
      ["A", "S", "D", "F", "G", "H", "J", "K", "L", "Enter"],
      ["Z", "X", "C", "V", "B", "N", "M", ",", ".", "/"],
      ["Home", "Delete", "Backspace", "←", "↑", "↓", "→", "PageUp", "PageDown"],
    ];
    const tabs: [string, string][] = [["Ctrl", "Ctrl"], ["Ctrl+Shift", "Ctrl+Shift"], ["Alt", "Alt"], ["", T.keysAlone]];
    let layer = "Ctrl";
    const board = h("div", { class: "kb-board" });
    const caption = h("div", { class: "kb-caption", text: T.keysHint });
    const tabBtns = tabs.map(([l, label]) => {
      const b = h("button", { type: "button", class: "kb-tab", text: label, "aria-pressed": String(l === layer) });
      b.addEventListener("click", () => {
        layer = l;
        tabBtns.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        draw();
      });
      return b;
    });
    const draw = () => {
      const m = layers.get(layer) ?? new Map<string, Hit[]>();
      board.replaceChildren(
        ...ROWS.map((row, ri) =>
          h(
            "div",
            { class: "kb-row r" + ri },
            ...row.map((k) => {
              const hits = m.get(k) ?? [];
              const key = h("button", { type: "button", class: "kb-key" + (hits.length ? " used" : "") + (k.length > 2 ? " wide" : "") }, h("span", { class: "kb-cap", text: k }), h("span", { class: "kb-what", text: hits.length ? short(hits[0].desc) : "" }));
              const show = () => (caption.textContent = hits.length ? `${layer ? layer + "+" : ""}${k}: ${hits.map((x) => x.desc).join(" / ")}` : T.keysHint);
              key.addEventListener("mouseenter", show);
              key.addEventListener("focus", show);
              key.addEventListener("click", show);
              return key;
            }),
          ),
        ),
      );
    };
    draw();
    return h("div", { class: "kb-map" }, h("div", { class: "kb-tabs", role: "group" }, ...tabBtns), board, caption);
  }

  goToNode(id: string, openBody: boolean, home = false, anchor?: string, pane: "left" | "right" = "left"): void {
    if (!this.vault.exists(id)) return;
    // もう左右のどちらかのタブで開いているノートなら、そのタブを見せる(2026-11-26 修正14)
    if (openBody && this.vault.get(id)?.type === "note") {
      for (const side of ["left", "right"] as Side[]) {
        if (side === "right" && !this.peek) continue;
        const i = this.tabsOf(side).findIndex((t) => t.note === id);
        if (i < 0) continue;
        if (i !== this.activeOf(side)) this.activate(side, i);
        const p = side === "left" ? this.popup : this.popupR;
        if (anchor) p?.scrollToAnchor(anchor);
        else p?.focus();
        return;
      }
    }
    let g = this.canvas.group;
    const here = this.vault.itemPos(g, id);
    if (!here || (home && here.ref)) {
      const parents = this.vault.parentsOf(id);
      g = parents.includes(ROOT_ID) ? ROOT_ID : parents.sort()[0] ?? ROOT_ID;
    }
    this.openGroup(g, id);
    if (home) {
      this.canvas.renderNow();
      this.canvas.setSelection([id]); // 引用元へ飛んだときは、そのノードを選んでおく
    }
    if (openBody) this.openBody(id, { anchor, pane: pane === "right" && this.peek ? "right" : "left" });
  }

  // ---------- ポップアップ ----------
  openBody(id: string, opts: { pane?: "left" | "right"; anchor?: string } = {}): void {
    if (!this.vault.exists(id)) return;
    // 表・チェックリストは大画面で開かない。そのボードへ行って、その場で書く(2026-11-26 修正13)
    const tn = this.vault.get(id)!;
    if (noteKind(tn)) {
      if (opts.pane === "right" && this.peek && this.vault.itemPos(this.peek.group, id)) {
        this.peek.renderNow();
        this.peek.openNote(id);
        return;
      }
      if (!this.vault.itemPos(this.canvas.group, id)) this.goToNode(id, false, true);
      this.canvas.renderNow();
      this.canvas.openNote(id);
      return;
    }
    // ノートは最初から大画面で開く(2026-11-22 利用者の希望)。ほかは小さいポップアップ
    const expanded = this.vault.get(id)!.type === "note";
    // ノートはタブで開く(Obsidian のように。分割していれば押した側に。2026-11-26 修正14)
    if (expanded) return this.openNoteTab(opts.pane === "right" && this.peek ? "right" : "left", id, opts.anchor);
    // 分割しているときは、押した側の画面の中だけに開く(反対側のボード・ノートは見えたまま。2026-11-26 修正14)
    const right = opts.pane === "right" && !!this.peek && !!this.peekWrap;
    const cv = right ? this.peek! : this.canvas;
    this.dropPopup(right ? "right" : "left");
    cv.commitDraft("esc");
    const pop = new BodyPopup(
      {
        vault: this.vault,
        goToGroup: (g, focus) => (right ? this.openPeek(g, focus) : this.openGroup(g, focus)),
        goToNode: (n, ob, anchor) => this.goToNode(n, ob, false, anchor, right ? "right" : "left"),
        closedEditor: () => {
          if (right) {
            if (this.popupR === pop) this.popupR = null;
          } else if (this.popup === pop) this.popup = null;
          cv.el.focus();
        },
        openSearch: () => this.search(),
        anchorPassage: (c) => this.anchorPassage(c),
      },
      id,
      right ? this.peekWrap! : this.leftPane,
      expanded,
    );
    if (right) this.popupR = pop;
    else this.popup = pop;
    if (opts.anchor) pop.scrollToAnchor(opts.anchor);
  }
  /** ノートの文章を引用するとき、そのノートのコピーした所に目印を付ける(開いていればその画面で、なければファイルの本文に) */
  anchorPassage(c: PassageClip): string | null {
    const open = [this.popup, this.popupR].find((p) => p?.id === c.note);
    if (open) return open.anchorRange(c);
    const n = this.vault.get(c.note);
    if (!n) return null;
    const r = anchorIn(parseMarkdown(n.body), c, n.body === c.body);
    if (!r) return null;
    if (r.changed) this.vault.setBody(c.note, serializeMarkdown(r.doc));
    return r.anchor;
  }
  /** 引用の文字を押した: 元のノートのその所を開く。分割していれば、押した側に */
  private openCite(note: string, anchor: string, pane: "left" | "right"): void {
    const open = [this.popup, this.popupR].find((p) => p?.id === note);
    if (open) return open.scrollToAnchor(anchor);
    this.openBody(note, { pane, anchor: anchor || undefined });
  }
  /** キャンバスの上でそのまま書く編集欄(チェックリスト・表) */
  private editInline(id: string, mount: HTMLElement, done: () => void): { close(): void; focus(): void } {
    this.closePopup();
    const ed = new BodyPopup(
      { vault: this.vault, goToGroup: (g, focus) => this.openGroup(g, focus), goToNode: (n, ob) => this.goToNode(n, ob), closedEditor: done, openSearch: () => this.search() },
      id,
      mount,
      false,
      true,
    );
    return { close: () => ed.close(), focus: () => ed.focus() };
  }
  /** 小さなポップアップを閉じる(ノートのタブは閉じない) */
  private closePopup(): void {
    if (this.popupTab.left) return;
    this.popup?.close();
    this.popup = null;
  }

  // ---------- 検索・引く・右の欄・設定 ----------
  async search(): Promise<void> {
    const r = await openPicker(this.vault, { title: T.searchTitle, mode: "search" });
    if (!r || !("id" in r)) return;
    const n = this.vault.get(r.id);
    if (r.newTab) {
      // Ctrl+Enter・Ctrl+クリック: 新しいタブで開く(グループはその中、ほかはそれのあるグループ)
      if (n?.type === "group") return this.newTab(r.id);
      const ps = this.vault.parentsOf(r.id);
      return this.newTab(ps.includes(ROOT_ID) ? ROOT_ID : ps.sort()[0] ?? ROOT_ID, true, r.id);
    }
    // 分割の右側を使っているときは、右側で移る(2026-11-26 修正14)
    if (this.peek && this.main.dataset.active === "right") {
      if (n?.type === "group") this.openPeek(r.id);
      else this.openBeside(r.id);
      return;
    }
    if (n?.type === "group") this.openGroup(r.id);
    else this.goToNode(r.id, false);
  }

  private updateDrawTitle(): void {
    this.btnDraw.title = T.drawMenu;
  }
  private saveDraw(): void {
    this.config.draw = this.draw;
    api().setConfig({ draw: this.draw });
    this.updateDrawTitle();
  }
  openDraw(tab?: "tarot" | "iching" | "prompt" | "settings"): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (drawMenuOpen()) {
      closeDrawMenu();
      return;
    }
    const lastTab = this.draw.last.k === "iching" ? "iching" : this.draw.last.k.startsWith("prompt") ? "prompt" : "tarot";
    openDrawMenu(this.btnDraw.parentElement!, this.draw, tab ?? lastTab, this.canvas.selection.size === 1, (k, q) => this.doDraw(k, q), () => this.saveDraw(), {
      sets: () => this.customSets,
      save: (sets) => {
        this.customSets = sets;
        setCustomPromptSets(sets);
        void api().writeApp(CUSTOM_FILE, JSON.stringify({ sets }, null, 2));
        this.canvas.renderNow();
      },
    });
  }
  drawAgain(): void {
    this.doDraw(this.draw.last, "");
  }
  private doDraw(k: DrawKind, question: string): void {
    if (!(k.k === "tarot" && k.blank)) {
      this.draw.last = k;
      this.saveDraw();
    }
    const anchor = this.canvas.selection.size === 1 ? [...this.canvas.selection][0] : null;
    const ids = runDraw(
      { vault: this.vault, group: this.canvas.group, center: this.canvas.visibleCenter(), anchor, spotNear: (id) => this.canvas.spot(id), obstacles: this.canvas.obstacles() },
      this.draw,
      k,
      question,
    );
    this.canvas.renderNow();
    this.canvas.setSelection(ids.length === 1 ? ids : []);
    this.canvas.ensureVisible(ids);
  }

  private restoreSideTab(): void {
    if (this.sidePrevTab && this.side.tab === "detail") this.side.setTab(this.sidePrevTab, false);
    this.sidePrevTab = null;
  }
  /** 右の欄が見えているか(手で開いた分 + カードを選んで自動で開いた分) */
  private sideVisible(): boolean {
    return this.state.graphOpen || this.sideAuto;
  }
  private applySide(): void {
    this.main.classList.toggle("side-open", this.sideVisible());
    if (this.sideVisible()) requestAnimationFrame(() => this.side.render());
  }
  /** 手での開閉。自動で開いているときに押すと閉じる */
  toggleSide(open?: boolean): void {
    this.state.graphOpen = open ?? !this.sideVisible();
    this.sideAuto = false;
    this.sidePrevTab = null;
    this.applySide();
    this.saveState();
  }

  // ---------- 横の画面 ----------
  /** 右の画面(分割)を作る。タブはまだ入れない(2026-11-26 修正14: 右にもタブの列) */
  private ensureRight(): void {
    if (this.whole) this.closeWhole();
    if (!this.peek) {
      const up = h("button", { class: "tbtn pane-up", title: T.upMenu, "aria-label": T.upMenu, text: "↑" });
      up.addEventListener("click", () => this.peekUp(up));
      const close = h("button", { class: "tbtn peek-close", title: T.besideClose, "aria-label": T.besideClose, text: "×" });
      close.addEventListener("click", () => this.closePeek());
      this.rStrip = h("div", { class: "pane-tabs", role: "tablist" });
      this.bindStrip(this.rStrip, "right");
      const head = h("div", { class: "pane-head" }, up, this.rStrip, close);
      this.peekWrap = h("div", { class: "pane peek" }, head);
      this.bindPaneDrop(this.peekWrap, "right");
      this.peekWrap.addEventListener("pointerdown", () => this.setActivePane("right"), true);
      this.splitBar = h("div", { class: "split-bar", title: T.splitBarTip });
      this.splitBar.addEventListener("pointerdown", (e) => this.dragSplit(e));
      this.splitBar.addEventListener("dblclick", () => this.setSplit(0.5));
      this.leftPane.after(this.splitBar, this.peekWrap);
      this.main.classList.add("split");
      this.setSplit(this.state.splitRatio ?? 0.5);
      this.peek = new Canvas(
        {
          vault: this.vault,
          kindColor: (k: string) => this.config.edgeColors?.[k] ?? 0,
          openGroup: (id) => this.openPeek(id),
          openBody: (id) => this.openBody(id, { pane: "right" }),
          anchorPassage: (c) => this.anchorPassage(c),
          openCite: (note, anchor) => this.openCite(note, anchor, "right"),
          editInline: (id, mount, done) => this.editInline(id, mount, done),
          goToNode: (id) => this.openBeside(id),
          goToBacklink: (group, id, body) => this.goToBacklink("right", group, id, body),
          pickGroup: async (title) => {
            const r = await openPicker(this.vault, { title, mode: "group" });
            return r && "id" in r ? r.id : null;
          },
          cardHover: (id, e) => cardTip(this.vault, id, e),
          onViewChange: (g, v) => {
            this.state.views[g] = v;
            this.saveState();
          },
          onSelectionChange: () => {},
          dropOutside: (ids, cx, cy, link) => this.dropInto(this.peek!, this.canvas, ids, cx, cy, link),
          dragOutside: (ids, cx, cy) => this.dragOver(this.canvas, cx, cy, ids),
          quoteToOther: (ids) => this.quoteAcross(this.peek!, this.canvas, ids),
          hasOther: () => true,
          openBeside: (id) => this.openInTab(id),
          extraEmptyMenu: (g, x, y) => this.dayMenu(g, x, y),
        extraNodeMenu: (ids) => this.attentionMenu(ids),
          groupTree: (id, el) => showGroupTree(this.vault, id, el, (g) => this.openPeek(g)),
          openFile: (rel) => void api().openAsset(rel),
          openPaper: (pid) => this.togglePaper(pid),
        },
        this.peekWrap,
      );
      this.peek.el.classList.add("peek-canvas");
      this.peekNew = true; // まだ何も見せていない(グループが同じでも一度は描く)
      this.peek.setBacklinksMode(this.backlinksMode);
      this.peek.el.addEventListener("focusin", () => this.setActivePane("right"));
      this.peek.el.addEventListener("pointerdown", () => this.setActivePane("right"));
    }
  }
  /** 右の画面で、そのグループを見せる(右が無ければ作る。右でノートのタブを見ていれば、ボードのタブへ) */
  private openPeek(group: string, focus?: string): void {
    this.ensureRight();
    const peek = this.peek!;
    this.syncTab();
    if (!this.rtabs.length) {
      this.rtabs = [{ group, back: [], fwd: [] }];
      this.ractive = 0;
    } else if (this.rtabs[this.ractive]?.note) {
      let k = -1;
      for (let j = this.ractive - 1; j >= 0 && k < 0; j--) if (!this.rtabs[j].note) k = j;
      for (let j = this.ractive + 1; j < this.rtabs.length && k < 0; j++) if (!this.rtabs[j].note) k = j;
      if (k < 0) {
        this.rtabs.splice(this.ractive + 1, 0, { group, back: [], fwd: [] });
        k = this.ractive + 1;
      }
      this.ractive = k;
    }
    this.rtabs[this.ractive].group = group;
    this.dropPopup("right");
    if (this.peekNew || peek.group !== group || !peek.el.isConnected) peek.show(group, this.state.views[group] ?? null);
    else peek.requestRender();
    this.peekNew = false;
    if (focus) {
      peek.renderNow();
      peek.centerOn(focus);
      peek.setSelection([focus]);
    }
    this.syncTab();
  }
  private updatePeekTitle(): void {
    if (!this.peek) return;
    this.peekWrap?.querySelector<HTMLButtonElement>(".pane-up")?.toggleAttribute("disabled", this.peek.group === ROOT_ID);
  }
  /** 分割をやめる(右のタブは閉じる) */
  closePeek(): void {
    this.dropPopup("right");
    this.peek?.commitDraft("esc");
    this.peekWrap?.remove();
    this.splitBar?.remove();
    this.splitBar = null;
    this.main.classList.remove("split");
    this.leftPane.style.flex = "";
    this.setActivePane("left");
    this.peek = null;
    this.peekWrap = null;
    this.peekTitle = null;
    this.rStrip = null;
    this.rtabs = [];
    this.ractive = 0;
    this.state.peekGroup = null;
    this.syncTab();
    this.canvas.el.focus({ preventScroll: true });
  }
  /** 「まわり」: この画面のまま、つながりを外へ広げて見る(外の物は見るだけ。ドラッグで引用) */
  private savedScope(): number {
    const s = this.state.islandScope;
    return s === null ? Infinity : typeof s === "number" ? s : 1;
  }
  private saveScope(n: number): void {
    this.state.islandScope = isFinite(n) ? n : null;
    this.saveState();
  }
  toggleSurround(on = !this.canvas.surround): void {
    this.canvas.scope = this.savedScope();
    this.canvas.setSurround(on);
    document.querySelector(".tbtn.surround-btn")?.classList.toggle("on", on);
    this.state.surround = on;
    this.saveState();
    if (on) this.canvas.fitAll();
  }

  // ---------- 全体の画面(見るだけ) ----------
  // ---------- スマホ(BURESUTO のスマホ用アプリ。USB。2026-11-28) ----------
  // vault は開いたあとで決まるので、そのつど読む
  readonly phone: PhoneSync = new PhoneSync({
    get vault() {
      return app.vault;
    },
    dayGroupFor: (ymd) => this.dayGroupFor(ymd),
    recordNoteFor: (day, ymd, kind) => findRecordNote(this.vault, day, kind) ?? this.ensureRecordNote(day, ymd, kind),
    kindNames: () => this.kinds.map((k) => k.name),
    addKinds: (names) => {
      const add = names.filter((n) => n && n !== "日記" && n !== "メモ" && !this.kinds.some((k) => k.name === n));
      if (add.length) this.saveKinds([...this.kinds, ...add.map((name) => ({ name, parents: [] }))]);
    },
    importPapers: (paths) => {
      if (!paths.length) return;
      if (!this.paperOpen) this.togglePaper();
      void this.paper?.importFiles(paths);
    },
  });
  private phoneMenu(): void {
    const el = document.querySelector(".tbtn.phone-btn") as HTMLElement | null;
    const r = el?.getBoundingClientRect();
    showMenu(r?.left ?? 200, (r?.bottom ?? 40) + 2, [
      { label: T.phonePull, desc: T.phonePullDesc, action: () => void this.phone.pull() },
      {
        label: T.phoneInstall,
        desc: T.phoneInstallDesc,
        action: async () => {
          toast(T.phoneInstalling, 60000);
          const res = await api().phoneInstall();
          toast(res.message, 8000);
        },
      },
    ]);
  }

  // ---------- 共有ボード(みんなで使う。2026-11-28 利用者。質問票 br-1128a) ----------
  // 右上の「共有」から専用タブを開く。自分のタブとの間では Ctrl+C → Ctrl+V / Ctrl+Q が使える。
  // 終わると(開いた人が終える・自分が抜ける)、参加した全員の自分のホームにそのボードが入る
  shared: SharedClient | null = null;
  sharedCanvas: Canvas | null = null;
  private sharedWrap: HTMLElement | null = null;
  private sharedActive = false;
  private sharedPeople: HTMLElement | null = null;
  private sharedInvite: { invite: string | null; lanInvite: string | null; code: string; tunnelError?: string } | null = null;

  /** AI につなぐ(2026-12-03): 道具の呼び出しは、今の保管フォルダと、今見ているボードの本当の大きさで動かす */
  readonly ai = new AiBridge(
    () => this.vault,
    () => this.canvas ?? null,
  );

  private shareMenu(): void {
    const el = document.querySelector(".tbtn.share-btn") as HTMLElement | null;
    const r = el?.getBoundingClientRect();
    const items: MenuItem[] = this.shared
      ? [
          { label: T.shareHead(this.shared.title), heading: true },
          ...(this.shared.host ? [{ label: T.shareShowInvite, action: () => this.showInvite() }] : []),
          { label: this.shared.host ? T.shareEnd : T.shareLeave, desc: this.shared.host ? T.shareEndDesc : T.shareLeaveDesc, danger: true, action: () => void this.endShared() },
          { separator: true, label: "" },
          { label: T.aiMenu, desc: T.aiMenuDesc, action: () => this.ai.showDialog() },
          { label: T.shareMe, action: () => void this.editMe() },
        ]
      : [
          { label: T.shareStart, desc: T.shareStartDesc, action: () => void this.startShare() },
          { label: T.shareJoin, desc: T.shareJoinDesc, action: () => void this.joinShare() },
          { separator: true, label: "" },
          { label: T.aiMenu, desc: T.aiMenuDesc, action: () => this.ai.showDialog() },
          { label: T.shareMe, action: () => void this.editMe() },
        ];
    showMenu(r?.left ?? 200, (r?.bottom ?? 40) + 2, items);
  }
  private static SHARE_COLORS = ["#e5484d", "#f76b15", "#ffb224", "#30a46c", "#12a594", "#0090ff", "#6e56cf", "#d6409f"];
  /** 共有で見せる自分の名前と色(はじめに聞いて、設定に覚える) */
  private async ensureMe(): Promise<Me | null> {
    const c = (this.config as { me?: Me }).me;
    if (c?.pid && c.name) return c;
    return this.editMe();
  }
  private async editMe(): Promise<Me | null> {
    const cur = (this.config as { me?: Me }).me;
    const name = await askText(T.shareNameAsk, cur?.name ?? "");
    if (!name?.trim()) return cur ?? null;
    const pick = await askText(T.shareColorAsk, cur?.color ? T.shareColorNames[App.SHARE_COLORS.indexOf(cur.color)] ?? T.shareColorNames[0] : T.shareColorNames[Math.floor(Math.random() * 8)], T.shareColorNames);
    const k = Math.max(0, T.shareColorNames.indexOf(pick ?? ""));
    const me: Me = { pid: cur?.pid ?? Math.random().toString(36).slice(2, 12), name: name.trim().slice(0, 30), color: App.SHARE_COLORS[k] };
    (this.config as { me?: Me }).me = me;
    api().setConfig({ me });
    return me;
  }
  private async startShare(): Promise<void> {
    if (this.shared) return;
    const me = await this.ensureMe();
    if (!me) return;
    const title = await askText(T.shareTitleAsk, "");
    if (title === null) return;
    toast(T.shareStarting, 30000);
    try {
      const info = await api().shareStart(title.trim() || T.shareUntitled);
      this.sharedInvite = info;
      await this.openShared(info.local, info.code, me, true);
      this.showInvite();
    } catch (e) {
      toast(T.shareFailed((e as Error).message));
    }
  }
  private async joinShare(): Promise<void> {
    if (this.shared) return;
    const me = await this.ensureMe();
    if (!me) return;
    const s = await askText(T.shareJoinAsk, "");
    if (!s) return;
    const p = parseInvite(s);
    if (!p) return void toast(T.shareBadInvite);
    toast(T.shareJoining, 60000);
    try {
      await this.openShared(p.ws, p.code, me, false);
      toast(T.shareJoined((this.shared as SharedClient | null)?.title ?? ""));
    } catch (e) {
      toast(T.shareFailed((e as Error).message));
    }
  }
  /** 招待を見せる(コピーして、LINE などで送る) */
  private showInvite(): void {
    const i = this.sharedInvite;
    if (!i) return;
    const row = (label: string, v: string | null, note?: string) => {
      const inp = h("input", { class: "share-invite", value: v ?? "", readonly: "" }) as HTMLInputElement;
      const copy = h("button", { class: "btn", text: T.copyShort });
      copy.addEventListener("click", () => void navigator.clipboard.writeText(inp.value).then(() => toast(T.shareCopied)));
      return h("div", { class: "share-row" }, h("div", { class: "share-label", text: label }), v ? h("div", { class: "share-line" }, inp, copy) : h("div", { class: "muted small", text: note ?? "" }));
    };
    const ok = h("button", { class: "btn primary", text: "OK" });
    const box = h(
      "div",
      { class: "modal share-modal" },
      h("div", { class: "modal-title", text: T.shareInviteTitle }),
      h("p", { class: "muted small", text: T.shareInviteHelp }),
      row(T.shareInviteOut, i.invite, T.shareNoTunnel(i.tunnelError ?? "")),
      row(T.shareInviteLan, i.lanInvite),
      h("div", { class: "modal-actions" }, ok),
    );
    const back = h("div", { class: "backdrop" }, box);
    ok.addEventListener("click", () => back.remove());
    back.addEventListener("mousedown", (e) => e.target === back && back.remove());
    document.body.append(back);
  }
  private async openShared(url: string, code: string, me: Me, host: boolean): Promise<void> {
    const c = new SharedClient(url, code, me, host);
    await c.connect();
    this.shared = c;
    const title = h("span", { class: "pane-title shared-title", text: "👥 " + (c.title || T.shareUntitled) });
    this.sharedPeople = h("span", { class: "shared-people" });
    const end = h("button", { class: "tbtn shared-end", text: host ? T.shareEndShort : T.shareLeaveShort, title: host ? T.shareEndDesc : T.shareLeaveDesc });
    end.addEventListener("click", () => void this.endShared());
    const inv = host ? h("button", { class: "tbtn", text: T.shareInviteShort, title: T.shareShowInvite }) : null;
    inv?.addEventListener("click", () => this.showInvite());
    const head = h("div", { class: "pane-head" }, title, this.sharedPeople, h("span", { class: "pane-space" }), inv, end);
    this.sharedWrap = h("div", { class: "pane shared-pane" }, head);
    const sc: Canvas = new Canvas(
      {
        vault: c.vault,
        kindColor: (k: string) => this.config.edgeColors?.[k] ?? 0,
        openGroup: () => toast(T.sharedNoGroup),
        openBody: () => toast(T.sharedNoNote),
        goToNode: () => {},
        pickGroup: async () => null,
        cardHover: () => {},
        onViewChange: () => {},
        onSelectionChange: () => {},
        canEditText: (id) => {
          const by = authorOf(c.vault.get(id));
          return !by || by === me.pid;
        },
        nodeDecor: (n, el) => this.decorAuthorAndOrigin(n, el),
        // 自分のボード → 共有ボード: Ctrl+Q は、ほかの人にはふつうの物・自分だけ元へ飛べる(利用者)
        foreignExtra: (src, mode) => (mode === "quote" ? { origin: src.id, originBy: me.pid } : null),
      },
      this.sharedWrap,
    );
    sc.el.classList.add("shared-canvas");
    this.sharedCanvas = sc;
    this.leftPane.after(this.sharedWrap);
    this.showSharedTab(true);
    sc.show(ROOT_ID, null);
    sc.fitAll(true);
    sc.el.addEventListener("pointermove", (e) => {
      const p = sc.toWorld(e.clientX, e.clientY);
      c.sendCursor(p.x, p.y);
    });
    const presence = () => {
      const now = Date.now();
      sc.setPresence(
        [...c.cursors]
          .filter(([pid, p]) => pid !== me.pid && now - p.at < 20000)
          .map(([pid, p]) => {
            const who = c.personOf(pid);
            return { x: p.x, y: p.y, name: who?.name ?? "?", color: who?.color ?? "#888" };
          }),
      );
    };
    c.onCursor = presence;
    c.onPeople = () => {
      this.renderPeople();
      presence();
    };
    c.onEnd = (st) => {
      if (this.shared !== c) return;
      this.saveShared(st ?? boardOf(c.vault), c);
      this.closeShared();
    };
    c.vault.onChange(() => {
      if (this.sharedActive) sc.requestRender();
    });
    this.renderPeople();
  }
  private renderPeople(): void {
    const c = this.shared;
    if (!c || !this.sharedPeople) return;
    this.sharedPeople.replaceChildren(
      ...c.people.map((p) => {
        const chip = h("span", { class: "shared-person", title: p.name + (p.pid === c.me.pid ? T.shareYou : "") }, h("span", { class: "sp-dot" }), p.name);
        chip.style.setProperty("--pc", p.color);
        return chip;
      }),
    );
  }
  /** 書いた人の色と、自分のボードへの引用元を表示する。 */
  private decorAuthorAndOrigin(n: TDNode, el: HTMLElement): void {
    if (typeof n.extra.byColor === "string") {
      const dot = h("span", { class: "by-dot", title: T.shareBy(String(n.extra.byName ?? "?")) });
      dot.style.setProperty("--pc", String(n.extra.byColor));
      el.append(dot);
    }
    this.decorOrigin(n, el);
  }
  /** 元へ飛ぶ(自分が持ち込んだ物。自分の vault にその物があるときだけ) */
  decorOrigin(n: TDNode, el: HTMLElement): void {
    const o = n.extra.origin;
    const mine = !n.extra.originBy || n.extra.originBy === (this.config as { me?: Me }).me?.pid;
    if (typeof o !== "string" || !mine || !this.vault.exists(o) || o === n.id) return;
    const b = h("button", { class: "jump-btn origin-jump", title: T.shareOriginJump, "aria-label": T.shareOriginJump });
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.sharedActive) this.showSharedTab(false);
      this.goToNode(o, false, true);
    });
    el.append(b);
  }
  /** 共有ボード → 自分のボードへ貼るとき(いつも複製。元: 誰・どの共有ボード) */
  sharedPasteExtra(src: TDNode): Record<string, unknown> | null {
    const c = this.shared;
    if (!c || c.vault.get(src.id) !== src) return null;
    const me = (this.config as { me?: Me }).me;
    const ex: Record<string, unknown> = { sharedFrom: c.title, byName: src.extra.byName ?? null, byColor: src.extra.byColor ?? null };
    if (src.extra.origin && src.extra.originBy === me?.pid) ex.origin = src.extra.origin;
    return ex;
  }
  private async endShared(): Promise<void> {
    const c = this.shared;
    if (!c) return;
    this.sharedCanvas?.commitDraft("esc");
    if (c.host) {
      await api().shareStop(); // みんなに「終わり」が届き、それぞれ自分のホームに保存する(自分のところにも届く)
      setTimeout(() => {
        if (this.shared === c) {
          this.saveShared(boardOf(c.vault), c);
          this.closeShared();
        }
      }, 1500);
    } else {
      this.saveShared(boardOf(c.vault), c);
      this.closeShared();
    }
  }
  private openSharedExport(): void {
    const c = this.shared, canvas = this.sharedCanvas;
    if (!c || !canvas) return;
    canvas.commitDraft("esc");
    const r = document.querySelector(".tbtn.export")?.getBoundingClientRect();
    const name = (c.title || T.shareUntitled).replace(/[\\/:*?"<>|]/g, "_");
    const rect = (id: string) => canvas.rectOf(id);
    const save = async (ext: string, content: string) => {
      try {
        const result = await api().exportSave(name + "." + ext, ext === "canvas" ? "JSON Canvas" : "Markdown", [ext], content);
        if (result) toast(T.bookletSaved(result));
      } catch (e) {
        toast(T.saveFailed((e as Error).message));
      }
    };
    showMenu(r?.left ?? 200, (r?.bottom ?? 40) + 2, [
      { label: T.exportCanvas, action: () => void save("canvas", toJsonCanvas(c.vault, ROOT_ID, rect)) },
      { label: T.exportOutline, action: () => void save("md", toOutlineText(c.vault, ROOT_ID, rect)) },
    ]);
  }
  private showSharedTab(active: boolean): void {
    if (active && !this.sharedCanvas) return;
    if (active) this.canvas.commitDraft("esc");
    else this.sharedCanvas?.commitDraft("esc");
    this.sharedActive = active;
    if (this.sharedWrap) this.sharedWrap.hidden = !active;
    this.main.classList.toggle("shared-active", active);
    this.btnPen.classList.toggle("on", active ? !!this.sharedCanvas?.pen.on : this.canvas.pen.on);
    this.updateBar();
    if (active) this.renderTabs(); // updateBar redraws the tabs itself on the private board.
    const canvas = active ? this.sharedCanvas! : this.canvas;
    canvas.el.focus({ preventScroll: true });
    canvas.requestRender();
    if (!active) {
      this.peek?.requestRender();
      this.whole?.requestRender();
    }
  }
  private closeShared(): void {
    this.sharedCanvas?.dispose();
    this.shared?.close();
    this.shared = null;
    this.sharedCanvas = null;
    this.sharedWrap?.remove();
    this.sharedWrap = null;
    this.sharedPeople = null;
    this.sharedInvite = null;
    if (this.sharedActive) this.showSharedTab(false);
    else this.renderTabs();
  }
  /** 共有ボードを、自分のホームに 1 つのグループとして保存する(位置・線・言葉・色・ペン・書いた人のまま) */
  private saveShared(st: BoardState, c: SharedClient): void {
    const me = c.me;
    const day = new Date();
    const ymd = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    const name = `${ymd}-共有-${st.title || T.shareUntitled}`;
    const ids = Object.keys(st.pos).filter((id) => st.nodes[id]);
    let gid = "";
    this.vault.tx(() => {
      const at = this.canvas.group === ROOT_ID ? this.canvas.visibleCenter() : { x: 0, y: 0 };
      gid = this.vault.create({ type: "group", title: name, group: ROOT_ID, x: Math.round(at.x), y: Math.round(at.y) }).id;
      const made = new Map<string, string>();
      const parsed = new Map<string, TDNode>();
      for (const id of ids) {
        let n: TDNode;
        try {
          n = parseNode(st.nodes[id], id);
        } catch {
          continue;
        }
        parsed.set(id, n);
        const p = st.pos[id];
        const nid =
          n.type === "frame"
            ? this.vault.create({ type: "frame", title: n.title, group: gid, x: p.x, y: p.y, size: n.size, color: n.color }).id
            : this.vault.create({ type: "text", title: n.title || T.untitled, group: gid, x: p.x, y: p.y, color: n.color, fill: n.fill }).id;
        made.set(id, nid);
        const ex: Record<string, unknown> = { sharedFrom: st.title, byName: n.extra.byName ?? null, byColor: n.extra.byColor ?? null };
        // 自分が Ctrl+Q で持ち込んだ物は、自分のところでは元へ飛べる(ほかの人にはふつうの物)
        if (typeof n.extra.origin === "string" && n.extra.originBy === me.pid) ex.origin = n.extra.origin;
        this.vault.setExtra(nid, ex);
      }
      for (const [from, n] of parsed)
        for (const l of n.links) {
          const a = made.get(from), b = made.get(l.to);
          if (!a || !b) continue;
          this.vault.addLink(a, b, l.kind);
          if (l.label) this.vault.setLinkLabel(a, b, l.label);
          if (l.color) this.vault.setLinkProps(a, b, { color: l.color });
        }
      for (const s of st.strokes) this.vault.addStroke(gid, { c: s.c, w: s.w, hl: s.hl, p: [...s.p] });
    });
    this.canvas.requestRender();
    toast(T.shareSaved(name), 6000);
  }

  toggleWhole(): void {
    if (this.sharedActive) this.showSharedTab(false);
    if (this.whole) this.closeWhole();
    else this.openWhole();
  }
  private openWhole(): void {
    if (this.peek) this.closePeek();
    const full = h("button", { class: "tbtn whole-full-btn", title: T.wholeFullTip, "aria-label": T.wholeFullTip, text: "⛶" });
    full.addEventListener("click", () => this.main.classList.toggle("whole-full"));
    const fit = h("button", { class: "tbtn", title: T.fitAll, "aria-label": T.fitAll, text: "◎" });
    fit.addEventListener("click", () => this.whole?.fitAll());
    const close = h("button", { class: "tbtn whole-close", title: T.wholeClose, "aria-label": T.wholeClose, text: "×" });
    close.addEventListener("click", () => this.closeWhole());
    const head = h("div", { class: "pane-head" }, h("span", { class: "pane-title whole-title", text: T.wholeTitle }), h("span", { class: "muted small whole-hint", text: T.wholeHint }), h("span", { class: "pane-space" }), fit, full, close);
    this.wholeWrap = h("div", { class: "pane whole-pane" }, head);
    // 右側は、左と同じグループを、そのままの見た目で、まわりのつながりまで広げて見せる(見るだけ)
    const w = new Canvas(
      {
        vault: this.vault,
        kindColor: (k: string) => this.config.edgeColors?.[k] ?? 0,
        openGroup: (g) => {
          this.main.classList.remove("whole-full");
          this.openGroup(g);
        },
        openBody: (id) => this.openBody(id),
        goToNode: (id) => {
          this.main.classList.remove("whole-full");
          this.goToNode(id, false, true);
        },
        pickGroup: async () => null,
        cardHover: (id, e) => cardTip(this.vault, id, e),
        onViewChange: () => {},
        onSelectionChange: () => {},
        dropOutside: (ids, cx, cy, link) => this.dropInto(w, this.canvas, ids, cx, cy, link),
        dragOutside: (ids, cx, cy) => this.dragOver(this.canvas, cx, cy, ids),
        onScopeChange: (n) => this.saveScope(n),
      },
      this.wholeWrap,
    );
    w.scope = this.savedScope();
    w.readOnly = true;
    w.el.classList.add("whole-canvas");
    w.setSurround(true);
    this.whole = w;
    this.splitBar = h("div", { class: "split-bar", title: T.splitBarTip });
    this.splitBar.addEventListener("pointerdown", (e) => this.dragSplit(e));
    this.splitBar.addEventListener("dblclick", () => this.setSplit(0.5));
    this.leftPane.after(this.splitBar, this.wholeWrap);
    this.main.classList.add("split");
    this.setSplit(this.state.splitRatio ?? 0.5);
    w.show(this.canvas.group, null);
    w.fitAll();
  }
  closeWhole(): void {
    this.wholeWrap?.remove();
    this.splitBar?.remove();
    this.splitBar = null;
    this.wholeWrap = null;
    this.whole = null;
    this.main.classList.remove("split", "whole-full");
    this.leftPane.style.flex = "";
    this.canvas.el.focus({ preventScroll: true });
  }
  private wholeTimer: ReturnType<typeof setTimeout> | undefined;
  private wholeSoon(): void {
    if (!this.whole) return;
    clearTimeout(this.wholeTimer);
    this.wholeTimer = setTimeout(() => this.whole?.requestRender(), 200);
  }

  /** 左右どちらを今使っているか(見出しに色を付けるだけ) */
  private setActivePane(p: "left" | "right"): void {
    if (this.main.dataset.active === p) return;
    this.main.dataset.active = p;
    this.updateDayNavigation();
  }
  /** 左の画面の幅の割合(0.2〜0.8) */
  private setSplit(r: number): void {
    const v = Math.min(0.8, Math.max(0.2, r));
    this.leftPane.style.flex = `0 0 ${(v * 100).toFixed(2)}%`;
    this.state.splitRatio = v;
  }
  private dragSplit(e: PointerEvent): void {
    e.preventDefault();
    const bar = this.splitBar!;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("dragging");
    const side = this.main.querySelector<HTMLElement>(".side-panel");
    const move = (ev: PointerEvent) => {
      const r = this.main.getBoundingClientRect();
      const sideW = side && getComputedStyle(side).display !== "none" ? side.getBoundingClientRect().width : 0;
      this.setSplit((ev.clientX - r.left) / Math.max(1, r.width - sideW));
    };
    const up = () => {
      bar.classList.remove("dragging");
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      this.saveState();
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
  }
  /** 右の画面の ↑: 右の画面のまま上のグループへ(所属先が複数なら選ぶ) */
  private peekUp(anchor: HTMLElement): void {
    if (!this.peek || this.peek.group === ROOT_ID) return;
    const parents = this.vault.parentsOf(this.peek.group).filter((p) => this.vault.get(p)?.type === "group" || p === ROOT_ID);
    if (parents.length === 1) return this.openPeek(parents[0]);
    const r = anchor.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, parents.map((p) => ({ label: this.groupName(p), action: () => this.openPeek(p) })));
  }
  private async pickBeside(): Promise<void> {
    const r = await openPicker(this.vault, { title: T.besidePick, mode: "group" });
    if (r && "id" in r) this.openPeek(r.id);
  }
  /** Ctrl+\: 今のタブを反対側へ(分けていなければ、右に分ける) */
  toggleBeside(): void {
    if (this.sharedActive) this.showSharedTab(false);
    this.moveActiveTabAcross();
  }
  /** 新しいタブで開く: グループならその中を、ほかはそれのある所(所属先、なければ引用している所)を開いて選ぶ */
  openInTab(id: string, activate = true): void {
    const n = this.vault.get(id);
    if (!n) return;
    if (n.type === "group") return this.newTab(id, activate);
    const ps = this.vault.parentsOf(id);
    const g = ps.includes(ROOT_ID) ? ROOT_ID : ps.sort()[0] ?? this.vault.quotedBy(id)[0];
    if (g) this.newTab(g, activate, activate ? id : undefined);
  }
  /** 横に開く: グループならその中を、ほかは所属先(なければ引用している所)を開いて、そのノードを見せる */
  openBeside(id: string): void {
    const n = this.vault.get(id);
    if (!n) return;
    if (n.type === "group") return this.openPeek(id);
    const g = this.vault.parentsOf(id)[0] ?? this.vault.quotedBy(id)[0];
    if (g) this.openPeek(g, id);
  }
  /** 反対側の画面の上をドラッグしている間: 落とせる画面に枠、落とす先のノードに印(cx = null で消す) */
  private dragOver(to: Canvas | null, cx: number | null, cy: number, _ids: string[]): boolean {
    const panes = [this.leftPane, this.peekWrap].filter((x): x is HTMLElement => !!x);
    const clear = () => {
      for (const p of panes) p.classList.remove("drop-zone");
      this.canvas.markDropOut(null);
      this.peek?.markDropOut(null);
    };
    if (!to || cx === null) return clear(), false;
    const r = to.el.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return clear(), false;
    (to === this.canvas ? this.leftPane : this.peekWrap)?.classList.add("drop-zone");
    to.markDropOut(to.nodeAtPoint(cx, cy));
    return true;
  }
  /** 右クリックの「反対側の画面に引用する」: 反対側の画面の真ん中あたりに置く */
  private quoteAcross(from: Canvas, to: Canvas, ids: string[]): void {
    const r = to.el.getBoundingClientRect();
    this.dropInto(from, to, ids, r.left + r.width / 2, r.top + r.height / 2, false);
  }

  /** from の画面から to の画面へ落とした: to のグループに引用として置く(すでにあれば置かない)。ノードの上なら線でつなぐ */
  private dropInto(from: { rectOf(id: string): Rect | undefined }, to: Canvas, ids: string[], cx: number, cy: number, link: boolean): boolean {
    const r = to.el.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return false;
    const over = to.nodeAtPoint(cx, cy);
    const p = to.toWorld(cx, cy);
    const base = from.rectOf(ids[0]);
    const placed: string[] = [];
    this.vault.tx(() => {
      for (const id of ids) {
        if (id === to.group || !this.vault.exists(id)) continue;
        const b = from.rectOf(id);
        const x = Math.round(p.x + (b && base ? b.x - base.x : 0));
        const y = Math.round(p.y + (b && base ? b.y - base.y : 0));
        // 画像は引用にせず、ふつうに複製する(大きさもそのまま。2026-11-25 修正11)
        const n = this.vault.get(id)!;
        if (n.type === "text" && n.file && isImageFile(n.file)) {
          const fromGroup = (from as { group?: string }).group;
          const w = fromGroup ? this.vault.itemPos(fromGroup, id)?.w : undefined;
          const copy = this.vault.duplicateImage(id, to.group, x, y, w);
          if (copy) {
            placed.push(copy);
            if (link && over && over !== id) this.vault.addLink(over, copy);
          }
          continue;
        }
        if (!this.vault.itemPos(to.group, id)) this.vault.addRef(to.group, id, x, y);
        placed.push(id);
        if (link && over && over !== id) this.vault.addLink(over, id);
      }
    });
    to.renderNow();
    to.setSelection(placed);
    to.el.focus({ preventScroll: true });
    return true;
  }

  // ---------- 書き出し ----------
  private openExport(): void {
    const el = document.querySelector(".tbtn.export") as HTMLElement | null;
    const r = el?.getBoundingClientRect();
    // 今使っている側の画面。選んでいる物があれば、その範囲だけ(グループ全体は下のメニューから)
    const c = this.peek && this.main.dataset.active === "right" ? this.peek : this.canvas;
    const sel = c.selection.size || c.strokeSel.size ? { ids: [...c.selection], strokes: [...c.strokeSel] } : undefined;
    const go = (k: ExportKind, s?: typeof sel) => () => void exportGroup(this.vault, c.group, c, k, s, this.imageOpts());
    const formats = (s?: typeof sel): MenuItem[] => [
      { label: T.exportMd, action: go("md", s) },
      { label: T.exportPng, action: go("png", s) },
      { label: T.exportJpg, action: go("jpg", s) },
      { label: T.exportHtml, action: go("html", s) },
      { separator: true, label: "" },
      // ほかのアプリと共有しやすい形(2026-11-28)
      { label: T.exportCanvas, desc: T.exportCanvasDesc, action: go("canvas", s) },
      { label: T.exportOutline, desc: T.exportOutlineDesc, action: go("outline", s) },
      { label: T.exportOpml, desc: T.exportOpmlDesc, action: go("opml", s) },
      { separator: true, label: "" },
      { label: T.exportCopy, action: go("copy", s) },
      { label: T.exportCopyOutline, action: go("copyOutline", s) },
      { separator: true, label: "" },
      { label: T.exportQuality, action: () => this.imageSettings() },
    ];
    const items: MenuItem[] = sel
      ? [{ label: T.exportSelHead(sel.ids.length + sel.strokes.length), disabled: true }, ...formats(sel), { separator: true, label: "" }, { label: T.exportWhole, sub: formats() }]
      : formats();
    showMenu(r?.left ?? 200, (r?.bottom ?? 40) + 2, items);
  }

  private imageOpts(): ImageOpts {
    return { ...DEFAULT_IMAGE, ...(this.config.image ?? {}) };
  }
  /** 画像の画質(大きさの倍率・JPEG の品質)。アプリの設定に覚える */
  imageSettings(): void {
    const o = this.imageOpts();
    const scale = h("select", { class: "img-scale" }, ...[1, 2, 3, 4].map((n) => h("option", { value: String(n) }, T.imageScaleOpt(n)))) as HTMLSelectElement;
    scale.value = String(o.scale);
    const q = h("input", { type: "range", min: "50", max: "100", step: "5", class: "img-quality" }) as HTMLInputElement;
    q.value = String(Math.round(o.quality * 100));
    const qv = h("span", { class: "img-qv", text: q.value + "%" });
    q.addEventListener("input", () => (qv.textContent = q.value + "%"));
    const ok = h("button", { class: "btn primary", text: "OK" });
    const cancel = h("button", { class: "btn", text: T.cancel });
    const box = h(
      "div",
      { class: "modal image-settings" },
      h("div", { class: "modal-title", text: T.imageSettingsTitle }),
      h("label", { class: "kind-field" }, h("span", { class: "set-label", text: T.imageScale }), scale),
      h("label", { class: "kind-field" }, h("span", { class: "set-label", text: T.imageQuality }), h("span", { class: "row" }, q, qv)),
      h("p", { class: "muted small", text: T.imageSettingsHelp }),
      h("div", { class: "row-end" }, cancel, ok),
    );
    const back = h("div", { class: "backdrop" }, box);
    const close = () => {
      back.remove();
      removeEventListener("keydown", onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    ok.addEventListener("click", () => {
      const next = { scale: Number(scale.value), quality: Number(q.value) / 100 };
      this.config.image = next;
      api().setConfig({ image: next });
      close();
    });
    cancel.addEventListener("click", close);
    back.addEventListener("mousedown", (e) => e.target === back && close());
    addEventListener("keydown", onKey, true);
    document.body.append(back);
    scale.focus();
  }

  // ---------- ペン ----------
  togglePen(on?: boolean): void {
    if (this.sharedActive && this.sharedCanvas) {
      this.sharedCanvas.setPen({ on: on ?? !this.sharedCanvas.pen.on });
      this.btnPen.classList.toggle("on", this.sharedCanvas.pen.on);
      return;
    }
    this.canvas.setPen({ on: on ?? !this.canvas.pen.on });
    this.renderPenBar();
  }
  private setPen(p: Partial<PenState>): void {
    this.canvas.setPen(p);
    const { on: _on, ...keep } = this.canvas.pen;
    this.config.pen = keep;
    api().setConfig({ pen: keep });
    this.renderPenBar();
  }
  private renderPenBar(): void {
    const p = this.canvas.pen;
    this.btnPen.classList.toggle("on", p.on);
    this.penBar.hidden = !p.on;
    if (!p.on) return;
    // 2026-11-24 統合仕様 9: 絵のボタン(ペン・蛍光ペン・消しゴム)・実際の太さの見本・丸い色。細かな太さは「…」のときだけ
    const ICON: Record<PenState["tool"], string> = {
      pen: '<path d="M5 19l1.2-4.2L16 5l3 3-9.8 9.8z"/><path d="M14 7l3 3"/>',
      hl: '<path d="M7 15l8-10 4 3-8 10z"/><path d="M7 15l-2 4h5l1-2"/>',
      eraser: '<path d="M4 15l8-9 7 6-7 8H8z"/><path d="M8.5 11l6.5 5.5M8 20h11"/>',
    };
    const tool = (t: PenState["tool"], label: string) => {
      const ico = svg("svg", { viewBox: "0 0 24 24", width: 20, height: 20, "aria-hidden": "true" });
      ico.innerHTML = ICON[t];
      const b = h("button", { class: "pb-tool" + (p.tool === t ? " on" : ""), title: label, "aria-label": label, "data-tool": t }, ico);
      b.addEventListener("click", () => this.setPen({ tool: t }));
      return b;
    };
    const presets = [2, 4, 8];
    const sizes = presets.map((w, i) => {
      const b = h("button", { class: "pb-size" + (p.width === w ? " on" : ""), title: `${T.penSize}: ${T.penSizes[i]}`, "aria-label": `${T.penSize}: ${T.penSizes[i]}` }, h("i", { style: `height:${w}px` }));
      b.addEventListener("click", () => this.setPen({ width: w }));
      return b;
    });
    const more = h("button", { class: "pb-more" + (presets.includes(p.width) ? "" : " on"), title: T.penSizeFine, text: presets.includes(p.width) ? "…" : String(p.width) });
    more.addEventListener("click", () => {
      const range = h("input", { type: "range", min: 1, max: 30, value: String(p.width), title: T.penSize }) as HTMLInputElement;
      const num = h("span", { class: "pb-w", text: String(p.width) });
      range.addEventListener("input", () => {
        num.textContent = range.value;
        this.canvas.setPen({ width: +range.value });
      });
      range.addEventListener("change", () => this.setPen({ width: +range.value }));
      range.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        pop.remove();
        this.canvas.el.focus({ preventScroll: true });
      });
      const pop = h("div", { class: "pb-pop" }, range, num);
      this.penBar.append(pop);
      range.focus();
      const off = (e: MouseEvent) => {
        if (pop.contains(e.target as Node)) return;
        pop.remove();
        removeEventListener("mousedown", off, true);
      };
      addEventListener("mousedown", off, true);
    });
    const colors = Array.from({ length: PRESET_COLORS + 1 }, (_, c) => {
      const b = h("button", { class: `sw ink c${c}${p.color === c ? " active" : ""}`, title: c ? `${T.color} ${c}` : T.inkDefault, "aria-label": c ? `${T.color} ${c}` : T.inkDefault });
      b.addEventListener("click", () => this.setPen({ color: c }));
      return b;
    });
    this.penBar.replaceChildren(
      tool("pen", T.penPen), tool("hl", T.penHl), tool("eraser", T.penEraser),
      h("span", { class: "pb-sep" }), ...sizes, more,
      h("span", { class: "pb-sep" }), h("div", { class: "pb-colors" }, ...colors),
    );
    this.penBar.title = T.penExitTip;
  }

  settings(): void {
    const theme = this.config.theme ?? "system";
    const radios = (["system", "light", "dark"] as Theme[]).map((t) => {
      const r = h("input", { type: "radio", name: "theme", value: t });
      r.checked = t === theme;
      r.addEventListener("change", () => this.setTheme(t));
      return h("label", { class: "check" }, r, t === "system" ? T.themeSystem : t === "light" ? T.themeLight : T.themeDark);
    });
    const language = h("select", { "aria-label": "言語 / Language" }, h("option", { value: "ja", text: "日本語" }), h("option", { value: "en", text: "English" }));
    language.value = languageOfBrowser();
    language.addEventListener("change", async () => {
      const next = language.value;
      await this.flushAll();
      localStorage.setItem("buresuto.language", next);
      if (this.shared) return void toast(T.shareLanguageDeferred);
      location.reload();
    });
    const drawSet = h("button", { class: "btn", text: T.drawSettings });
    const lineSet = h("button", { class: "btn", text: T.lineSettings });
    lineSet.addEventListener("click", () => this.lineSettings());
    // 束ねたときの題にする背景の色(しない・1〜8)
    const gtRow = h("div", { class: "swatches gt-swatches", title: T.groupTitleHelp });
    const drawGt = () =>
      gtRow.replaceChildren(
        ...Array.from({ length: PRESET_COLORS + 1 }, (_, c) => {
          const b = h("button", { class: `sw c${c}${groupPrefs.titleFill === c ? " active" : ""}`, title: c ? `${T.fill} ${c}` : T.groupTitleOff, "aria-label": c ? `${T.fill} ${c}` : T.groupTitleOff, "data-gt": String(c) });
          b.addEventListener("click", () => {
            groupPrefs.titleFill = c;
            this.config.groupTitleFill = c;
            api().setConfig({ groupTitleFill: c });
            drawGt();
          });
          return b;
        }),
      );
    drawGt();
    const open = h("button", { class: "btn", text: T.openFolder });
    open.addEventListener("click", async () => {
      const d = await api().chooseVault();
      if (d) {
        await this.flushAll();
        location.reload();
      }
    });
    // バックアップ(2026-12-03): 最後にとった時刻・今とる・フォルダを開く・場所を変える
    const bkState = h("span", { class: "muted small", text: "…" });
    const bkShow = (i: { dir: string; count: number; last: string | null } | null) => {
      if (!i) return;
      const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/.exec(i.last ?? "");
      bkState.textContent = m ? T.backupLast(`${+m[2]}/${+m[3]} ${m[4]}:${m[5]}`, i.count) : T.backupNone;
      bkState.title = i.dir;
    };
    void api().backupInfo().then(bkShow);
    const bkNow = h("button", { class: "btn", text: T.backupNow });
    bkNow.addEventListener("click", async () => {
      bkNow.disabled = true;
      try {
        await this.flushAll();
        const before = (await api().backupInfo())?.last;
        const i = await api().backupNow();
        bkShow(i);
        toast(i.last !== before ? T.backupDone : T.backupSame);
      } catch (e) {
        toast((e as Error).message);
      }
      bkNow.disabled = false;
    });
    const bkOpen = h("button", { class: "btn", text: T.backupOpen });
    bkOpen.addEventListener("click", () => void api().backupOpen());
    const bkChoose = h("button", { class: "btn", text: T.backupChoose });
    bkChoose.addEventListener("click", async () => {
      try {
        bkShow(await api().backupChoose());
      } catch (e) {
        toast((e as Error).message);
      }
    });
    // ショートカットは見出しごとのカードに、キーはキーの形で(2026-11-23 利用者「羅列で見づらい」)
    const isKey = (k: string) => [...k].length <= 6 && !/クリック|ドラッグ|ホイール|ペン|click|wheel|pen/i.test(k);
    const keyRow = (combo: string[]) => h("span", { class: "combo" }, ...combo.flatMap((k, i) => [i ? h("span", { class: "plus", text: "+" }) : null, h(isKey(k) ? "kbd" : "span", { class: isKey(k) ? "" : "act", text: k })]).filter(Boolean) as HTMLElement[]);
    const table = h(
      "div",
      { class: "sc-grid" },
      ...localizedShortcuts(languageOfBrowser()).map((sec) =>
        h(
          "section",
          { class: "sc-card" },
          h("div", { class: "sc-title" }, h("span", { class: "sc-icon", text: sec.icon }), sec.title),
          ...sec.items.map((it) =>
            h("div", { class: "sc-row" }, h("div", { class: "sc-keys" }, ...it.keys.flatMap((c, i) => [i ? h("span", { class: "or", text: "/" }) : null, keyRow(c)]).filter(Boolean) as HTMLElement[]), h("div", { class: "sc-desc", text: it.desc })),
          ),
        ),
      ),
    );
    const keymap = this.keyboardMap();
    const close = h("button", { class: "btn primary", text: "OK" });
    const box = h(
      "div",
      { class: "modal settings wide" },
      h("div", { class: "modal-title", text: T.settingsTitle }),
      h("label", { class: "set-row" }, h("span", { class: "set-label", text: "言語 / Language" }), language),
      h("div", { class: "set-row" }, h("span", { class: "set-label", text: T.theme }), ...radios),
      h("div", { class: "set-row" }, h("span", { class: "set-label", text: T.draw }), drawSet),
      h("div", { class: "set-row" }, h("span", { class: "set-label", text: T.lineSettingsShort }), lineSet),
      h("div", { class: "set-row" }, h("span", { class: "set-label", text: T.groupTitleSet }), gtRow, h("span", { class: "muted small", text: T.groupTitleHelp })),
      h("div", { class: "set-row" }, h("span", { class: "set-label", text: T.vaultLabel }), h("code", { text: this.dir }), open),
      h("div", { class: "set-row backup-row", title: T.backupHelp }, h("span", { class: "set-label", text: T.backupLabel }), bkState, bkNow, bkOpen, bkChoose),
      h("div", { class: "modal-title sub", text: T.shortcutsTitle }),
      keymap,
      table,
      h("p", { class: "muted small", text: T.credits }),
      h("div", { class: "row-end" }, close),
    );
    const back = h("div", { class: "backdrop" }, box);
    const done = () => {
      back.remove();
      removeEventListener("keydown", onKey, true);
    };
    drawSet.addEventListener("click", () => {
      done();
      this.openDraw("settings");
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done();
      }
    };
    addEventListener("keydown", onKey, true);
    close.addEventListener("click", done);
    back.addEventListener("mousedown", (e) => e.target === back && done());
    document.body.append(back);
  }

  // ---------- キー ----------
  private bindKeys(): void {
    addEventListener("mouseup", (e) => {
      if (e.button === 3) this.back();
      if (e.button === 4) this.forward();
    });
    // ファイルを貼り付けると、今使っている画面の真ん中に添付(ノートを書いている間はノートに入る)
    addEventListener("paste", (e) => {
      const files = e.clipboardData?.files;
      const inField = (e.target as Element)?.closest?.("input, textarea, .ProseMirror");
      const rightActive = !!this.peek && this.main.dataset.active === "right";
      if (inField || (!this.sharedActive && ((rightActive ? this.popupR : this.popup) || this.records || this.paperOpen))) return;
      const c = this.sharedActive ? this.sharedCanvas! : rightActive ? this.peek! : this.canvas;
      // Ctrl+C でコピーした物(目印の文字が入っている)は、複製して貼る(引用は Ctrl+Q。2026-11-26 修正14)
      const norm = (t: string) => t.replace(/\r\n/g, "\n").trim();
      if (!files?.length && refClipboard.size && norm(e.clipboardData?.getData("text/plain") ?? "") === norm(refClipboard.mark)) {
        e.preventDefault();
        c.pasteCopies();
        return;
      }
      // 何もない所に文字を貼っても何もしない(表・チェックリストへの貼り付けは、その中で。2026-11-26 修正13)
      if (!files?.length) return;
      e.preventDefault();
      const p = c.visibleCenter();
      void c.attachFilesAt(files, p.x, p.y);
    });
    addEventListener("keydown", (e) => {
      if (document.querySelector(".backdrop") || menuOpen() || drawMenuOpen()) return; // 窓が開いている
      const inField = (e.target as Element)?.closest?.("input, textarea, .ProseMirror");
      const k = e.key.toLowerCase();
      // バックリンクを出す/しまう(2026-11-30 利用者)
      if (e.ctrlKey && e.shiftKey && !e.altKey && k === "b") {
        e.preventDefault();
        this.toggleBacklinks();
        return;
      }
      // 検索は Ctrl+F・ボードの中を探すのは Ctrl+K(2026-11-26 利用者が入れ替え)
      if (e.ctrlKey && !e.shiftKey && k === "f") {
        e.preventDefault();
        if (this.sharedActive) this.showSharedTab(false);
        this.search();
        return;
      }
      // 分割(Ctrl+\\)はノートを書いている間も使える(左右にノートとボードを並べる。2026-11-26 修正14)
      if (e.ctrlKey && e.key === "\\") {
        e.preventDefault();
        this.toggleBeside();
        return;
      }
      // タブ: Ctrl+T 新しいタブ(今のグループ)・Ctrl+W 閉じる・Ctrl+Tab / Ctrl+PageDown 次・Ctrl+Shift+Tab / Ctrl+PageUp 前
      if (e.ctrlKey && !e.shiftKey && k === "t") {
        e.preventDefault();
        this.newTab(undefined, true, undefined, true); // 右端に開く(2026-11-27 利用者)
        return;
      }
      // Ctrl+W・Ctrl+Tab は、今使っている側のタブに(2026-11-26 修正14)
      if (e.ctrlKey && !e.shiftKey && k === "w") {
        e.preventDefault();
        if (this.sharedActive) {
          void this.endShared();
          return;
        }
        const side = this.activeSide();
        this.closeTab(this.activeOf(side), side);
        return;
      }
      if (e.ctrlKey && (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp")) {
        e.preventDefault();
        const side = this.activeSide();
        const n = this.tabsOf(side).length;
        const d = e.key === "PageUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
        if (this.sharedActive || (this.shared && side === "left")) {
          const count = this.tabs.length + 1;
          const current = this.sharedActive ? this.tabs.length : this.activeTab;
          const next = (current + d + count) % count;
          if (next === this.tabs.length) this.showSharedTab(true);
          else this.activate("left", next);
        } else if (n > 1) this.switchTab((this.activeOf(side) + d + n) % n, side);
        return;
      }
      if (this.sharedActive && !(e.ctrlKey && e.key === "/")) {
        if (inField) return;
        const c = this.shared!;
        if (e.key === "Escape" && this.sharedCanvas!.pen.on) this.togglePen(false);
        else if (e.ctrlKey && k === "z") c.vault.undo();
        else if (e.ctrlKey && k === "y") c.vault.redo();
        else if (!this.sharedCanvas!.handleKey(e)) return;
        e.preventDefault();
        return;
      }
      if (e.ctrlKey && (e.key === "[" || e.code === "BracketLeft")) {
        e.preventDefault();
        this.back();
        return;
      }
      if (e.ctrlKey && (e.key === "]" || e.code === "BracketRight")) {
        e.preventDefault();
        this.forward();
        return;
      }
      if (e.ctrlKey && e.shiftKey && !e.altKey && !inField && (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
          this.goAdjacentDay(e.key === "ArrowLeft" ? 0 : 1)) {
        e.preventDefault();
        return;
      }
      // 移動の履歴: Ctrl+← 戻る・Ctrl+→ 進む(統合仕様 1)。書いている最中はふつうのカーソル移動
      if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !inField && !this.paperOpen && !this.records) {
        e.preventDefault();
        const sd = this.activeSide();
        if (e.key === "ArrowLeft" && this.tabsOf(sd)[this.activeOf(sd)]?.note) this.leaveNoteTab(sd); // ノートのタブからはボードへ(タブは残す)
        else if (e.key === "ArrowLeft") this.back();
        else this.forward();
        return;
      }
      if (e.ctrlKey && e.key === "Home") {
        e.preventDefault();
        this.openGroup(ROOT_ID);
        return;
      }
      if (e.key === "Escape" && this.main.classList.contains("whole-full")) {
        e.preventDefault();
        this.main.classList.remove("whole-full");
        return;
      }
      if (e.ctrlKey && k === "j") {
        e.preventDefault();
        this.toggleRecords();
        return;
      }
      if (e.ctrlKey && k === "p") {
        e.preventDefault();
        this.togglePaper();
        return;
      }
      if (e.key === "Escape" && this.paperOpen && !document.fullscreenElement) {
        e.preventDefault();
        this.closePaper();
        return;
      }
      if (this.paperOpen) return; // 紙PKM の画面ではキャンバスのキーを使わない
      if (e.key === "Escape" && this.records && !this.popup) {
        e.preventDefault();
        this.closeRecords();
        return;
      }
      if (e.ctrlKey && k === "d") {
        e.preventDefault();
        this.openToday();
        return;
      }
      if (e.ctrlKey && e.key === "ArrowUp" && !inField) {
        e.preventDefault();
        this.goUp();
        return;
      }
      if (e.ctrlKey && e.key === "/") {
        e.preventDefault();
        this.settings();
        return;
      }
      if (inField) return;
      if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
        e.preventDefault();
        this.back();
        return;
      }
      // Esc ではノート・日記を閉じない(2026-11-27 利用者。閉じるのは Ctrl+W・×、戻るのは Ctrl+←)
      if (e.key === "Escape" && (this.popup || this.popupR)) {
        const side: Side = this.popupR && (this.main.dataset.active === "right" || !this.popup) ? "right" : "left";
        if (this.popupTab[side]) return;
      }

      if (e.key === "Escape" && this.canvas.pen.on) {
        this.togglePen(false);
        return;
      }
      if (e.key === "Escape" && this.sideVisible()) {
        this.toggleSide(false);
        return;
      }
      if (e.ctrlKey && k === "z") {
        e.preventDefault();
        if (!this.vault.undo()) toast(T.undoNothing);
        return;
      }
      if (e.ctrlKey && k === "y") {
        e.preventDefault();
        this.vault.redo();
        return;
      }
      const active = this.peek && this.peek.el.contains(document.activeElement) ? this.peek : this.canvas;
      if (e.key === "Escape" && active === this.peek && !this.peek.selection.size) {
        this.closePeek();
        return;
      }
      if (active.handleKey(e)) {
        e.preventDefault();
        closeMenu();
      }
    });
  }
}

// ホイールクリック(中ボタン)で、選んでいた文字が貼られないようにする(Linux の「選択したものを貼る」。2026-11-26 修正13)。
// 中ボタンでタブを開く・閉じるのは auxclick なので、そのまま使える
let middleUpAt = 0;
addEventListener(
  "mouseup",
  (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    middleUpAt = Date.now();
  },
  true,
);
addEventListener(
  "paste",
  (e) => {
    if (Date.now() - middleUpAt > 400) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);

// Mac では Cmd を Ctrl と同じに扱う(ショートカットは Ctrl で書いてあるので。2026-11-28 Windows・Mac 対応)。
// 本文の中(ProseMirror の Mod-)は、もともと Mac では Cmd
if (/Mac/i.test(navigator.platform)) {
  for (const type of ["keydown", "keyup"] as const)
    addEventListener(
      type,
      (e) => {
        if (e.metaKey && !e.ctrlKey) Object.defineProperty(e, "ctrlKey", { get: () => true });
      },
      true,
    );
}

const app = new App();
(window as unknown as { __app: App }).__app = app; // 画面の試験から中を覗くため
app.boot();
