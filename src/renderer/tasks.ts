// タスクの画面(2026-12-04 修正25 の 3 段目)。全部のボードのチェックリストの行を、期限で分けて 1 か所で見る・済みにする・足す。
// 済みにした物は、スマホが次に聞きに来たとき一覧から消える(スマホで済みにした物は、こちらの行に印が付く)
import { addTask, collectTasks, setTaskDone, type Task } from "../core/tasks";
import { ROOT_ID } from "../core/types";
import type { Vault } from "../core/vault";
import { T } from "./strings";
import { h } from "./ui";

export interface TaskHost {
  vault(): Vault;
  /** そのボードを開いて、その物を見せる */
  reveal(board: string, id: string): void;
}

const pad = (n: number) => String(n).padStart(2, "0");
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export class TaskPanel {
  private back: HTMLElement | null = null;
  private off: (() => void) | null = null;

  constructor(private host: TaskHost) {}

  get open(): boolean {
    return !!this.back;
  }

  toggle(): void {
    if (this.back) return this.close();
    const list = h("div", { class: "task-list" });
    const text = h("input", { type: "text", class: "ask-input task-new", placeholder: T.tasksAddPh }) as HTMLInputElement;
    const due = h("input", { type: "date", class: "task-due" }) as HTMLInputElement;
    const time = h("input", { type: "time", class: "task-time" }) as HTMLInputElement;
    const add = h("button", { class: "btn primary", text: T.tasksAdd });
    const doAdd = () => {
      const t = text.value.trim();
      if (!t) return;
      addTask(this.host.vault(), t, due.value || undefined, due.value && time.value ? time.value : undefined);
      text.value = "";
      time.value = "";
      text.focus();
    };
    add.onclick = doAdd;
    text.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.isComposing) doAdd();
      if (e.key === "Escape") this.close();
    });
    const close = h("button", { class: "btn", text: T.tasksClose });
    close.onclick = () => this.close();
    const box = h("div", { class: "modal tasks-modal" },
      h("div", { class: "modal-title", text: T.tasksTitle }),
      h("div", { class: "task-add" }, text, due, time, add),
      h("p", { class: "muted small", text: T.tasksHelp }),
      list,
      h("div", { class: "row-end" }, close));
    this.back = h("div", { class: "backdrop" }, box);
    this.back.addEventListener("mousedown", (e) => e.target === this.back && this.close());
    this.back.addEventListener("keydown", (e) => e.key === "Escape" && this.close());
    document.body.append(this.back);
    const draw = () => this.draw(list);
    draw();
    this.off = this.host.vault().onChange(() => draw());
    text.focus();
  }

  close(): void {
    this.off?.();
    this.off = null;
    this.back?.remove();
    this.back = null;
  }

  private draw(list: HTMLElement): void {
    const v = this.host.vault();
    const all = collectTasks(v);
    const today = todayStr();
    const groups: [string, Task[]][] = [
      [T.tasksLate, all.filter((t) => !t.done && t.due && t.due < today)],
      [T.tasksToday, all.filter((t) => !t.done && t.due === today)],
      [T.tasksLater, all.filter((t) => !t.done && t.due && t.due > today)],
      [T.tasksNoDue, all.filter((t) => !t.done && !t.due)],
      [T.tasksDone, all.filter((t) => t.done).slice(0, 30)],
    ];
    const rows: HTMLElement[] = [];
    for (const [label, ts] of groups) {
      if (!ts.length) continue;
      rows.push(h("div", { class: "task-head", text: `${label}(${ts.length})` }));
      for (const t of ts) {
        const cb = h("input", { type: "checkbox" }) as HTMLInputElement;
        cb.checked = t.done;
        cb.onchange = () => setTaskDone(v, t.id, cb.checked);
        const board = t.boards[0];
        const where = board === ROOT_ID ? T.home : v.get(board)?.title ?? "";
        const name = h("button", { class: "task-text", text: t.text, title: T.tasksJump });
        name.onclick = () => {
          this.close();
          this.host.reveal(board, t.note);
        };
        rows.push(h("div", { class: "task-row" + (t.done ? " done" : "") }, cb, name,
          h("span", { class: "task-when", text: t.due ? t.due.slice(5) + (t.time ? " " + t.time : "") : "" }),
          h("span", { class: "task-where muted small", text: `${t.noteTitle || ""}${where ? " · " + where : ""}` })));
      }
    }
    list.replaceChildren(...(rows.length ? rows : [h("p", { class: "muted", text: T.tasksNone })]));
  }
}
