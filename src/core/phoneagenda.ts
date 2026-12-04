import { dayBranches } from "./dayboard";
import { dayGroups, isDayGroup, preferredDay } from "./records";
import type { Task } from "./tasks";
import type { Vault } from "./vault";

/** 期限のないタスクにも、チェックリストが置かれた日付があれば付ける。 */
export function phoneTasks(v: Vault, tasks: Task[]) {
  const datesByNote = new Map<string, string[]>();
  const datesFor = (id: string): string[] => {
    const cached = datesByNote.get(id);
    if (cached) return cached;
    const seen = new Set<string>([id]);
    const dates = new Set<string>();
    const todo = [id];
    while (todo.length) {
      const item = todo.pop()!;
      for (const parent of [...v.parentsOf(item), ...v.quotedBy(item)]) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        const day = isDayGroup(v, parent);
        if (day) dates.add(day.date);
        else todo.push(parent);
      }
    }
    const result = [...dates].sort();
    datesByNote.set(id, result);
    return result;
  };
  return tasks.filter(t => !t.done).map(t => ({
    id: t.id, text: t.text, list: t.noteTitle,
    ...(t.due ? { due: t.due } : { days: datesFor(t.note) }),
    ...(t.time ? { time: t.time } : {}),
  }));
}

/** その日の日付ボードと「予定」の枝から、予定表・時間割の本文だけを取得する。 */
export function phoneSchedule(v: Vault, date: string): { id: string; title: string; body: string }[] {
  const day = preferredDay(v, dayGroups(v).filter(d => d.date === date));
  if (!day) return [];
  const direct = v.itemsOf(day);
  const branch = dayBranches(v, day)?.branches["予定"] ?? direct.find(m => v.get(m.id)?.title.trim() === "予定")?.id;
  const candidates = new Set(direct.map(m => m.id));
  if (branch) {
    // 「予定」からつながるグループの中を見る。つながった他テーマのボードには進まない。
    const node = v.get(branch)!;
    const groups = new Set<string>(node.type === "group" ? [branch] : []);
    for (const link of node.links) {
      if (!v.itemPos(day, link.to)) continue;
      candidates.add(link.to);
      if (v.get(link.to)?.type === "group") groups.add(link.to);
    }
    for (const group of groups) {
      for (const item of v.itemsOf(group)) candidates.add(item.id);
    }
  }
  return [...candidates].flatMap(id => {
    const note = v.get(id);
    if (note?.type !== "note" || !note.body.trim() || !/予定表|時間割|時刻表|スケジュール|^予定$/.test(note.title)) return [];
    const dated = /^\d{4}-\d{2}-\d{2}/.exec(note.title.trim());
    if (dated && dated[0] !== date) return [];
    return [{ id, title: note.title, body: note.body }];
  });
}
