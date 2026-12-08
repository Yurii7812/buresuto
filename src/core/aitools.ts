// AI につなぐ(2026-12-03 利用者「AIにコネクトして、そのまま全部操作できるように」「エージェントじゃなくても」
// 「画像とかもぽんって」「AIが適宜色んなところに入れられるように」。範囲は保管フォルダ全部)。
// MCP の道具の中身。画面にも Electron にも依存しない(試験は一時的な Vault で)。
// 1 回の道具の呼び出し = 1 回の Ctrl+Z で戻る。
import { estimateTidyLabel, tidyLayout, TIDY_DEFAULTS, type TidyItem } from "./tidy";
import { packIslands } from "./pack";
import { newVersion } from "./versions";
import { addTask, collectTasks, setTaskDone } from "./tasks";
import { phoneSchedule, phoneTasks } from "./phoneagenda";
import { parseDayGroup } from "./records";
import { addInboxMessage, inboxBoard, inboxEntries, inboxReplies, markInboxDone } from "./inbox";
import { DIAGRAM_KINDS, renderDiagram, type DiagramKind } from "./diagram";
import { safeDiagramSvg } from "./freeformsvg";
import { LINK_KINDS, ROOT_ID, type LinkKind, type TDNode } from "./types";
import type { Vault } from "./vault";

export interface OriginalImageInput {
  downloadUrl: string;
  mimeType?: string;
  expectedBytes?: number;
  expectedSha256?: string;
}

export interface VerifiedImage {
  rel: string;
  bytes: number;
  sha256: string;
}

export interface AiHost {
  v: Vault;
  recentReview?: { read(): Promise<string | null>; write(at: string): Promise<void> };
  /** その物の、そのボードでの大きさ(画面に出ていれば本物、無ければ見積もり) */
  size(group: string, id: string): { w: number; h: number };
  labelSize?(text: string, size: number): { w: number; h: number };
  /** URL の画像を取ってきて添付にする。保管フォルダの中の場所(assets/…)を返す */
  fetchImage(url: string): Promise<{ rel: string; name: string }>;
  fetchOriginalImage?(input: OriginalImageInput): Promise<VerifiedImage>;
  /** 図解(add_diagram)の文字の幅を測る。無ければ見積もる */
  textWidth?(s: string, px: number): number;
  /** SVG を白地の JPG(data: URL)にする。無ければ SVG のまま保存する */
  rasterize?(svg: string, width: number, height: number): Promise<string>;
}

export const COLOR_NAMES = ["", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];

/** サーバーが最初に AI へ渡す説明 */
export const AI_INSTRUCTIONS = `BURESUTO is the user's note app: an infinite-canvas brainstorming board (like a mind map).
- Everything lives in "boards" (= groups). The top board is "root" (ホーム). A board can contain items and other boards (nested).
- Item types: "text" (a short label written directly on the canvas — the most common), "note" (a card with a title and a longer markdown body), "board" (a sub-board), and images (a text item with an attached image file).
- Items are connected by lines (links). Lines make the structure; the user's boards are usually trees/maps around a central item.
- Colors 1-8 = red, orange, yellow, green, teal, blue, purple, pink. "fill" is the background color of the text; the user marks genre/category headings with fill 4 (green) and the main hub with fill 1 (red). "color" is the text color.
- The user writes in Japanese. Write new content in Japanese unless asked otherwise.
- Before ANY work (reading for a task, writing, or reorganizing), read the user's manual first: the board titled "AI操作マニュアル" and, inside it, the entry note "ここから読む：AI操作マニュアルの読み方と全体地図" and the numbered "AI向け手順書". read_overview returns them as read_first (id and title) — open those with read_item before anything else, and follow the themed summary notes the entry note points to. If the manual and your habits disagree, the manual wins. Keep the user's words ("私:") apart from your own notes, link new records to related old ones, and never delete a record because it later turns out wrong: add a correction node instead.
- For ChatGPT-generated images the user asks to put in BURESUTO, use attach_original_image with the original file supplied by ChatGPT. If the original is unavailable, report that. Never substitute a preview, resize, re-encode, or invent a file URL.
- Use diagrams generously whenever a picture explains better than text (flows, causes, hierarchies, cycles, comparisons, overlaps, amounts): call add_diagram with a few plain lines; the app draws it locally (nothing is sent outside) and puts the JPG on the board, linked to the item it explains. Keep the text nodes too.
- For custom explanatory diagrams like the diagrams in a chat answer, prefer add_svg_diagram: design a standard SVG with a viewBox, your own shapes, coordinates, curves, arrowheads, text and colors. Combine layouts as needed (not limited to templates). Use concise Japanese labels, readable type, generous margins, restrained semantic colors, and do not overlap text or arrows. The app validates the self-contained SVG, renders it locally to JPG, and saves the SVG source. Use add_diagram for simple automatic layouts. Never send private diagram content to an outside rendering service.
- For other images, use add_items with image_url or image_base64, or upload the bytes to POST <this server URL, /mcp/ replaced by /upload/>?name=x.png and pass the returned "asset" as image_asset.
- If the user says "BURESUTOの修正をやっておいて" (or "ブレストの修正やっといて"): open the board titled "BURESUTOの修正" (the user's change-request board; "BURESUTO" is an older name) and read its node "AI向け：ここから読む". Do the red "修正N" items that are not yet grouped (a "修正N" board means done), lowest number first. Write what you did in a brown (fill 2) child node starting with "AIの対応:". When a 修正N is fully implemented, YOU group it (red heading, its requests and your 対応 nodes) as a board "修正N" and put it into the 完了 frame with place_in_frame (frame id only, no coordinates) — do not ask the user whether it is done. If only checks outside the implementation remain (e.g. real-device testing), still group it and write what remains as "まだ:" inside. Leave partly implemented items open.
- For recent writing, use recent_items. Advance the review checkpoint with mark_recent_items_seen only after reviewing all pages.
- Start with read_overview for the target board, or root if unknown. Search related records with alternatives, a small limit, and compact: true. Read only relevant items. Use list_boards for a whole-vault inventory.
- Batch new items, references and links in add_items. Omit coordinates to lay out only additions automatically.
- Connect every new item to a relevant item in the same call. If no link is supplied, the app links it to its board so it is still reachable.
- When a diary topic grows or at the end of the day, find its existing topic board with compact search. Reuse the same ID with add_items.references for a citation or add_membership for membership. Keep the original in the diary.
- Every tool call is one undo step for the user (Ctrl+Z). Do not delete or move the user's items unless asked.
- Layout is the app's job: never pass x/y. You write short text (one idea per node) and decide meaning: which items belong together (group_items), what each layer says (a one-line summary at the top of each group), and where a decision lives.
- Reading should work top-down: the upper boards hold summaries and references, details sit below. When a hub has more than about 7 children or a board mixes topics, group them by meaning with group_items (with from = the hub and a summary) instead of adding more siblings.
- Before reorganizing an existing board, call new_version on it and reorganize only inside the new version; write what changed in its "何が変わったか:" node.
- Keep each decision in one node: when it changes, update_items that node (link a correction note to it); do not chain new "correction" copies.
- Day boards (記録 › year › month › date) have a center (the date) with five branches: 予定 / 記録 / 相談 / 調べもの / 決定. Put live notes short under 記録 in time order; put the content of consultations and research on the topic's own board and leave only a summary plus a line here.
- On a big board, read_board with brief: true first, then read_item only what you need.
- Tasks are checklist lines on any board; read them with tasks_read, add with task_add (due/time when known), finish with task_done. A task from the inbox goes through task_add.
- "受信箱やって" = sort the inbox: inbox_read, do what each entry asks (tasks, consultations, 修正N, notes on the right board), then inbox_done with where it went and a short reply (the reply is shown on the user's phone). Every entry you handled MUST be marked with inbox_done — never leave one "new" after doing its work. Finish by checking that inbox_done returns remaining_new 0 (or that the remaining ones are ones you deliberately left for the user, and say so).`;

type Json = Record<string, unknown>;
const S = (d: string) => ({ type: "string", description: d });
const N = (d: string) => ({ type: "number", description: d });

export const AI_TOOLS: { name: string; description: string; inputSchema: Json; readOnly?: boolean; _meta?: Json }[] = [
  {
    name: "list_boards",
    description: "List all boards (groups) as a tree: id, title, number of items. Start here to find where things are.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
  },
  {
    name: "read_overview",
    description: "Read a compact board overview: summary nodes, parent identities, and immediate subjects. Defaults to home.",
    inputSchema: { type: "object", properties: { board_id: S("board id (default root)"), limit: N("maximum subjects per page (default 8, max 20)"), offset: N("subject offset") } },
    readOnly: true,
  },
  {
    name: "search",
    description: "Search titles and note bodies. For related records, supply alternate terms and a small limit.",
    inputSchema: { type: "object", properties: {
      query: S("words to match together"),
      alternatives: { type: "array", items: S("another name or spelling"), maxItems: 6 },
      limit: N("max results (1–40)"),
      compact: { type: "boolean", description: "short snippets and parent board titles" },
    }, required: ["query"] },
    readOnly: true,
  },
  {
    name: "read_board",
    description: "Read one board: every item (id, type, title, colors, position x/y = top-left, size w/h, image file) and every line between them. Use board_id \"root\" for the home board.",
    inputSchema: { type: "object", properties: {
      board_id: S("board id"),
      include_bodies: { type: "boolean", description: "also return note bodies (default false: first 200 chars)" },
      brief: { type: "boolean", description: "short list only: id, type and the first 40 characters of each title, plus lines as [from, to]. No positions or bodies. Use it first on big boards, then read_item what you need" },
    }, required: ["board_id"] },
    readOnly: true,
  },
  {
    name: "read_item",
    description: "Read one item fully: title, body, colors, the boards it is in, its lines.",
    inputSchema: { type: "object", properties: { id: S("item id") }, required: ["id"] },
    readOnly: true,
  },
  {
    name: "attach_original_image",
    description: "Save an original ChatGPT-generated PNG or JPEG (up to 15 MiB) to a board using the host-provided file. Returns the item ID, verified byte count and SHA-256. Resending the same file to the same board reuses its item. Never pass a preview or recreate a file.",
    _meta: { "openai/fileParams": ["image_file"] },
    inputSchema: { type: "object", properties: {
      board_id: S("destination board id"),
      title: S("image caption"),
      image_file: {
        type: "object",
        properties: {
          download_url: S("ChatGPT temporary original file URL"),
          file_id: S("ChatGPT file ID"),
          mime_type: S("ChatGPT file MIME type"),
          file_name: S("original file name"),
        },
        required: ["download_url", "file_id"],
        additionalProperties: false,
      },
      expected_bytes: N("independently known original byte count, if available"),
      expected_sha256: S("independently known original SHA-256, if available"),
    }, required: ["board_id", "image_file"] },
  },
  {
    name: "add_items",
    description:
      "Add items (and lines) to a board in one step. Each item may have a `key` so lines and `inside` can refer to it before it has an id. " +
      "References display existing items by id, without copying. Lines may connect keys or ids. Images: set image_url (the image is downloaded and shown on the canvas; title is its caption/file name). " +
      "Positions are optional: without x/y the new items are placed next to what they are linked to, then laid out neatly (radially around their hub). Returns the new ids.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: S("the board to add to (\"root\" = home)"),
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: S("your own temporary name for this item, used by links/inside"),
              type: { type: "string", enum: ["text", "note", "board"], description: "default text" },
              title: S("the text (for text items), or the title (note/board)"),
              body: S("markdown body (note only)"),
              fill: N("background color 1-8 (4 = green for genre headings)"),
              color: N("text color 1-8"),
              image_url: S("http(s) URL of an image to download and show (a data: URL also works)"),
              image_base64: S("the image itself, base64 (png/jpeg/gif/webp/svg; with or without the data:image/…;base64, prefix; max 15MB decoded). Use attach_original_image when ChatGPT supplies a generated original"),
              image_asset: S("an image already uploaded to the vault: the \"asset\" path returned by POST <this server's URL with /mcp/ replaced by /upload/>?name=file.png (raw image bytes as the body). Best for big images when you can make HTTP requests"),
              image_name: S("file name / caption for image_base64 or image_asset (e.g. juzu.png)"),
              inside: S("put this item inside another board instead: a key of a new board item, or an existing board id"),
              x: N("left (optional)"),
              y: N("top (optional)"),
            },
          },
        },
        references: {
          type: "array",
          items: { type: "object", properties: { id: S("existing id"), inside: S("board key or id"), x: N("left"), y: N("top") }, required: ["id"] },
        },
        links: {
          type: "array",
          items: {
            type: "object",
            properties: { from: S("key or id"), to: S("key or id"), kind: { type: "string", enum: LINK_KINDS }, label: S("text on the line (optional)") },
            required: ["from", "to"],
          },
        },
        layout: { type: "string", enum: ["new", "all", "none"], description: "after adding: lay out only the new items (default), the whole board, or nothing" },
      },
      required: ["board_id"],
    },
  },
  {
    name: "add_diagram",
    description:
      "Draw a clear diagram from a few plain lines and put it on a board as a JPG image (drawn inside the app; nothing is sent to outside services). " +
      "Use it often: whenever a flow, cause, hierarchy, cycle, comparison, overlap or amount is easier to see than to read. kind (guessed when omitted): " +
      "flow — one edge per line \"A -> B\", chains \"A -> B -> C\", edge label \"A -> B : 理由\", \"A <-> B\" both ways, \"A -- B\" no arrow, a line without arrows is a box; plain lines without arrows become steps in order. " +
      "tree — indented outline (spaces/tabs or \"- \"); top lines are roots. cycle — one step per line, back to the first; \"中心: X\" goes in the middle. " +
      "table — rows with \"|\" between cells, first row is the header (good for comparisons and matrices). venn — \"A: x, y\" per set (2–3 sets), \"A&B: z\" for overlaps. " +
      "bars — \"label: number unit\" per line (real numbers only; say in note if they are estimates). Wrap *text* in asterisks to emphasize a box; \\n breaks a line. " +
      "link_to connects the image to the item it explains. Returns the image id.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: S("board to put the diagram on"),
        title: S("title drawn at the top of the diagram, also the image caption"),
        kind: { type: "string", enum: [...DIAGRAM_KINDS], description: "flow, tree, cycle, table, venn or bars (guessed from text when omitted)" },
        text: S("the content, one line per edge/item/row as described"),
        direction: { type: "string", enum: ["TB", "LR"], description: "flow/tree direction: TB top-to-bottom (flow default), LR left-to-right (tree default)" },
        note: S("small note under the diagram (source, 'numbers are estimates', etc.), optional"),
        link_to: S("id of the item this diagram explains (a line is drawn to it), optional"),
        link_label: S("label on that line, optional"),
      },
      required: ["board_id", "text"],
    },
  },
  {
    name: "add_svg_diagram",
    description: "Draw a freely designed chat-style explanatory diagram as a JPG in BURESUTO. Supply complete standard SVG markup with a viewBox; you control the composition, text, colors, coordinates, paths, shapes, arrows and groups. Supports rect, circle, ellipse, line, polyline, polygon, path, text/tspan, g, defs, marker, gradients and clipPath, with presentation attributes (no CSS style, scripts, external resources, image tags or HTML). Use local url(#id) for arrowheads/gradients. Use a readable font size (e.g. 16–22 on a 640px-wide viewBox), margins, concise labels and a restrained palette. Rendered locally, with source retained. Link to the explanatory item. Use for any custom concept map, mixed diagrams, annotated schematic or visual explanation beyond templates.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: S("destination board id"),
        title: S("image caption; put any visible title inside SVG yourself"),
        svg: S('complete SVG with viewBox, e.g. <svg viewBox="0 0 640 320">...</svg>'),
        link_to: S("id of the item this diagram explains"),
        link_label: S("optional label on that line"),
      },
      required: ["board_id", "title", "svg"],
    },
  },
  {
    name: "recent_items",
    description: "List recently created or updated items with timestamps, current content and boards. Filter by the latest tracked edit for a source. Older records can lack edit metadata.",
    readOnly: true,
    inputSchema: { type: "object", properties: {
      since: S("ISO timestamp, inclusive"),
      since_last_check: { type: "boolean" },
      source: { type: "string", enum: ["human", "ai"] },
      until: S("ISO timestamp, inclusive"),
      order: { type: "string", enum: ["created", "updated"] },
      limit: N("maximum items, up to 100"),
      offset: N("pagination offset"),
    } },
  },
  {
    name: "mark_recent_items_seen",
    description: "Save the reviewed_through timestamp after reviewing all recent_items pages.",
    inputSchema: { type: "object", properties: { reviewed_through: S("timestamp returned by recent_items") }, required: ["reviewed_through"] },
  },
  {
    name: "update_status",
    description: "Read the running app version and last automatic-update result on this PC.",
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "add_membership",
    description: "Add an existing item to another board without changing its ID or removing it from existing boards. A citation already in the destination remains in place.",
    inputSchema: { type: "object", properties: { board_id: S("destination board id"), id: S("existing item id") }, required: ["board_id", "id"] },
  },
  {
    name: "update_items",
    description: "Change existing items: title, body (notes), fill/color (0 = none).",
    inputSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: { type: "object", properties: { id: S("item id"), title: S("new text/title"), body: S("new body (note)"), fill: N("0-8"), color: N("0-8") }, required: ["id"] },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "link",
    description: "Add lines between existing items (or change their kind/label), or remove lines.",
    inputSchema: {
      type: "object",
      properties: {
        add: { type: "array", items: { type: "object", properties: { from: S("id"), to: S("id"), kind: { type: "string", enum: LINK_KINDS }, label: S("text on the line") }, required: ["from", "to"] } },
        remove: { type: "array", items: { type: "object", properties: { a: S("id"), b: S("id") }, required: ["a", "b"] } },
      },
    },
  },
  {
    name: "move_items",
    description: "Move items from one board into another board (e.g. to group background knowledge into a sub-board).",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } }, from_board: S("board they are in now"), to_board: S("destination board") }, required: ["ids", "from_board", "to_board"] },
  },
  {
    name: "place_in_frame",
    description:
      "Put items that are already on a board into a frame of that board (e.g. a finished 修正N group into the 完了 frame). Give the frame id; the app picks free spots inside it, in number order of the titles, and makes the frame taller if needed — never give coordinates.",
    inputSchema: { type: "object", properties: { board_id: S("board that holds both the frame and the items"), frame_id: S("the frame's id"), ids: { type: "array", items: { type: "string" } } }, required: ["board_id", "frame_id", "ids"] },
  },
  {
    name: "delete_items",
    description: "Delete items (they go to the vault's trash and can be restored with Ctrl+Z). Only when the user asks.",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] },
  },
  {
    name: "group_items",
    description:
      "Group items on a board by meaning (you decide the grouping; the app makes the groups and lays everything out — never give coordinates). " +
      "Use it when a hub has many children or a board mixes topics: each group gets a short title, optionally a one-line summary written inside it, and optionally a line from a hub item. " +
      "Items move into the new group; lines to items left outside stay visible inside as references. One call = one undo.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: S("the board the items are on now"),
        groups: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: S("group title (short, by meaning)"),
              ids: { type: "array", items: S("item id on this board") },
              summary: S("one-line summary of what the group says (optional; written inside, yellow)"),
              from: S("item on this board to draw a line from to the new group (e.g. the hub), optional"),
            },
            required: ["title", "ids"],
          },
        },
      },
      required: ["board_id", "groups"],
    },
  },
  {
    name: "new_version",
    description:
      "Start the next version of a group before reorganizing it: the group keeps its layout and gets the number 1 (\"X\" → \"X1\"), and a new group \"X2\" is placed beside it, showing the same items as references (not copies). " +
      "Then reorganize inside the new version only (group_items, tidy, summaries) and fill in the \"何が変わったか:\" node. Returns both ids.",
    inputSchema: { type: "object", properties: { board_id: S("the board the group is on"), group_id: S("the group to version") }, required: ["board_id", "group_id"] },
  },
  {
    name: "inbox_read",
    description:
      "Read the user's inbox (board 受信箱): everything the user sent from the phone or jotted on the PC, not yet sorted, oldest first (id, time, text, photo). " +
      "Use it when the user says \"受信箱やって\" (sort the inbox). For each entry, do the work it asks (add a task, a consultation, a 修正N, a note on the right board), then call inbox_done.",
    inputSchema: { type: "object", properties: { include_done: { type: "boolean", description: "also list entries already sorted (default false)" } } },
    readOnly: true,
  },
  {
    name: "inbox_done",
    description:
      "Mark inbox entries as sorted. The entry itself stays; a small node \"→ destination: reply\" is linked to it, and the reply is shown on the user's phone under their message. " +
      "dest = where it went (e.g. \"タスク\", \"修正26\", \"数珠制作\", \"今日の相談\"), reply = one short sentence to the user (optional).",
    inputSchema: {
      type: "object",
      properties: { done: { type: "array", items: { type: "object", properties: { id: S("entry id (node id from inbox_read)"), dest: S("where it went"), reply: S("short reply to the user (optional)") }, required: ["id", "dest"] } } },
      required: ["done"],
    },
  },
  {
    name: "tasks_read",
    description: "Read the user's tasks: every checklist line on every board (\"- [ ] text 📅2026-12-05 10:00\"), with id, text, due date, time, done, and the checklist and boards it is on. Open tasks first, by due date.",
    inputSchema: { type: "object", properties: { include_done: { type: "boolean", description: "also list done tasks (default false)" } } },
    readOnly: true,
  },
  {
    name: "task_add",
    description: "Add a task to the user's home checklist \"タスク\". It shows in the task list on the PC and on the phone; with a time, the phone notifies at that time.",
    inputSchema: { type: "object", properties: { text: S("what to do (short)"), due: S("YYYY-MM-DD (optional)"), time: S("HH:MM (optional; needs due)") }, required: ["text"] },
  },
  {
    name: "task_done",
    description: "Mark tasks done (or not done with done: false), by id from tasks_read.",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: S("task id") }, done: { type: "boolean", description: "default true" } }, required: ["ids"] },
  },
  {
    name: "tidy",
    description: "Lay out a board neatly: tree-like boards become radial around the central item, with no crossing lines or overlapping text. Optionally only some items.",
    inputSchema: { type: "object", properties: { board_id: S("board id"), ids: { type: "array", items: { type: "string" }, description: "only these (default: all)" } }, required: ["board_id"] },
  },
];

class ToolError extends Error {}
const need = (c: unknown, m: string): void => {
  if (!c) throw new ToolError(m);
};
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const col = (x: unknown): number | undefined => {
  const n = num(x);
  return n === undefined ? undefined : Math.max(0, Math.min(8, Math.round(n)));
};
const typeName = (n: TDNode): string => (n.type === "group" ? "board" : n.file ? "image" : n.type);

function boardOf(v: Vault, id: unknown): string {
  const b = str(id) ?? "";
  const g = v.get(b);
  need(g, `board not found: ${b}`);
  need(g!.type === "group", `not a board: ${b} (${typeName(g!)})`);
  return b;
}

function brief(v: Vault, n: TDNode) {
  return { id: n.id, type: typeName(n), title: n.title, boards: v.parentsOf(n.id) };
}

/** 道具を 1 つ動かす。結果は AI に返す JSON(の文字列) */
export async function runAiTool(host: AiHost, name: string, args: Json): Promise<{ text: string; isError?: boolean; changed?: string }> {
  try {
    const r = await host.v.withEditSource(name.startsWith("_phone_") ? "human" : "ai", () => run(host, name, args ?? {}));
    const compact = name === "read_overview" || name === "add_items" || args?.compact === true || args?.brief === true;
    return { text: JSON.stringify(r.out, null, compact ? undefined : 1), changed: r.changed };
  } catch (e) {
    return { text: (e as Error).message, isError: true };
  }
}

async function run(host: AiHost, name: string, a: Json): Promise<{ out: unknown; changed?: string }> {
  const v = host.v;
  switch (name) {
    case "mark_recent_items_seen": {
      const at = str(a.reviewed_through);
      need(at && Number.isFinite(Date.parse(at)) && Date.parse(at) <= Date.now(), "invalid reviewed_through");
      need(host.recentReview, "review checkpoint is unavailable");
      await host.recentReview!.write(at!);
      return { out: { reviewed_through: at } };
    }
    case "recent_items": {
      const order = a.order === "created" ? "created" : "updated";
      const since = str(a.since), until = str(a.until) ?? new Date().toISOString();
      if (since) need(Number.isFinite(Date.parse(since)), "invalid since timestamp");
      need(Number.isFinite(Date.parse(until)), "invalid until timestamp");
      const checkpoint = a.since_last_check === true ? await host.recentReview?.read() : null;
      const source = a.source === "ai" || a.source === "human" ? a.source : undefined;
      const limit = Math.max(1, Math.min(100, Math.trunc(num(a.limit) ?? 30)));
      const offset = Math.max(0, Math.trunc(num(a.offset) ?? 0));
      type Edit = { at: string; kind: string; content: Record<string, unknown> };
      const items = [...v.nodes.values()].flatMap(n => {
        if (n.id === ROOT_ID) return [];
        const edits = n.extra.recentEdits as Partial<Record<"human" | "ai", Edit>> | undefined;
        const edit = source ? edits?.[source] : undefined;
        if (source && (order === "created" ? n.extra.createdBy !== source : !edit)) return [];
        const timestamp = Date.parse(order === "updated" && edit ? edit.at : n[order]);
        if (!Number.isFinite(timestamp) || timestamp > Date.parse(until) ||
            (since && timestamp < Date.parse(since)) || (checkpoint && timestamp <= Date.parse(checkpoint))) return [];
        return [{ n, timestamp, edits: source ? { [source]: edit } : edits }];
      }).sort((a, b) => b.timestamp - a.timestamp || a.n.id.localeCompare(b.n.id));
      return { out: {
        items: items.slice(offset, offset + limit).map(({ n, edits }) => ({
          id: n.id, type: typeName(n), title: n.title, body: n.body, created: n.created, updated: n.updated, edits: edits ?? null,
          boards: v.parentsOf(n.id).map(id => ({ id, title: v.get(id)?.title ?? "" })),
        })),
        reviewed_through: until, previous_checkpoint: checkpoint ?? null,
        ...(offset + limit < items.length ? { next_offset: offset + limit } : {}),
      } };
    }
    case "list_boards": {
      const seen = new Set<string>();
      const walk = (id: string): Json => {
        seen.add(id);
        const g = v.get(id)!;
        const kids = v.membersOf(id).filter((m) => v.get(m.id)?.type === "group" && !seen.has(m.id));
        return { id, title: id === ROOT_ID ? "ホーム (root)" : g.title, items: v.itemsOf(id).length, ...(kids.length ? { boards: kids.map((k) => walk(k.id)) } : {}) };
      };
      return { out: walk(ROOT_ID) };
    }
    case "read_overview": {
      const b = boardOf(v, a.board_id ?? ROOT_ID);
      const group = v.get(b)!;
      const limit = Math.max(1, Math.min(20, Math.trunc(num(a.limit) ?? 8)));
      const offset = Math.max(0, Math.trunc(num(a.offset) ?? 0));
      const identify = (n: TDNode) => ({ id: n.id, title: n.id === ROOT_ID ? "ホーム" : n.title.slice(0, 140) });
      const nodes = (id: string) => v.itemsOf(id).map((m) => v.get(m.id)!);
      const here = nodes(b);
      const overview = (items: TDNode[], max: number) => {
        const text = items.filter((n) => n.type === "text" && !n.file && n.title);
        const ranked = [...text.filter((n) => n.title.startsWith("AI要約")), ...text.filter((n) => !n.title.startsWith("AI要約") && n.fill === 3),
          ...text.filter((n) => n.fill === 1), ...text.filter((n) => !n.fill)];
        return [...new Set(ranked)].slice(0, max).map(identify);
      };
      const subjects = here.filter((n) => n.type === "group");
      // AI操作マニュアルを最初に読ませる入口（2026-12-09 修正35）
      const manual = v.itemsOf(ROOT_ID).map((m) => v.get(m.id)!).find((n) => n.type === "group" && n.title === "AI操作マニュアル");
      const manualItems = manual ? nodes(manual.id) : [];
      const entry = manualItems.find((n) => n.type === "note" && n.title.startsWith("ここから読む"));
      const steps = manualItems.find((n) => n.title.startsWith("AI向け手順書"));
      return { out: {
        ...(manual ? { read_first: { note: "Read these before any work (the user's manual for AI).", manual: identify(manual), ...(entry ? { entry: identify(entry) } : {}), ...(steps ? { steps: identify(steps) } : {}) } } : {}),
        ...identify(group),
        parents: v.parentsOf(b).slice(0, 4).map((id) => identify(v.get(id)!)),
        summary: overview(here, 4),
        subjects: subjects.slice(offset, offset + limit).map((n) => ({ ...identify(n), summary: overview(nodes(n.id), 2) })),
        ...(offset + limit < subjects.length ? { next_offset: offset + limit } : {}),
      } };
    }
    case "search": {
      const q = str(a.query) ?? "";
      need(q.trim(), "query is empty");
      const alternatives = Array.isArray(a.alternatives) ? a.alternatives.slice(0, 6).map(str).filter((q): q is string => !!q?.trim()) : [];
      const limit = Math.max(1, Math.min(40, Math.trunc(num(a.limit) ?? 40)));
      const hits = [q, ...new Set(alternatives)].map((term) => v.index.search(term, limit));
      const ids = new Set<string>();
      for (let i = 0; i < limit && ids.size < limit; i++) {
        for (const list of hits) if (list[i] && ids.size < limit) ids.add(list[i]);
      }
      const terms = [q, ...alternatives].flatMap((term) => term.normalize("NFKC").toLowerCase().split(/\s+/)).filter(Boolean);
      const excerpt = (text: string, limit: number) => {
        const normalized = text.normalize("NFKC").toLowerCase();
        const at = terms.map((term) => normalized.indexOf(term)).find((i) => i >= 0) ?? 0;
        const start = Math.min(Math.max(0, at - 30), Math.max(0, text.length - limit));
        return (start ? "…" : "") + text.slice(start, start + limit) + (start + limit < text.length ? "…" : "");
      };
      return { out: [...ids].map((id) => v.get(id)!).map((n) => {
        if (a.compact !== true) return { ...brief(v, n), ...(n.body ? { body: n.body.slice(0, 160) } : {}) };
        return {
          id: n.id, type: typeName(n), title: excerpt(n.title, 100),
          boards: v.parentsOf(n.id).slice(0, 3).map((id) => ({ id, title: id === ROOT_ID ? "ホーム" : v.get(id)!.title.slice(0, 80) })),
          ...(n.body ? { snippet: excerpt(n.body, 100) } : {}),
        };
      }) };
    }
    case "read_board": {
      const b = boardOf(v, a.board_id);
      if (a.brief === true) {
        // 短い一覧(修正23「AI が読む量を減らす」)
        const here = new Set(v.itemsOf(b).map((m) => m.id));
        const items = v.itemsOf(b).map((m) => v.get(m.id)).filter((n): n is TDNode => !!n).map((n) => {
          const t = n.title.replace(/\s+/g, " ");
          return [n.id, typeName(n), t.length > 40 ? t.slice(0, 40) + "…" : t];
        });
        const lines = [...here].flatMap((id) => (v.get(id)?.links ?? []).filter((l) => here.has(l.to)).map((l) => [id, l.to]));
        return { out: { id: b, title: b === ROOT_ID ? "ホーム" : v.get(b)!.title, items, lines } };
      }
      const full = a.include_bodies === true;
      const items = v.itemsOf(b).map((m) => {
        const n = v.get(m.id);
        if (!n) return null;
        const sz = host.size(b, m.id);
        const o: Json = { id: n.id, type: typeName(n), title: n.title, x: Math.round(m.x), y: Math.round(m.y), w: Math.round(sz.w), h: Math.round(sz.h) };
        if (n.fill) o.fill = n.fill;
        if (n.color) o.color = n.color;
        if (n.file) o.file = n.file;
        if (m.ref) o.quoted_from_elsewhere = true;
        if (n.body) o.body = full ? n.body : n.body.slice(0, 200);
        if (n.type === "group") o.items_inside = v.itemsOf(n.id).length;
        return o;
      }).filter(Boolean);
      const here = new Set(v.itemsOf(b).map((m) => m.id));
      const lines: Json[] = [];
      for (const id of here)
        for (const l of v.get(id)?.links ?? [])
          if (here.has(l.to)) lines.push({ from: id, to: l.to, ...(l.kind !== "line" ? { kind: l.kind } : {}), ...(l.label ? { label: l.label } : {}) });
      const g = v.get(b)!;
      return { out: { id: b, title: b === ROOT_ID ? "ホーム" : g.title, in_boards: v.parentsOf(b), items, lines } };
    }
    case "read_item": {
      const n = v.get(str(a.id) ?? "");
      need(n, `item not found: ${a.id}`);
      return { out: { ...brief(v, n!), body: n!.body, fill: n!.fill ?? 0, color: n!.color, file: n!.file, ...(n!.extra.diagram ? { diagram: n!.extra.diagram } : {}), lines_out: n!.links, lines_in: v.backlinksOf(n!.id) } };
    }
    case "attach_original_image":
      return attachOriginalImage(host, a);
    case "add_items":
      return addItems(host, a);
    case "add_diagram":
      return addDiagram(host, a);
    case "add_svg_diagram":
      return addSvgDiagram(host, a);
    case "update_items": {
      const ups = Array.isArray(a.updates) ? (a.updates as Json[]) : [];
      need(ups.length, "updates is empty");
      for (const u of ups) need(v.get(str(u.id) ?? ""), `item not found: ${u.id}`);
      v.tx(() => {
        for (const u of ups) {
          const p: { title?: string; body?: string; color?: number; fill?: number } = {};
          if (str(u.title) !== undefined) p.title = str(u.title);
          if (str(u.body) !== undefined) p.body = str(u.body);
          if (col(u.color) !== undefined) p.color = col(u.color);
          if (col(u.fill) !== undefined) p.fill = col(u.fill);
          v.update(str(u.id)!, p);
        }
      });
      return { out: { updated: ups.length }, changed: `${ups.length} 個を直しました` };
    }
    case "link": {
      const add = Array.isArray(a.add) ? (a.add as Json[]) : [];
      const rm = Array.isArray(a.remove) ? (a.remove as Json[]) : [];
      for (const l of add) need(v.get(str(l.from) ?? "") && v.get(str(l.to) ?? ""), `item not found: ${l.from} or ${l.to}`);
      v.tx(() => {
        for (const l of add) putLink(v, str(l.from)!, str(l.to)!, l.kind, str(l.label));
        for (const l of rm) v.removeLink(str(l.a) ?? "", str(l.b) ?? "");
      });
      return { out: { added: add.length, removed: rm.length }, changed: `線を ${add.length + rm.length} 本直しました` };
    }
    case "move_items": {
      const from = boardOf(v, a.from_board), to = boardOf(v, a.to_board);
      const ids = (Array.isArray(a.ids) ? a.ids : []).map(String);
      for (const id of ids) need(v.itemPos(from, id), `not in board ${from}: ${id}`);
      // 並びはそのまま、移す先の今の物の右へ
      const ext = extent(host, to);
      const ps = ids.map((id) => v.itemPos(from, id)!);
      const ox = Math.min(...ps.map((p) => p.x)), oy = Math.min(...ps.map((p) => p.y));
      v.tx(() => ids.forEach((id, i) => v.moveToGroup(from, to, id, Math.round(ps[i].x - ox + ext.x1 + 80), Math.round(ps[i].y - oy + ext.y0))));
      return { out: { moved: ids.length }, changed: `${ids.length} 個を移しました` };
    }
    case "delete_items": {
      const ids = (Array.isArray(a.ids) ? a.ids : []).map(String).filter((id) => id !== ROOT_ID);
      for (const id of ids) need(v.get(id), `item not found: ${id}`);
      v.trash(ids);
      return { out: { deleted: ids.length }, changed: `${ids.length} 個を消しました(Ctrl+Z で戻せます)` };
    }
    case "add_membership": {
      const b = boardOf(v, a.board_id);
      const id = str(a.id) ?? "";
      need(v.get(id) && v.canContain(b, id), "item not found or membership would create a cycle");
      const existing = v.itemPos(b, id);
      if (existing) return { out: { id, board_id: b, placement: existing.ref ? "citation" : "member" } };
      const e = extent(host, b);
      v.tx(() => {
        v.addToGroup(b, id, e.x1 + 60, e.y0);
        tidyBoard(host, b, new Set([id]));
      });
      return { out: { id, board_id: b, placement: "member" }, changed: "所属を追加しました" };
    }
    case "group_items": {
      const b = boardOf(v, a.board_id);
      const groups = Array.isArray(a.groups) ? (a.groups as Json[]) : [];
      need(groups.length, "groups is empty");
      const made: { title: string; id: string; items: number }[] = [];
      const used = new Set<string>();
      v.tx(() => {
        for (const g of groups) {
          const title = str(g.title)?.trim();
          need(title, "a group has no title");
          const ids = (Array.isArray(g.ids) ? g.ids : []).map(String).filter((id) => !used.has(id) && v.itemPos(b, id));
          need(ids.length, `group "${title}": none of the ids are items on this board`);
          ids.forEach((id) => used.add(id));
          const gm = v.bundle(b, ids, title!);
          const sum = str(g.summary)?.trim();
          if (sum) {
            const its = v.itemsOf(gm.id);
            const summary = v.create({ type: "text", title: sum, group: gm.id, x: Math.min(...its.map((i) => i.x)), y: Math.min(...its.map((i) => i.y)) - 90, fill: 3 });
            putLink(v, gm.id, summary.id, "line");
          }
          const from = str(g.from);
          putLink(v, from && v.itemPos(b, from) ? from : b, gm.id, "line");
          tidyBoard(host, gm.id, null);
          made.push({ title: title!, id: gm.id, items: ids.length });
        }
        tidyBoard(host, b, null);
      });
      return { out: { groups: made }, changed: `${made.length} 個のグループにまとめました` };
    }
    case "new_version": {
      const b = boardOf(v, a.board_id);
      const g = str(a.group_id) ?? "";
      need(v.get(g)?.type === "group" && v.itemPos(b, g), "group_id is not a group on this board");
      const r = newVersion(v, b, g, (id) => host.size(b, id));
      return { out: { old: { id: g, title: v.get(g)!.title }, new: { id: r.group.id, title: r.group.title }, what_changed_node: r.changes.id }, changed: `「${r.group.title}」を作りました` };
    }
    case "inbox_read": {
      let list: ReturnType<typeof inboxEntries> = [];
      v.tx(() => (list = inboxEntries(v)));
      const all = a.include_done === true;
      return { out: { board_id: inboxBoard(v), entries: list.filter((e) => all || e.mark.status === "new").map((e) => ({
        id: e.node.id, at: e.mark.at, from: e.mark.from, text: e.node.title, ...(e.node.file ? { photo: e.node.file } : {}),
        ...(e.mark.status === "done" ? { done: { dest: e.mark.dest, reply: e.mark.reply } } : {}),
      })) } };
    }
    case "inbox_done": {
      const done = Array.isArray(a.done) ? (a.done as Json[]) : [];
      need(done.length, "done is empty");
      let n = 0;
      const bad: string[] = [];
      v.tx(() => {
        inboxEntries(v);
        for (const d of done) {
          const id = str(d.id) ?? "", dest = str(d.dest)?.trim() ?? "";
          if (dest && markInboxDone(v, id, dest, str(d.reply)?.trim() ?? "")) n++;
          else bad.push(id);
        }
      });
      // 済みにし忘れが見えるように、まだ新しいままの件数を返す(0 になるまで)
      let remaining = 0;
      v.tx(() => (remaining = inboxEntries(v).filter((e) => e.mark.status === "new").length));
      return { out: { done: n, remaining_new: remaining, ...(bad.length ? { not_inbox_entries: bad } : {}) }, changed: n ? `受信箱の ${n} 件を振り分けました` : undefined };
    }
    // ---- スマホとのやりとり(MCP からは呼べない。main がスマホの入口から呼ぶ) ----
    case "_phone_send": {
      const id = str(a.id) ?? "", at = str(a.at) ?? "";
      need(/^[A-Za-z0-9._-]{1,80}$/.test(id) && at, "bad message");
      const node = addInboxMessage(v, { id, at, text: str(a.text) ?? "", file: str(a.file) });
      return { out: { ok: true, id }, changed: node ? "スマホから届きました" : undefined };
    }
    case "_phone_updates": {
      // 返事と、まだのタスク(スマホはこの一覧で置き換える)
      const date = str(a.date);
      const schedule = date && parseDayGroup(date)?.date === date ? { date, notes: phoneSchedule(v, date) } : undefined;
      return { out: { replies: inboxReplies(v, str(a.since) ?? ""), tasks: phoneTasks(v, collectTasks(v)), schedule } };
    }
    case "_phone_task_done": {
      const ok = setTaskDone(v, str(a.id) ?? "", a.done !== false);
      return { out: { ok }, changed: ok ? "スマホでタスクを済みにしました" : undefined };
    }
    case "tasks_read": {
      const all = a.include_done === true;
      return { out: { tasks: collectTasks(v).filter((t) => all || !t.done).map((t) => ({
        id: t.id, text: t.text, ...(t.due ? { due: t.due } : {}), ...(t.time ? { time: t.time } : {}), done: t.done,
        checklist: { id: t.note, title: t.noteTitle }, boards: t.boards.map((b) => ({ id: b, title: b === ROOT_ID ? "ホーム" : v.get(b)?.title ?? "" })),
      })) } };
    }
    case "task_add": {
      const text = str(a.text)?.trim() ?? "";
      need(text, "text is empty");
      const due = str(a.due)?.trim(), time = str(a.time)?.trim();
      need(!due || /^\d{4}-\d{2}-\d{2}$/.test(due), "due must be YYYY-MM-DD");
      need(!time || /^\d{1,2}:\d{2}$/.test(time), "time must be HH:MM");
      const t = v.tx(() => {
        const task = addTask(v, text, due, time);
        const checklist = v.get(task.note)!;
        if (!checklist.links.some((l) => v.get(l.to)) && !v.backlinksOf(checklist.id).length)
          putLink(v, ROOT_ID, checklist.id, "line");
        return task;
      });
      return { out: { id: t.id, checklist: t.note }, changed: "タスクを足しました" };
    }
    case "task_done": {
      const ids = Array.isArray(a.ids) ? a.ids.map(String) : [];
      need(ids.length, "ids is empty");
      let n = 0;
      v.tx(() => { for (const id of ids) if (setTaskDone(v, id, a.done !== false)) n++; });
      return { out: { changed: n, ...(n < ids.length ? { not_found: ids.length - n } : {}) }, changed: n ? `${n} 個のタスクを直しました` : undefined };
    }
    case "place_in_frame": {
      const b = boardOf(v, a.board_id);
      const fid = str(a.frame_id) ?? "";
      need(v.get(fid)?.type === "frame", `not a frame: ${fid}`);
      const fp0 = v.itemPos(b, fid);
      need(fp0, `frame is not in board ${b}: ${fid}`);
      const fp = fp0!;
      const ids = (Array.isArray(a.ids) ? a.ids : []).map(String).filter((id) => id !== fid);
      need(ids.length, "ids is empty");
      for (const id of ids) need(v.itemPos(b, id), `not in board ${b}: ${id}`);
      const numOf = (id: string) => Number(/(\d+)/.exec(v.get(id)?.title ?? "")?.[1] ?? Infinity);
      ids.sort((x, y) => numOf(x) - numOf(y));
      const fs = v.get(fid)!.size ?? { w: 240, h: 160 };
      const PAD = 12, GAP = 10;
      const inside = (id: string) => {
        const p = v.itemPos(b, id)!, z = host.size(b, id);
        return p.x + z.w / 2 >= fp.x && p.x + z.w / 2 <= fp.x + fs.w && p.y + z.h / 2 >= fp.y && p.y + z.h / 2 <= fp.y + fs.h;
      };
      const others = v.itemsOf(b).map((m) => m.id).filter((id) => id !== fid && !ids.includes(id) && inside(id));
      const taken = others.map((id) => { const p = v.itemPos(b, id)!, z = host.size(b, id); return { x: p.x, y: p.y, w: z.w, h: z.h }; });
      const cw = Math.max(...ids.map((id) => host.size(b, id).w), ...taken.map((t) => t.w)) + GAP;
      const ch = Math.max(...ids.map((id) => host.size(b, id).h), ...taken.map((t) => t.h)) + GAP;
      const cols = Math.max(1, Math.floor((fs.w - PAD * 2 + GAP) / cw));
      const moves: { id: string; x: number; y: number }[] = [];
      let maxY = 0, cell = 0;
      for (const id of ids) {
        const z = host.size(b, id);
        for (;; cell++) {
          const x = fp.x + PAD + (cell % cols) * cw, y = fp.y + PAD + Math.floor(cell / cols) * ch;
          if (taken.some((t) => x < t.x + t.w && x + z.w > t.x && y < t.y + t.h && y + z.h > t.y)) continue;
          moves.push({ id, x: Math.round(x), y: Math.round(y) });
          maxY = Math.max(maxY, y + z.h - fp.y + PAD);
          cell++;
          break;
        }
      }
      v.tx(() => {
        v.move(b, moves);
        if (maxY > fs.h) v.setFrameSize(fid, fs.w, maxY);
      });
      return { out: { placed: moves.length, frame_id: fid }, changed: `${moves.length} 個を枠に入れました` };
    }
    case "tidy": {
      const b = boardOf(v, a.board_id);
      const only = Array.isArray(a.ids) ? new Set((a.ids as unknown[]).map(String)) : null;
      const n = tidyBoard(host, b, only);
      return { out: { moved: n }, changed: n ? `${n} 個を整理しました` : undefined };
    }
  }
  throw new ToolError(`unknown tool: ${name}`);
}

function putLink(v: Vault, from: string, to: string, kind: unknown, label?: string): void {
  if (from === to) return;
  const k = (LINK_KINDS as string[]).includes(String(kind)) ? (kind as LinkKind) : undefined;
  const cur = v.findLine(from, to);
  if (!cur) v.addLink(from, to, k ?? "line");
  else if (k) v.setLinkKind(cur.from, cur.link.to, k);
  const f = v.findLine(from, to)!;
  if (label !== undefined) v.setLinkLabel(f.from, f.link.to, label);
}

function extent(host: AiHost, b: string): { x0: number; y0: number; x1: number; y1: number } {
  const its = host.v.itemsOf(b);
  if (!its.length) return { x0: 0, y0: 0, x1: -80, y1: 0 };
  const sz = (m: { id: string }) => host.size(b, m.id);
  return {
    x0: Math.min(...its.map((m) => m.x)),
    y0: Math.min(...its.map((m) => m.y)),
    x1: Math.max(...its.map((m) => m.x + sz(m).w)),
    y1: Math.max(...its.map((m) => m.y + sz(m).h)),
  };
}

function boardItems(host: AiHost, b: string): TidyItem[] {
  return host.v.itemsOf(b).filter((m) => host.v.get(m.id)).map((m) => ({ id: m.id, r: { x: m.x, y: m.y, ...host.size(b, m.id) } }));
}
function boardLinks(v: Vault, b: string): [string, string][] {
  const here = new Set(v.itemsOf(b).map((m) => m.id));
  return [...here].flatMap((id) => (v.get(id)?.links ?? []).filter((l) => here.has(l.to)).map((l) => [id, l.to] as [string, string]));
}
/** 整理(画面の「整理」と同じ)。only が無ければ全部。動かした数 */
function tidyBoard(host: AiHost, b: string, only: Set<string> | null): number {
  const all = boardItems(host, b);
  const mv = only ? all.filter((i) => only.has(i.id)) : all;
  if (!mv.length) return 0;
  const fixed = only ? all.filter((i) => !only.has(i.id)) : [];
  const links = boardLinks(host.v, b);
  const labels = links.flatMap(([from, to]) => {
    const edge = host.v.get(from)?.links.find((l) => l.to === to);
    if (!edge?.label) return [];
    const size = host.labelSize?.(edge.label, edge.size ?? 15);
    return [size ? { from, to, ...size, at: edge.at } : estimateTidyLabel(from, to, edge.label, edge.size, edge.at)];
  });
  const moves = tidyLayout(mv, fixed, links, { ...TIDY_DEFAULTS, labels });
  if (!only) {
    // ボード全部のときは、島(線でつながった固まり)を読む順のまま詰める(修正23)
    const after = mv.map((i) => ({ id: i.id, r: { ...i.r, ...(moves.get(i.id) ?? { x: i.r.x, y: i.r.y }) } }));
    for (const [id, p] of packIslands(after, links, { gap: TIDY_DEFAULTS.gap * 2 })) moves.set(id, p);
  }
  const pos = mv.map((i) => ({ id: i.id, ...(moves.get(i.id) ?? { x: i.r.x, y: i.r.y }) })).filter((p, k) => p.x !== Math.round(mv[k].r.x) || p.y !== Math.round(mv[k].r.y));
  if (pos.length) host.v.move(b, pos);
  return pos.length;
}

async function attachOriginalImage(host: AiHost, a: Json): Promise<{ out: unknown; changed?: string }> {
  const v = host.v;
  const board = boardOf(v, a.board_id);
  const file = a.image_file as Json | undefined;
  const downloadUrl = str(file?.download_url);
  if (!downloadUrl || !str(file?.file_id)) throw new ToolError("ChatGPT did not supply an original file reference");
  const expectedBytes = num(a.expected_bytes);
  const expectedSha256 = str(a.expected_sha256);
  need(a.expected_bytes === undefined || (expectedBytes !== undefined && Number.isSafeInteger(expectedBytes) && expectedBytes > 0), "invalid expected_bytes");
  need(a.expected_sha256 === undefined || (expectedSha256 && /^[0-9a-f]{64}$/i.test(expectedSha256)), "invalid expected_sha256");
  if (!host.fetchOriginalImage) throw new ToolError("original image attachment is unavailable");
  const { rel, bytes, sha256 } = await host.fetchOriginalImage({
    downloadUrl, mimeType: str(file?.mime_type), expectedBytes, expectedSha256,
  });
  boardOf(v, board);
  // Recheck after fetching so simultaneous calls for the same file reuse one node.
  const existing = v.itemsOf(board).find(({ id }) => v.get(id)?.file === rel);
  if (existing) return { out: { id: existing.id, asset: rel, bytes, sha256, reused: true } };
  const id = v.withEditSource("ai", () => v.tx(() => {
    const e = extent(host, board);
    const n = v.create({
      type: "text", group: board, file: rel, x: e.x1 + 80, y: e.y0,
      title: str(a.title)?.trim() || str(file?.file_name) || "生成画像",
    });
    v.setExtra(n.id, { originalImage: { bytes, sha256 } });
    putLink(v, board, n.id, "line");
    tidyBoard(host, board, new Set([n.id]));
    return n.id;
  }));
  return { out: { id, asset: rel, bytes, sha256, reused: false }, changed: "画像1個" };
}

async function addSvgDiagram(host: AiHost, a: Json): Promise<{ out: unknown; changed?: string }> {
  const v = host.v;
  const board = boardOf(v, a.board_id);
  const title = str(a.title)?.trim() || "図解";
  need(title.length <= 200, "title is too long");
  const linkTo = str(a.link_to);
  if (linkTo) need(v.get(linkTo), "link_to not found: " + linkTo);
  const d = safeDiagramSvg(str(a.svg) ?? "");
  need(host.rasterize, "Local JPG renderer is unavailable; update BURESUTO");
  const url = await host.rasterize!(d.svg, d.width, d.height);
  need(url.startsWith("data:image/jpeg;base64,"), "Local renderer did not return a JPG");
  const base = title.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "図解";
  const img = await host.fetchImage(url + "#name=" + encodeURIComponent(base + ".jpg"));
  need(/\.jpe?g$/i.test(img.rel), "Stored diagram is not a JPG");
  const id = v.tx(() => {
    const e = extent(host, board);
    const n = v.create({ type: "text", group: board, file: img.rel, title, x: e.x0, y: e.y1 + 60 });
    v.setItemWidth(board, n.id, Math.round(Math.min(720, Math.max(320, d.width * 0.75))));
    v.setExtra(n.id, { diagram: { kind: "svg", svg: d.svg, width: d.width, height: d.height } });
    if (linkTo) putLink(v, linkTo, n.id, "line", str(a.link_label));
    else if (board !== ROOT_ID) putLink(v, board, n.id, "line");
    tidyBoard(host, board, new Set([n.id]));
    return n.id;
  });
  return { out: { id, kind: "svg", asset: img.rel, format: "jpg", width: d.width, height: d.height }, changed: "図解1個" };
}

async function addDiagram(host: AiHost, a: Json): Promise<{ out: unknown; changed?: string }> {
  const v = host.v;
  const board = boardOf(v, a.board_id);
  const text = str(a.text) ?? "";
  need(text.trim(), "text is empty");
  need(text.length <= 20000, "text is too long");
  const kind = str(a.kind);
  need(kind === undefined || (DIAGRAM_KINDS as readonly string[]).includes(kind), `kind must be one of ${DIAGRAM_KINDS.join(", ")}`);
  const direction = a.direction === "LR" || a.direction === "TB" ? a.direction : undefined;
  const linkTo = str(a.link_to);
  if (linkTo) need(v.get(linkTo), `link_to not found: ${linkTo}`);
  const title = str(a.title)?.trim();
  const d = renderDiagram({ kind: kind as DiagramKind | undefined, text, title, direction, note: str(a.note) }, host.textWidth);
  const base = (title || "図解").replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "図解";
  let url: string;
  let ext: string;
  if (host.rasterize) {
    url = await host.rasterize(d.svg, d.width, d.height);
    ext = ".jpg";
  } else {
    const bytes = new TextEncoder().encode(d.svg);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    url = "data:image/svg+xml;base64," + btoa(bin);
    ext = ".svg";
  }
  let img: { rel: string; name: string };
  try {
    img = await host.fetchImage(`${url}#name=${encodeURIComponent(base + ext)}`);
  } catch (e) {
    throw new ToolError(`could not store the diagram: ${(e as Error).message}`);
  }
  const id = v.tx(() => {
    const e = extent(host, board);
    const n = v.create({ type: "text", group: board, file: img.rel, title: title || "図解", x: e.x0, y: e.y1 + 60 });
    // 図は読める大きさで置く(普通の画像の既定 240 では小さい)
    v.setItemWidth(board, n.id, Math.round(Math.min(720, Math.max(320, d.width * 0.75))));
    v.setExtra(n.id, { diagram: { kind: d.kind, text, ...(direction ? { direction } : {}), ...(str(a.note) ? { note: str(a.note) } : {}) } });
    if (linkTo) putLink(v, linkTo, n.id, "line", str(a.link_label));
    tidyBoard(host, board, new Set([n.id]));
    return n.id;
  });
  return { out: { id, kind: d.kind, asset: img.rel, format: ext.slice(1), width: d.width, height: d.height }, changed: "図解1個" };
}

async function addItems(host: AiHost, a: Json): Promise<{ out: unknown; changed?: string }> {
  const v = host.v;
  const board = boardOf(v, a.board_id);
  const items = Array.isArray(a.items) ? (a.items as Json[]) : [];
  const links = Array.isArray(a.links) ? (a.links as Json[]) : [];
  const references = Array.isArray(a.references) ? (a.references as Json[]) : [];
  need(items.length || links.length || references.length, "items is empty");
  need(items.length + references.length <= 300, "too many items at once (max 300)");
  const keys = new Map<string, number>();
  items.forEach((it, i) => {
    const k = str(it.key);
    if (k) {
      need(!keys.has(k), `duplicate key: ${k}`);
      keys.set(k, i);
    }
    need(str(it.title) !== undefined || str(it.image_url) || str(it.image_base64) || str(it.image_asset), `item ${k ?? i} has no title`);
  });
  // 新しい入れ子は、必ず親から先に作る。
  const depthOf = (i: number, visiting = new Set<number>()): number => {
    const parent = str(items[i].inside);
    if (!parent || !keys.has(parent)) return 0;
    need(!visiting.has(i) && visiting.size < 20, "inside is circular or too deep");
    visiting.add(i);
    return 1 + depthOf(keys.get(parent)!, visiting);
  };
  const placeIn = (it: Json): string => {
    const t = str(it.inside);
    if (!t) return board;
    if (!keys.has(t)) return boardOf(v, t);
    need(str(items[keys.get(t)!].type) === "board", `inside: ${t} is not a board item`);
    return "\u0000" + t;
  };
  const where = items.map(placeIn);
  const depths = items.map((_, i) => depthOf(i));
  const quotes = references.map((it) => {
    const id = str(it.id) ?? "";
    const group = placeIn(it);
    need(id !== ROOT_ID && v.get(id), `reference not found: ${id}`);
    need(id !== group, "cannot reference a board in itself");
    return { id, group, x: num(it.x), y: num(it.y) };
  });
  // 先に画像を取ってくる(取れなければ、何も足さずに失敗を返す)
  const imgs = await Promise.all(
    items.map(async (it) => {
      const asset = str(it.image_asset);
      if (asset) {
        need(/^assets\/[^/\\]+$/.test(asset) && !asset.includes(".."), `image_asset must look like assets/xxx.png (the "asset" returned by the upload): ${asset}`);
        return { rel: asset, name: str(it.image_name) ?? asset.split("/").pop()! };
      }
      const b64 = str(it.image_base64);
      if (b64) {
        const m = /^data:([^;,]*)(?:;[^,]*)?;base64,(.*)$/s.exec(b64.trim());
        const payload = (m ? m[2] : b64).replace(/\s+/g, "");
        need(payload.length > 20 && /^[A-Za-z0-9+/_-]+=*$/.test(payload), "image_base64 is not base64");
        need(payload.length <= 21 * 1024 * 1024, "image_base64 is too large (max 15MB decoded)");
        try {
          return await host.fetchImage(`data:${m?.[1] || "image/png"};base64,${payload}#name=${encodeURIComponent(str(it.image_name) ?? str(it.title) ?? "image")}`);
        } catch (e) {
          throw new ToolError(`could not store the image: ${(e as Error).message}`);
        }
      }
      const u = str(it.image_url);
      if (!u) return null;
      need(/^https?:\/\/|^data:/.test(u), `image_url must be http(s) or a data: URL: ${u.slice(0, 60)}`);
      try {
        return await host.fetchImage(u);
      } catch (e) {
        throw new ToolError(`could not download image ${u}: ${(e as Error).message}`);
      }
    }),
  );
  const ref = (s: unknown): string => {
    const t = str(s) ?? "";
    if (keys.has(t)) return "\u0001" + keys.get(t);
    need(v.get(t), `link end not found (neither a key nor an id): ${t}`);
    return t;
  };
  const L = links.map((l) => ({ from: ref(l.from), to: ref(l.to), kind: l.kind, label: str(l.label) }));
  const ids: string[] = [];
  const parents: string[] = [];
  let lineCount = 0;
  const touched = new Set<string>();
  const freshByGroup = new Map<string, Set<string>>();
  const markFresh = (group: string, id: string) => {
    let fresh = freshByGroup.get(group);
    if (!fresh) freshByGroup.set(group, (fresh = new Set()));
    fresh.add(id);
  };
  const quoted: string[] = [];
  const layout = str(a.layout) ?? "new";
  v.withEditSource("ai", () => v.tx(() => {
    // 作る(中のボードを先に)
    const order = items.map((_, i) => i).sort((x, y) => depths[x] - depths[y]);
    const ext = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();
    let k = 0;
    for (const i of order) {
      const it = items[i];
      const g = where[i].startsWith("\u0000") ? ids[keys.get(where[i].slice(1))!] : where[i];
      if (!ext.has(g)) ext.set(g, extent(host, g));
      const e = ext.get(g)!;
      const img = imgs[i];
      const t = str(it.type) === "board" ? "group" : str(it.type) === "note" ? "note" : "text";
      const n = v.create({
        type: img ? "text" : t,
        title: str(it.title) ?? img?.name ?? "",
        body: t === "note" ? str(it.body) ?? "" : "",
        group: g,
        // 置き場所の無い物は、今ある物の「下」へ(右へ足していくと、1 件ずつ書くたびに横へ伸びていく: 2026-12-09)
        x: Math.round(num(it.x) ?? e.x0 + (k % 4) * 30),
        y: Math.round(num(it.y) ?? e.y1 + 60 + k * 40),
        color: col(it.color) ?? 0,
        fill: col(it.fill) || undefined,
        file: img?.rel,
      });
      ids[i] = n.id;
      parents[i] = g;
      touched.add(g);
      if (num(it.x) === undefined || num(it.y) === undefined) markFresh(g, n.id);
      k++;
    }
    for (const quote of quotes) {
      const g = quote.group.startsWith("\u0000") ? ids[keys.get(quote.group.slice(1))!] : quote.group;
      if (v.itemPos(g, quote.id)) continue;
      const e = extent(host, g);
      if (!v.addRef(g, quote.id, Math.round(quote.x ?? e.x0), Math.round(quote.y ?? e.y1 + 60))) continue;
      quoted.push(quote.id);
      touched.add(g);
      if (quote.x === undefined || quote.y === undefined) markFresh(g, quote.id);
    }
    const id = (r: string) => (r.startsWith("\u0001") ? ids[Number(r.slice(1))] : r);
    const linked = new Set<string>();
    for (const l of L) {
      const from = id(l.from), to = id(l.to);
      if (from === to) continue;
      putLink(v, from, to, l.kind, l.label);
      linked.add(from);
      linked.add(to);
      lineCount++;
    }
    ids.forEach((item, i) => {
      if (linked.has(item)) return;
      putLink(v, parents[i], item, "line");
      lineCount++;
    });
    // 置き場所の無い物は、つながっている物の近くへ(そのあと整理)
    if (layout !== "none")
      for (const g of touched) {
        const fresh = freshByGroup.get(g) ?? new Set<string>();
        if (!fresh.size && layout !== "all") continue;
        const nb = new Map<string, string[]>();
        for (const [x, y] of boardLinks(v, g)) (nb.get(x) ?? nb.set(x, []).get(x)!).push(y), (nb.get(y) ?? nb.set(y, []).get(y)!).push(x);
        const placed = new Set([...v.itemsOf(g).map((m) => m.id)].filter((x) => !fresh.has(x)));
        const pos: { id: string; x: number; y: number }[] = [];
        let left = [...fresh];
        for (let round = 0; round < 50 && left.length; round++) {
          const next: string[] = [];
          for (const f of left) {
            const anchor = (nb.get(f) ?? []).find((x) => placed.has(x));
            if (!anchor) {
              next.push(f);
              continue;
            }
            const p = v.itemPos(g, anchor)!, kk = pos.length;
            const ang = (kk * 2.4) % (Math.PI * 2);
            const q = { id: f, x: Math.round(p.x + Math.cos(ang) * 220), y: Math.round(p.y + Math.sin(ang) * 140) };
            pos.push(q);
            v.move(g, [q]);
            placed.add(f);
          }
          if (next.length === left.length) break;
          left = next;
        }
        // 新しい物だけを動かす(今の物はよける)。"all" ならボード全体
        tidyBoard(host, g, layout === "all" ? null : fresh);
      }
  }));
  const made = items.map((it, i) => ({ ...(str(it.key) ? { key: str(it.key) } : {}), id: ids[i], ...(imgs[i] ? { file: imgs[i]!.rel } : {}) }));
  return { out: { added: made, lines: lineCount, ...(references.length ? { quoted } : {}) },
    changed: items.length || quoted.length || lineCount
      ? `${items.length} 個追加・${quoted.length} 個引用・${lineCount} 本接続`
      : undefined };
}
