// vault(利用者が開いたフォルダ)の中身をメモリに持ち、操作の意味(SPEC 3.6)・元に戻す・自動保存を受け持つ。
// ファイルの読み書きそのものは VaultIO に任せる(本番は Electron の main、試験は一時ディレクトリ)。

import { parseNode, serializeNode } from "./frontmatter";
import { ID_RE, newId, nowIso, randomId } from "./ids";
import { Index } from "./indexer";
import { cloneNode, ROOT_ID, ROOT_TITLE, type CardRef, type Link, type Member, type LinkKind, type NodeType, type NoteKind, type SpreadRef, type Stroke, type TDNode } from "./types";

export interface VaultIO {
  /** 一時ファイルに書いてからリネームする。.trash/ に同じ名前があれば消す(復元) */
  write(name: string, content: string): Promise<void>;
  /** .trash/ へ移す */
  trash(name: string, content: string): Promise<void>;
}

export class CycleError extends Error {
  constructor() {
    super("グループの中に、そのグループ自身(またはその親)は入れられません。");
  }
}

export interface FileEntry {
  name: string;
  content: string;
}

type Snap = TDNode | null;
interface UndoEntry {
  before: Map<string, Snap>;
  after: Map<string, Snap>;
}

export interface CreateOptions {
  type: NodeType;
  title?: string;
  body?: string;
  group: string;
  x: number;
  y: number;
  color?: number;
  file?: string;
  paper?: string;
  /** type: text のみ。ノートの文章の引用 */
  cite?: string;
  /** type: note のみ。チェックリスト・表 */
  kind?: NoteKind;
  fill?: number;
  card?: CardRef;
  spread?: SpreadRef;
  size?: { w: number; h: number };
  /** type: alias のみ */
  target?: string;
  id?: string;
}

export function fileNameOf(id: string): string {
  return `${id}.md`;
}

export class Vault {
  readonly nodes = new Map<string, TDNode>();
  readonly index = new Index();
  /** 読み込めなかったファイル(報告用) */
  readonly broken: { name: string; error: string }[] = [];

  private dirty = new Set<string>();
  private onDisk = new Set<string>();
  /** 最後に自分で書いた中身(ファイル監視で自分の書き込みを無視するため) */
  private lastWritten = new Map<string, string>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private editSource: "human" | "ai" = "human";
  private txDepth = 0;
  private txBefore: Map<string, Snap> | null = null;
  private listeners = new Set<(ids: Set<string>) => void>();
  private pendingChanged = new Set<string>();
  private flushing: Promise<void> | null = null;

  constructor(private io: VaultIO, private now: () => string = () => nowIso()) {}

  // ---------- 読み込み ----------

  /** 起動時の全ファイルの走査。根が無ければ作る。どこにも属さないノードは根に入れる */
  load(files: FileEntry[]): void {
    this.nodes.clear();
    this.index.clear();
    this.broken.length = 0;
    for (const f of files) {
      const id = f.name.replace(/\.md$/, "");
      if (id !== ROOT_ID && !ID_RE.test(id)) continue; // buresuto のノードではない .md
      try {
        const n = parseNode(f.content, id);
        this.nodes.set(id, n);
        this.index.update(id, n);
        this.onDisk.add(id);
        this.lastWritten.set(f.name, f.content);
      } catch (e) {
        this.broken.push({ name: f.name, error: (e as Error).message });
      }
    }
    if (!this.nodes.has(ROOT_ID)) {
      const t = this.now();
      const root: TDNode = {
        id: ROOT_ID, title: ROOT_TITLE, type: "group", color: 0, created: t, updated: t,
        members: [], refs: [], strokes: [], links: [], body: "", extra: {},
      };
      this.setRaw(ROOT_ID, root);
    } else if (this.nodes.get(ROOT_ID)!.type !== "group") {
      const r = this.nodes.get(ROOT_ID)!;
      r.type = "group";
      this.setRaw(ROOT_ID, r);
    }
    this.adoptOrphans();
    this.undoStack = [];
    this.redoStack = [];
  }

  /** どこにも属さないノードを根に入れる(読み込み時・外部変更の後) */
  private adoptOrphans(): void {
    const root = this.nodes.get(ROOT_ID)!;
    let k = 0;
    const orphans = [...this.nodes.keys()].filter((id) => id !== ROOT_ID && this.index.parentsOf(id).filter((p) => this.nodes.has(p)).length === 0).sort();
    if (!orphans.length) return;
    const maxY = root.members.reduce((a, m) => Math.max(a, m.y), 0);
    for (const id of orphans) {
      root.members.push({ id, x: (k % 6) * 180, y: maxY + 120 + Math.floor(k / 6) * 90 });
      k++;
    }
    this.setRaw(ROOT_ID, root);
  }

  // ---------- 参照 ----------

  get(id: string): TDNode | undefined {
    return this.nodes.get(id);
  }
  root(): TDNode {
    return this.nodes.get(ROOT_ID)!;
  }
  exists(id: string): boolean {
    return this.nodes.has(id);
  }
  /** 存在する親だけ */
  parentsOf(id: string): string[] {
    return this.index.parentsOf(id).filter((p) => this.nodes.get(p)?.type === "group");
  }
  backlinksOf(id: string): string[] {
    return this.index.backlinksOf(id).filter((p) => this.nodes.has(p));
  }
  /** キャンバスに描くメンバー(存在するものだけ) */
  membersOf(group: string): Member[] {
    const g = this.nodes.get(group);
    if (!g || g.type !== "group") return [];
    return g.members.filter((m) => this.nodes.has(m.id));
  }
  memberPos(group: string, id: string): { x: number; y: number; w?: number } | null {
    const m = this.nodes.get(group)?.members.find((m) => m.id === id);
    return m ? { x: m.x, y: m.y, ...(m.w ? { w: m.w } : {}) } : null;
  }
  /** このグループに引用として置いてあるもの(存在するもの。所属しているものは除く) */
  refsOf(group: string): Member[] {
    const g = this.nodes.get(group);
    if (!g || g.type !== "group") return [];
    return g.refs.filter((m) => this.nodes.has(m.id) && !g.members.some((x) => x.id === m.id));
  }
  /** キャンバスに描くもの全部(所属 + 引用) */
  itemsOf(group: string): (Member & { ref: boolean })[] {
    return [...this.membersOf(group).map((m) => ({ ...m, ref: false })), ...this.refsOf(group).map((m) => ({ ...m, ref: true }))];
  }
  itemPos(group: string, id: string): { x: number; y: number; ref: boolean; w?: number } | null {
    const m = this.memberPos(group, id);
    if (m) return { ...m, ref: false };
    const r = this.nodes.get(group)?.refs.find((m) => m.id === id);
    return r ? { x: r.x, y: r.y, ref: true, ...(r.w ? { w: r.w } : {}) } : null;
  }
  isRefIn(group: string, id: string): boolean {
    return this.itemPos(group, id)?.ref === true;
  }
  /** このノードを引用しているグループ */
  quotedBy(id: string): string[] {
    return this.index.quotedByOf(id).filter((g) => this.nodes.get(g)?.type === "group");
  }
  strokesOf(group: string): Stroke[] {
    const g = this.nodes.get(group);
    return g?.type === "group" ? g.strokes : [];
  }
  /** 両方向のどちらかに線があれば返す */
  findLine(a: string, b: string): { from: string; link: Link } | null {
    const la = this.nodes.get(a)?.links.find((l) => l.to === b);
    if (la) return { from: a, link: la };
    const lb = this.nodes.get(b)?.links.find((l) => l.to === a);
    if (lb) return { from: b, link: lb };
    return null;
  }
  newId(): string {
    return newId((id) => this.nodes.has(id) || this.onDisk.has(id));
  }

  onChange(fn: (ids: Set<string>) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---------- 取引(元に戻すの単位) ----------

  tx<T>(fn: () => T): T {
    if (this.txDepth === 0) this.txBefore = new Map();
    this.txDepth++;
    try {
      return fn();
    } finally {
      this.txDepth--;
      if (this.txDepth === 0) this.commitTx();
    }
  }

  withEditSource<T>(source: "human" | "ai", fn: () => T): T {
    const previous = this.editSource;
    this.editSource = source;
    try {
      return fn();
    } finally {
      this.editSource = previous;
    }
  }

  private recordEdit(node: TDNode, before: Snap, at: string): void {
    const content: Record<string, { before: string; after: string }> = {};
    for (const field of ["title", "body"] as const) {
      const oldText = before?.[field] ?? "";
      if (oldText !== node[field]) content[field] = { before: oldText.slice(0, 1000), after: node[field].slice(0, 1000) };
    }
    const edits = node.extra.recentEdits as Record<string, unknown> | undefined;
    node.updated = at;
    node.extra = {
      ...node.extra,
      ...(!before ? { createdBy: this.editSource } : {}),
      recentEdits: {
        ...edits,
        [this.editSource]: { at, kind: before ? "updated" : "created", content },
      },
    };
  }

  private commitTx(): void {
    const before = this.txBefore!;
    this.txBefore = null;
    const after = new Map<string, Snap>();
    const t = this.now();
    for (const id of before.keys()) {
      const cur = this.nodes.get(id) ?? null;
      const b = before.get(id) ?? null;
      if (cur && b && serializeNode(cur) === serializeNode(b)) {
        before.delete(id);
        continue;
      }
      if (cur) this.recordEdit(cur, b ?? null, t);
      after.set(id, cur ? cloneNode(cur) : null);
      if (cur) this.index.update(id, cur);
    }
    if (after.size) {
      this.undoStack.push({ before, after });
      if (this.undoStack.length > 300) this.undoStack.shift();
      this.redoStack = [];
    }
    this.emit();
  }

  /** 変更する前に呼ぶ。最初の 1 回だけ、元の状態を写す */
  private touch(id: string): void {
    if (!this.txBefore) throw new Error("touch は tx の中で呼ぶ");
    if (!this.txBefore.has(id)) {
      const cur = this.nodes.get(id);
      this.txBefore.set(id, cur ? cloneNode(cur) : null);
    }
    this.dirty.add(id);
    this.pendingChanged.add(id);
  }

  private mut(id: string): TDNode {
    this.touch(id);
    const n = this.nodes.get(id);
    if (!n) throw new Error(`ノードがありません: ${id}`);
    return n;
  }

  /** 取引の外で、元に戻すに積まずに状態を置く(読み込み・外部変更・undo の適用) */
  private setRaw(id: string, n: TDNode | null): void {
    if (n) this.nodes.set(id, n);
    else this.nodes.delete(id);
    this.index.update(id, n);
    this.dirty.add(id);
    this.pendingChanged.add(id);
  }

  private emit(): void {
    if (!this.pendingChanged.size) return;
    const ids = this.pendingChanged;
    this.pendingChanged = new Set();
    for (const fn of this.listeners) fn(ids);
  }

  /** 元に戻すは、キャンバスと所属の操作だけ。本文はポップアップのエディタの履歴に任せ、今の本文を保つ */
  private restoreSnap(id: string, s: Snap): TDNode | null {
    if (!s) return null;
    const n = cloneNode(s);
    const cur = this.nodes.get(id);
    if (cur) n.body = cur.body;
    return n;
  }

  /** 本文の書き換え(元に戻すには積まない。restoreSnap を参照) */
  setBody(id: string, body: string): void {
    const n = this.nodes.get(id);
    if (!n || n.body === body) return;
    const before = { ...n };
    n.body = body;
    this.recordEdit(n, before, this.now());
    this.setRaw(id, n);
    this.emit();
  }

  /** 元に戻すの段の数(整理のつまみで、直前の整理を置き換えてよいかを見る) */
  undoDepth(): number {
    return this.undoStack.length;
  }
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  undo(): boolean {
    const e = this.undoStack.pop();
    if (!e) return false;
    for (const [id, s] of e.before) this.setRaw(id, this.restoreSnap(id, s));
    this.redoStack.push(e);
    this.emit();
    return true;
  }
  redo(): boolean {
    const e = this.redoStack.pop();
    if (!e) return false;
    for (const [id, s] of e.after) this.setRaw(id, this.restoreSnap(id, s));
    this.undoStack.push(e);
    this.emit();
    return true;
  }

  // ---------- 作る・直す ----------

  create(o: CreateOptions): TDNode {
    return this.tx(() => {
      const id = o.id ?? this.newId();
      const t = this.now();
      const n: TDNode = {
        id, title: o.title ?? "", type: o.type, color: o.color ?? 0, created: t, updated: t,
        members: [], refs: [], strokes: [], links: [], body: o.body ?? "", extra: {},
      };
      if (o.card) n.card = { ...o.card };
      if (o.file) n.file = o.file;
      if (o.paper) n.paper = o.paper;
      if (o.cite && o.type === "text") n.cite = o.cite;
      if (o.kind && o.type === "note") n.kind = o.kind;
      if (o.fill) n.fill = o.fill;
      if (o.spread) n.spread = { ...o.spread };
      if (o.type === "frame") n.size = { ...(o.size ?? { w: 240, h: 160 }) };
      if (o.type === "alias" && o.target) n.target = o.target;
      this.touch(id);
      this.nodes.set(id, n);
      this.index.update(id, n);
      this.addToGroup(o.group, id, o.x, o.y);
      return n;
    });
  }

  update(id: string, patch: { title?: string; body?: string; color?: number; fill?: number; cite?: string | null }): void {
    this.tx(() => {
      const n = this.mut(id);
      if (patch.cite !== undefined) {
        if (patch.cite) n.cite = patch.cite;
        else delete n.cite;
      }
      if (patch.title !== undefined) n.title = patch.title;
      if (patch.body !== undefined) n.body = patch.body;
      if (patch.color !== undefined) n.color = patch.color;
      if (patch.fill !== undefined) n.fill = patch.fill || undefined;
    });
  }

  /** 枠の大きさを変える */
  setFrameSize(id: string, w: number, h: number): void {
    this.tx(() => {
      const n = this.mut(id);
      if (n.type !== "frame") return;
      n.size = { w: Math.max(40, Math.round(w)), h: Math.max(30, Math.round(h)) };
    });
  }
  /** 画像(添付の絵)を、引用ではなく別の物として複製する。絵のファイルは同じものを使う(2026-11-25 修正11) */
  duplicateImage(src: string, group: string, x: number, y: number, w?: number): string | null {
    const n = this.nodes.get(src);
    if (!n?.file) return null;
    return this.tx(() => {
      const id = this.create({ type: "text", title: n.title, file: n.file, group, x, y }).id;
      if (w) this.setItemWidth(group, id, w);
      return id;
    });
  }

  setCard(id: string, card: CardRef): void {
    this.tx(() => {
      this.mut(id).card = { ...card };
    });
  }

  move(group: string, positions: { id: string; x: number; y: number }[]): void {
    this.tx(() => {
      const g = this.mut(group);
      for (const p of positions) {
        const m = g.members.find((m) => m.id === p.id) ?? g.refs.find((m) => m.id === p.id);
        if (m) {
          m.x = p.x;
          m.y = p.y;
        }
      }
    });
  }

  // ---------- 線 ----------

  addLink(from: string, to: string, kind: LinkKind = "line"): void {
    if (from === to) return;
    this.tx(() => {
      if (this.findLine(from, to)) return;
      this.mut(from).links.push({ to, kind });
    });
  }
  removeLink(a: string, b: string): void {
    this.tx(() => {
      for (const [x, y] of [[a, b], [b, a]]) {
        const n = this.nodes.get(x);
        if (n && n.links.some((l) => l.to === y)) {
          const m = this.mut(x);
          m.links = m.links.filter((l) => l.to !== y);
        }
      }
    });
  }
  /** 線があれば外し、無ければ引く(ノードからノードへのドラッグ) */
  toggleLink(from: string, to: string, kind: LinkKind = "line"): "added" | "removed" | "none" {
    if (from === to) return "none";
    return this.tx(() => {
      if (this.findLine(from, to)) {
        this.removeLink(from, to);
        return "removed";
      }
      this.addLink(from, to, kind);
      return "added";
    });
  }
  setLinkKind(from: string, to: string, kind: LinkKind): void {
    this.setLinkProps(from, to, { kind });
  }
  /** 線の種類・色・文字の位置・文字の大きさを変える(undefined のものは変えない、null は消す) */
  setLinkProps(from: string, to: string, p: { kind?: LinkKind; color?: number | null; at?: number | null; size?: number | null }): void {
    this.tx(() => {
      const l = this.mut(from).links.find((l) => l.to === to);
      if (!l) return;
      if (p.kind) l.kind = p.kind;
      for (const k of ["color", "at", "size"] as const) {
        const v = p[k];
        if (v === undefined) continue;
        if (v === null || (k === "color" && v === 0)) delete l[k];
        else l[k] = v;
      }
    });
  }
  setLinkLabel(from: string, to: string, label: string): void {
    this.tx(() => {
      const l = this.mut(from).links.find((l) => l.to === to);
      if (!l) return;
      if (label) l.label = label;
      else delete l.label;
    });
  }
  /**
   * 向きを逆にする: リンクを、もう一方のノードの links へ移す。種類・色・文字・文字の位置などはそのまま
   * (文字の位置は線の上の割合なので、逆にすると 1 - at)。逆向きの線がもうあるときは何もしない(false)
   */
  reverseLink(from: string, to: string): boolean {
    const l0 = this.nodes.get(from)?.links.find((l) => l.to === to);
    if (!l0 || this.nodes.get(to)?.links.some((x) => x.to === from)) return false;
    this.tx(() => {
      const a = this.mut(from);
      const l = a.links.find((l) => l.to === to)!;
      a.links = a.links.filter((x) => x !== l);
      const moved: Link = { ...l, to: from };
      if (l.at !== undefined) moved.at = 1 - l.at;
      this.mut(to).links.push(moved);
    });
    return true;
  }

  /** 置いた場所ごとの表示の幅(画像)。w = null で元の大きさ */
  setItemWidth(group: string, id: string, w: number | null): void {
    this.tx(() => {
      const g = this.mut(group);
      const m = g.members.find((m) => m.id === id) ?? g.refs.find((m) => m.id === id);
      if (!m) return;
      if (w === null) delete m.w;
      else m.w = Math.round(w);
    });
  }
  /** 日付グループの @ マーカー(同じものは 1 つだけ) */
  setMarkers(group: string, markers: string[]): void {
    this.tx(() => {
      const g = this.mut(group);
      const list = [...new Set(markers.map((m) => m.replace(/^@/, "").trim()).filter(Boolean))];
      if (list.length) g.markers = list;
      else delete g.markers;
    });
  }

  // ---------- 所属 ----------

  /** child を group に入れてよいか(循環しないか) */
  canContain(group: string, child: string): boolean {
    const g = this.nodes.get(group);
    if (!g || g.type !== "group") return false;
    if (child === ROOT_ID) return false; // 根は、どのグループにも入れられない
    const c = this.nodes.get(child);
    if (c?.type === "group" && this.index.isAncestorOrSelf(child, group)) return false;
    return true;
  }

  /** 入れる: members に足す(元の所属は残る)。すでに入っていれば何もしない */
  addToGroup(group: string, child: string, x: number, y: number, w?: number): void {
    if (!this.canContain(group, child)) throw new CycleError();
    this.tx(() => {
      const g = this.mut(group);
      if (g.members.some((m) => m.id === child)) return;
      g.members.push({ id: child, x, y, ...(w ? { w } : {}) });
      this.index.update(group, g);
    });
  }

  // ---------- 引用 ----------

  /** 引用する: このグループに、ほかの物を見せる(所属はしない)。すでに所属・引用していれば何もしない */
  addRef(group: string, child: string, x: number, y: number, w?: number): boolean {
    const g = this.nodes.get(group);
    if (!g || g.type !== "group" || group === child || !this.nodes.has(child)) return false;
    if (g.members.some((m) => m.id === child) || g.refs.some((m) => m.id === child)) return false;
    this.tx(() => {
      const gm = this.mut(group);
      gm.refs.push({ id: child, x, y, ...(w ? { w } : {}) });
      this.index.update(group, gm);
    });
    return true;
  }

  /** 引用の、このボードでだけの色(undefined = 元の色に戻す)。元のノードは変えない(2026-11-30 修正20) */
  setRefLook(group: string, child: string, look: { color?: number | null; fill?: number | null }): boolean {
    const g = this.nodes.get(group);
    if (!g || !g.refs.some((m) => m.id === child)) return false;
    this.tx(() => {
      const gm = this.mut(group);
      const m = gm.refs.find((r) => r.id === child)!;
      for (const k of ["color", "fill"] as const) {
        if (!(k in look)) continue;
        const v = look[k];
        if (v === null || v === undefined) delete m[k];
        else m[k] = v;
      }
    });
    return true;
  }

  removeRef(group: string, child: string): boolean {
    const g = this.nodes.get(group);
    if (!g || !g.refs.some((m) => m.id === child)) return false;
    this.tx(() => {
      const gm = this.mut(group);
      gm.refs = gm.refs.filter((m) => m.id !== child);
      this.index.update(group, gm);
    });
    return true;
  }

  // ---------- ペンの線 ----------

  addStroke(group: string, s: Omit<Stroke, "id">): Stroke {
    const st: Stroke = { ...s, id: randomId().slice(0, 8), p: [...s.p] };
    this.tx(() => {
      this.mut(group).strokes.push(st);
    });
    return st;
  }
  removeStrokes(group: string, ids: string[]): void {
    if (!ids.length) return;
    this.tx(() => {
      const g = this.mut(group);
      g.strokes = g.strokes.filter((s) => !ids.includes(s.id));
    });
  }
  moveStrokes(group: string, ids: string[], dx: number, dy: number): void {
    if (!ids.length || (!dx && !dy)) return;
    this.tx(() => {
      for (const s of this.mut(group).strokes) {
        if (!ids.includes(s.id)) continue;
        s.p = s.p.map((v, i) => (i % 2 ? v + dy : v + dx));
      }
    });
  }

  /** 外す: このグループから抜く。引用なら引用を外す。所属で、最後の所属なら根に入る。根が最後の所属なら何もしない(false) */
  removeFromGroup(group: string, child: string): boolean {
    if (this.isRefIn(group, child)) return this.removeRef(group, child);
    const parents = this.parentsOf(child);
    if (!parents.includes(group)) return false;
    if (group === ROOT_ID && parents.length === 1) return false;
    this.tx(() => {
      const pos = this.memberPos(group, child)!;
      const g = this.mut(group);
      g.members = g.members.filter((m) => m.id !== child);
      this.index.update(group, g);
      if (this.parentsOf(child).length === 0) this.addToGroup(ROOT_ID, child, pos.x, pos.y);
    });
    return true;
  }

  /** 別のグループへ移す(入れる + 外す)。引用なら、引用を移す */
  moveToGroup(from: string, to: string, child: string, x: number, y: number): void {
    const w = this.itemPos(from, child)?.w; // 画像の大きさは、移しても変えない
    if (this.isRefIn(from, child)) {
      this.tx(() => {
        this.removeRef(from, child);
        this.addRef(to, child, x, y, w);
      });
      return;
    }
    if (!this.canContain(to, child)) throw new CycleError();
    this.tx(() => {
      this.addToGroup(to, child, x, y, w);
      this.removeFromGroup(from, child);
    });
  }

  /** 削除: .trash/ へ。どのグループの members からも消える。グループなら、親を失った中身は根へ */
  trash(ids: string[]): void {
    const targets = ids.filter((id) => id !== ROOT_ID && this.nodes.has(id));
    if (!targets.length) return;
    this.tx(() => {
      const gone = new Set(targets);
      for (const id of targets) {
        for (const p of this.parentsOf(id)) {
          const g = this.mut(p);
          g.members = g.members.filter((m) => m.id !== id);
          this.index.update(p, g);
        }
        // 元が消えたら、引用も消える
        for (const q of this.quotedBy(id)) {
          const g = this.mut(q);
          g.refs = g.refs.filter((m) => m.id !== id);
          this.index.update(q, g);
        }
      }
      for (const id of targets) {
        const n = this.nodes.get(id)!;
        const children = n.type === "group" ? n.members.filter((m) => this.nodes.has(m.id) && !gone.has(m.id)) : [];
        this.touch(id);
        this.nodes.delete(id);
        this.index.update(id, null);
        for (const c of children) {
          if (this.parentsOf(c.id).length === 0) this.addToGroup(ROOT_ID, c.id, c.x, c.y);
        }
      }
    });
  }

  /** 束ねる: 選んだノード(と線)から新しいグループを作り、元の場所にそのグループを置く。引用は引用のまま移る */
  bundle(group: string, ids: string[], title = "", strokeIds: string[] = []): TDNode {
    const picked = ids.filter((id) => id !== ROOT_ID && this.itemPos(group, id));
    const strokes = this.strokesOf(group).filter((s) => strokeIds.includes(s.id));
    if (!picked.length && !strokes.length) throw new Error("束ねるノードがありません");
    return this.tx(() => {
      const pos = picked.map((id) => ({ id, ...this.itemPos(group, id)! }));
      let cx: number, cy: number;
      if (pos.length) {
        cx = pos.reduce((a, p) => a + p.x, 0) / pos.length;
        cy = pos.reduce((a, p) => a + p.y, 0) / pos.length;
      } else {
        const xs = strokes.flatMap((s) => s.p.filter((_, i) => i % 2 === 0));
        const ys = strokes.flatMap((s) => s.p.filter((_, i) => i % 2 === 1));
        cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      }
      cx = Math.round(cx);
      cy = Math.round(cy);
      const g = this.create({ type: "group", title, group, x: cx, y: cy });
      const gm = this.mut(g.id);
      for (const p of pos) (p.ref ? gm.refs : gm.members).push({ id: p.id, x: Math.round(p.x - cx), y: Math.round(p.y - cy), ...(p.w ? { w: p.w } : {}) });
      for (const s of strokes) gm.strokes.push({ ...s, p: s.p.map((v, i) => (i % 2 ? v - cy : v - cx)) });
      // 束ねなかったが、束ねた物と線でつながっていた物は、新しいグループに引用として置く(線が中でも見えるように。
      // 2026-11-23 利用者の希望)。位置は元の並びのまま
      const inside = new Set(picked);
      const outside = new Set<string>();
      for (const id of picked) {
        const n = this.nodes.get(id);
        if (!n) continue;
        for (const o of [...n.links.map((l) => l.to), ...this.index.backlinksOf(id)]) {
          if (!inside.has(o) && o !== g.id && o !== ROOT_ID && this.nodes.has(o) && this.itemPos(group, o)) outside.add(o);
        }
      }
      for (const o of outside) {
        const at = this.itemPos(group, o)!;
        gm.refs.push({ id: o, x: Math.round(at.x - cx), y: Math.round(at.y - cy), ...(at.w ? { w: at.w } : {}) });
      }
      this.index.update(g.id, gm);
      const parent = this.mut(group);
      parent.members = parent.members.filter((m) => !picked.includes(m.id));
      parent.refs = parent.refs.filter((m) => !picked.includes(m.id));
      parent.strokes = parent.strokes.filter((s) => !strokeIds.includes(s.id));
      this.index.update(group, parent);
      return gm;
    });
  }

  /**
   * 引用で新しいグループ(2026-11-24 利用者): 選んだ物はこの画面のまま何も変えず、それを引用した新しいグループを作る。
   * 新しいグループはこの画面の (x, y) に置く。中は元の並びのまま。ペンの線は写しを入れる
   */
  quoteGroup(group: string, ids: string[], x: number, y: number, title = "", strokeIds: string[] = []): TDNode {
    const picked = ids.filter((id) => id !== ROOT_ID && this.itemPos(group, id));
    const strokes = this.strokesOf(group).filter((s) => strokeIds.includes(s.id));
    if (!picked.length && !strokes.length) throw new Error("引用するノードがありません");
    return this.tx(() => {
      const pos = picked.map((id) => ({ id, ...this.itemPos(group, id)! }));
      const xs = [...pos.map((p) => p.x), ...strokes.flatMap((s) => s.p.filter((_, i) => i % 2 === 0))];
      const ys = [...pos.map((p) => p.y), ...strokes.flatMap((s) => s.p.filter((_, i) => i % 2 === 1))];
      const x0 = Math.min(...xs), y0 = Math.min(...ys);
      const g = this.create({ type: "group", title, group, x: Math.round(x), y: Math.round(y) });
      const gm = this.mut(g.id);
      for (const p of pos) gm.refs.push({ id: p.id, x: Math.round(p.x - x0), y: Math.round(p.y - y0), ...(p.w ? { w: p.w } : {}) });
      for (const s of strokes) gm.strokes.push({ ...s, id: randomId().slice(0, 8), p: s.p.map((v, i) => Math.round(i % 2 ? v - y0 : v - x0)) });
      this.index.update(g.id, gm);
      return gm;
    });
  }

  /** 解く: グループを解散。中のノードは、そのグループの親すべてに(グループの位置に)足す */
  unbundle(groupId: string): void {
    const g = this.nodes.get(groupId);
    if (!g || g.type !== "group" || groupId === ROOT_ID) return;
    this.tx(() => {
      const members = this.membersOf(groupId);
      const cx = members.length ? members.reduce((a, m) => a + m.x, 0) / members.length : 0;
      const cy = members.length ? members.reduce((a, m) => a + m.y, 0) / members.length : 0;
      const refs = this.refsOf(groupId);
      const strokes = this.strokesOf(groupId);
      for (const p of this.parentsOf(groupId)) {
        const gp = this.memberPos(p, groupId)!;
        for (const m of members) {
          if (this.memberPos(p, m.id)) continue;
          this.addToGroup(p, m.id, Math.round(gp.x + m.x - cx), Math.round(gp.y + m.y - cy), m.w);
        }
        for (const r of refs) this.addRef(p, r.id, Math.round(gp.x + r.x - cx), Math.round(gp.y + r.y - cy), r.w);
        if (strokes.length) {
          const pm = this.mut(p);
          for (const s of strokes) pm.strokes.push({ ...s, id: randomId().slice(0, 8), p: s.p.map((v, i) => (i % 2 ? v + gp.y - cy : v + gp.x - cx)) });
        }
      }
      this.trash([groupId]);
    });
  }

  // ---------- 保存 ----------

  hasPendingWrites(): boolean {
    return this.dirty.size > 0;
  }

  /** 変更のあったノードを書く(まとめて) */
  async flush(): Promise<void> {
    while (this.flushing) await this.flushing;
    if (!this.dirty.size) return;
    const ids = [...this.dirty];
    this.dirty.clear();
    const run = (async () => {
      for (const id of ids) {
        const name = fileNameOf(id);
        const n = this.nodes.get(id);
        try {
          if (n) {
            const content = serializeNode(n);
            if (this.lastWritten.get(name) === content && this.onDisk.has(id)) continue;
            this.lastWritten.set(name, content);
            await this.io.write(name, content);
            this.onDisk.add(id);
          } else if (this.onDisk.has(id)) {
            const content = this.lastWritten.get(name) ?? "";
            this.lastWritten.delete(name);
            await this.io.trash(name, content);
            this.onDisk.delete(id);
          }
        } catch (e) {
          this.dirty.add(id); // 次の機会に書き直す
          throw e;
        }
      }
    })();
    this.flushing = run;
    try {
      await run;
    } finally {
      this.flushing = null;
    }
  }

  /** 外部のエディタでファイルが変わった(content=null は消えた)。変わったら true */
  /** ノードの付け足しの情報(extra)を足す・消す(null で消す)。2026-11-28 共有(書いた人・元) */
  setExtra(id: string, patch: Record<string, unknown>): void {
    this.tx(() => {
      const n = this.mut(id);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) delete n.extra[k];
        else n.extra[k] = v;
      }
    });
  }

  /**
   * 共有ボードで、ほかの人の変更を入れる(元に戻すには積まない・書いた人には送り返さない。2026-11-28)。
   * nodes = ノードを丸ごと置く/消す(null)。pos = 根のボードの中の位置(null で外す)。strokes = 根のペンの線
   */
  applyRemote(c: { nodes?: [string, TDNode | null][]; pos?: [string, { x: number; y: number; w?: number } | null][]; strokes?: Stroke[]; title?: string }): void {
    for (const [id, n] of c.nodes ?? []) {
      if (id === ROOT_ID) continue;
      this.setRaw(id, n ? cloneNode(n) : null);
    }
    if (c.pos?.length || c.strokes || c.title !== undefined) {
      const root = cloneNode(this.nodes.get(ROOT_ID)!);
      for (const [id, p] of c.pos ?? []) {
        root.members = root.members.filter((m) => m.id !== id);
        if (p) root.members.push({ id, x: p.x, y: p.y, ...(p.w ? { w: p.w } : {}) });
      }
      if (c.strokes) root.strokes = c.strokes.map((s) => ({ ...s, p: [...s.p] }));
      if (c.title !== undefined) root.title = c.title;
      this.setRaw(ROOT_ID, root);
    }
    this.emit();
  }

  applyExternal(name: string, content: string | null): boolean {
    const id = name.replace(/\.md$/, "");
    if (id !== ROOT_ID && !ID_RE.test(id)) return false;
    if (content === null) {
      if (!this.nodes.has(id) || id === ROOT_ID) return false;
      // 自分で .trash/ へ移した直後の通知は、すでにメモリから消えているので上で弾かれる
      this.nodes.delete(id);
      this.index.update(id, null);
      this.onDisk.delete(id);
      this.lastWritten.delete(name);
      this.pendingChanged.add(id);
    } else {
      if (this.lastWritten.get(name) === content) return false;
      let n: TDNode;
      try {
        n = parseNode(content, id);
      } catch {
        return false; // 書きかけで壊れている。次の変更を待つ
      }
      this.nodes.set(id, n);
      this.index.update(id, n);
      this.onDisk.add(id);
      this.lastWritten.set(name, content);
      this.pendingChanged.add(id);
    }
    // 外から変わったものと、元に戻すの写しが食い違わないように、履歴は捨てる
    this.undoStack = [];
    this.redoStack = [];
    this.adoptOrphans();
    this.emit();
    return true;
  }
}
