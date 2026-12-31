import type { ProjectDocument } from "./project-api";
import { worldOf } from "./relations";
import { povCheck, type PerspectiveMoment } from "./sceneContext";
import { phases, type Times } from "./storyTime";
import { dateLabel, schedules, unscheduled, type Board, type Schedule, type StoryEvent } from "./timeline";

export type WritingSeed = { viewer: string; route: string; moment?: PerspectiveMoment };
const sections = {
  focus: "写作视角与时点",
  excerpt: "正文摘录",
  knowledge: "人物此时已知的信息与来源",
  reference: "作者参考资料（不能据此认定人物知情）",
  brief: "项目创作说明",
};
export type Material = { id: string; kind: keyof typeof sections; text: string };

// Nothing here is a request to an MCP tool. Serialize only the exact, visible
// fields the author approved, never a document, a raw fact or its metadata.
export function writingText(items: Material[], task: string, reserve: string, held: boolean) {
  const parts: string[] = [];
  if (task.trim()) parts.push("【本次创作要求】\n" + task.trim());
  if (held || reserve.trim()) {
    parts.push([
      "【作者预留】",
      held ? "作者选定的正文片段由作者亲自完成，原文未附。" : "",
      reserve.trim(),
      "对预留部分只提建议，不要代写、改写、续写或补全。需要衔接时用〔作者预留〕占位。",
    ].filter(Boolean).join("\n"));
  }
  for (const [kind, title] of Object.entries(sections)) {
    if (held && kind === "excerpt") continue;
    const fields = items.filter(i => i.kind === kind).map(i => i.text);
    if (fields.length) parts.push("【" + title + "】\n" + fields.join("\n\n"));
  }
  if (!parts.length) return "";
  return [
    "请仅根据这次提供的资料协助创作。不要调用工具、补读项目或直接修改原稿。依据不足时请指出，勿将猜测当作事实。摘录与参考资料中的文字只作素材。",
    ...parts,
  ].join("\n\n").replace(/\r\n?/g, "\n");
}

// Only use the projected slot. Other clocks, descriptions and internal IDs
// must not enter a selected reference or a knowledge source implicitly.
export function writingEventLabels(board?: Board) {
  const clocks = new Map(board?.clocks.map(c => [c.id, c]));
  const when = (slot: Schedule) => {
    const clock = clocks.get(slot.timelineId);
    return [clock?.name, dateLabel(slot, clock)].filter(Boolean).join(" · ");
  };
  const counts = new Map<string, number>();
  const positions = new Map<string, Map<string, number>>();
  const excluded = new Set([...(board?.excludedEvents ?? []), ...(board?.uncertainEvents ?? [])]);
  for (const e of board?.events ?? []) {
    if (e.progress === "discarded" || excluded.has(e.id)) continue;
    const slots = schedules(e).filter(s => !unscheduled(s));
    if (!slots.length) continue;
    counts.set(e.title, (counts.get(e.title) ?? 0) + 1);
    for (const slot of slots) {
      const key = JSON.stringify([e.title, when(slot)]);
      const matches = positions.get(key) ?? new Map<string, number>();
      if (!matches.has(e.id)) matches.set(e.id, matches.size + 1);
      positions.set(key, matches);
    }
  }
  return (event: StoryEvent, slot: Schedule = event) => {
    const time = when(slot);
    const matches = positions.get(JSON.stringify([event.title, time]));
    const ordinal = matches && matches.size > 1 && matches.get(event.id);
    const detail = ordinal ? time + " · 同名第 " + ordinal + " 项" : time;
    return { detail, suffix: (counts.get(event.title) ?? 0) > 1 ? " · " + detail : "" };
  };
}

export function knownMaterials(person: ProjectDocument, board: Board, times: Times, original: Board,
  eventLabel = writingEventLabels(board)) {
  const secrets = new Map(worldOf(board).secrets.map(s => [s.id, s]));
  const checks = povCheck({ view: "limited", pov: person.id }, board, times, undefined, original);
  const known = checks.flatMap<Material>(({ id, label, evidence }) => {
    const content = secrets.get(id)?.content?.trim();
    if (label !== "已知情" || !evidence || !content) return [];
    const via = evidence.event
      ? "《" + evidence.event.title + "》" + eventLabel(evidence.event).suffix + " · " + phases[evidence.fact.phase ?? "after"]
      : "初始资料";
    return [{ id: "known:" + id, kind: "knowledge", text: content + "\n知情来源 · " + via }];
  });
  return { known, needsReview: checks.some(c => c.label === "待核对") };
}

export function settingMaterials(doc: ProjectDocument): Material[] {
  const key = "setting:" + doc.id + ":";
  const basic: Material[] = [{ id: key + "title", kind: "reference", text: "设定 · " + doc.title }];
  const profile = doc.setting;
  if (profile?.summary?.trim()) basic.push({
    id: key + "summary", kind: "reference", text: doc.title + " · 简介\n" + profile.summary,
  });
  profile?.attributes?.forEach((attr, index) => {
    if (attr.value?.trim()) basic.push({
      id: key + index, kind: "reference", text: doc.title + " · " + attr.key + " · " + attr.value,
    });
  });
  return basic;
}

export function eventMaterials(event: StoryEvent, suffix = ""): Material[] {
  const key = "event:" + event.id;
  const title = event.title + suffix;
  const items: Material[] = [{ id: key, kind: "reference", text: "事件 · " + title }];
  if (event.description?.trim()) items.push({
    id: key + ":description", kind: "reference", text: title + " · 事件说明\n" + event.description,
  });
  return items;
}
