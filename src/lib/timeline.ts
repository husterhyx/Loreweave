import { invoke, type ProjectDocument } from "./project-api";
import type { Memory } from "./memory";

export const modes = {
  free: "自由描述",
  date: "公历日期",
  day: "相对天数",
  custom: "自定义纪年",
  order: "纯事件顺序",
};
export const levels = { core: "核心事件", major: "重要事件", normal: "普通事件", detail: "日常细节" };
export const stages = { idea: "构思中", planned: "已确定", written: "已写入正文", discarded: "已废弃" };
export const roles = { primary: "主要来源", recall: "回忆", mention: "提及", note: "补充说明" };
export const links = {
  before: "发生在此事之前",
  after: "发生在此事之后",
  same: "同时发生",
  parallel: "跨线对应",
  causes: "导致此事发生",
};
export type Clock = {
  color?: string;
  periods?: string[];
  id: string;
  name: string;
  mode: keyof typeof modes;
};
export type Anchor = {
  documentId: string;
  sourceRevision: string;
  role: keyof typeof roles;
  excerpt: string;
  state?: "current" | "missing" | "stale";
  position?: number | null;
};
export type StoryEvent = {
  timeConflict?: boolean;
  id: string;
  revision: string;
  title: string;
  description: string;
  outcome: string;
  start: string;
  end: string;
  duration: string;
  rank: number | null;
  timelineId: string;
  importance: keyof typeof levels;
  progress: keyof typeof stages;
  parentId: string;
  people: string[];
  participantIds?: string[];
  placeId?: string;
  tags: string[];
  place: string;
  documentIds: string[];
  relations: { target: string; kind: keyof typeof links }[];
  sources: Anchor[];
  memoryIds: string[];
};
export const cleanFilter = {
  timelineId: "",
  person: "",
  query: "",
  progress: "",
  importance: "",
  documentId: "",
  range: "",
  tag: "",
};
export type Filters = typeof cleanFilter;
export type Board = {
  projectType?: string;
  revision: string;
  selected: string;
  clocks: Clock[];
  events: StoryEvent[];
  direct: boolean;
  directAnchors?: boolean;
  anchorProposals?: {
    id: string;
    documentId: string;
    expectedRevision: string;
    items: {
      blockIndex: number;
      offset: number;
      endBlockIndex?: number;
      endOffset?: number;
      stamp: import("./storyTime").Stamp;
      excerpt: string;
    }[];
  }[];
  pending: { id: string; base: string; event: StoryEvent }[];
  views: { id: string; name: string; filters: Filters }[];
};
export type TimelineRequest = { selection?: string; memory?: Memory; eventId?: string; documentId?: string };
export type TimelineSession = {
  projectId: string;
  request: TimelineRequest;
  paused: boolean;
  key: number;
};

// The sidebar reopens the paused view. An explicit target starts its own editor or view.
export function openTimelineSession(
  current: TimelineSession | null,
  projectId: string,
  request?: TimelineRequest,
): TimelineSession {
  if (!request && current?.paused && current.projectId === projectId) return { ...current, paused: false };
  return { projectId, request: request ?? {}, paused: false, key: (current?.key ?? 0) + 1 };
}
export const timelineApi = {
  load: (projectId: string) => invoke<Board>("project_timeline", { projectId }),
  save: (projectId: string, expectedRevision: string, action: Record<string, unknown>) =>
    invoke<Board>("save_timeline", { projectId, expectedRevision, action }),
};
export function eventInput(e: StoryEvent) {
  const {
    id,
    revision,
    title,
    description,
    outcome,
    start,
    end,
    duration,
    rank,
    timelineId,
    importance,
    progress,
    parentId,
    people,
    tags,
    place,
    documentIds,
    relations,
    sources,
  } = e;
  return {
    ...(id ? { eventId: id, expectedRevision: revision } : {}),
    title,
    description,
    outcome,
    start,
    end,
    duration,
    rank,
    timelineId,
    importance,
    progress,
    parentId,
    people,
    tags,
    place,
    documentIds,
    relations,
    ...(e.participantIds !== undefined ? { participantIds: e.participantIds } : {}),
    ...(e.placeId !== undefined ? { placeId: e.placeId } : {}),
    sources: sources.map(({ state, position, ...a }) => a),
  };
}
export function blank(timelineId: string): StoryEvent {
  return {
    id: "",
    revision: "",
    timelineId: timelineId || "main",
    title: "",
    description: "",
    outcome: "",
    start: "",
    end: "",
    duration: "",
    rank: null,
    parentId: "",
    importance: "normal",
    progress: "idea",
    people: [],
    place: "",
    documentIds: [],
    tags: [],
    relations: [],
    sources: [],
    memoryIds: [],
  };
}
export const unscheduled = (e: StoryEvent) => !e.start && e.rank == null;
export function dateLabel(e: StoryEvent, clock?: Clock) {
  const fmt = (v: string) => (clock?.mode === "day" ? "第 " + v + " 天" : v);
  return (
    (e.start ? fmt(e.start) : e.rank != null ? "顺序 " + e.rank : "未排期") +
    (e.end ? " – " + fmt(e.end) : "")
  );
}
export const needsReview = (e: StoryEvent) => e.sources.some((a) => a.state && a.state !== "current");
export type Occurrence = { event: StoryEvent; source?: Anchor; depth: number; children?: boolean };
export function actors(e: StoryEvent, docs: Map<string, ProjectDocument>) {
  return e.people.map((name, i) => {
    const id = e.participantIds?.[i] || "";
    const doc = docs.get(id);
    const group = doc?.setting?.base === "group";
    const invalid = !!id && !group && doc?.setting?.base !== "character";
    return { key: id ? "id:" + id : name, label: doc?.title ?? name, name, id, group, invalid };
  });
}
export function timelineRows(
  events: StoryEvent[],
  f: Filters,
  layout: string,
  docs: ProjectDocument[],
  collapsed: Set<string>,
  timeLinks?: ReadonlyMap<string, readonly { docId: string }[]>,
): Occurrence[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const doc = byId.get(f.documentId);
  const q = f.query.trim().toLowerCase();
  const matches = events.filter(
    (e) =>
      (!f.timelineId || f.timelineId === e.timelineId) &&
      (!f.person ||
        actors(e, byId).some((a) => a.key === f.person) ||
        (!f.person.startsWith("id:") && e.people.includes(f.person))) &&
      (!f.tag || e.tags.includes(f.tag)) &&
      (!f.importance || f.importance === e.importance) &&
      (f.progress ? f.progress === e.progress : e.progress !== "discarded") &&
      (!q ||
        [
          e.title,
          e.description,
          e.outcome,
          e.place,
          ...e.tags,
          ...e.people,
          ...[...(e.participantIds ?? []), e.placeId ?? ""].flatMap((id) => {
            const d = byId.get(id);
            return d ? [d.title, ...(d.setting?.aliases.map((a) => a.name) ?? [])] : [];
          }),
        ].some((v) => v.toLowerCase().includes(q))) &&
      (!f.documentId ||
        timeLinks?.get(e.id)?.some((p) => p.docId === f.documentId) ||
        e.sources.some((a) => a.documentId === f.documentId) ||
        e.documentIds.includes(f.documentId) ||
        e.participantIds?.includes(f.documentId) ||
        e.placeId === f.documentId ||
        (doc?.kind === "setting" &&
          !doc.setting &&
          e.people.some((n, i) => !e.participantIds?.[i] && n === doc.title))) &&
      (!f.range ||
        (f.range === "unplanned"
          ? unscheduled(e)
          : f.range === "conflict"
            ? e.timeConflict
            : needsReview(e))),
  );
  if (layout === "narrative") {
    const idx = new Map(docs.map((d, i) => [d.id, i]));
    const key = (s: Anchor) => idx.get(s.documentId) ?? Number.MAX_SAFE_INTEGER;
    return matches
      .flatMap((event) =>
        event.sources
          .filter((s) => !f.documentId || s.documentId === f.documentId)
          .map((source) => ({ event, source, depth: 0 })),
      )
      .sort(
        (a, b) =>
          key(a.source) - key(b.source) || (a.source.position ?? Infinity) - (b.source.position ?? Infinity),
      );
  }
  if (layout !== "tree") return matches.map((event) => ({ event, depth: 0 }));
  const ids = new Set(matches.map((e) => e.id));
  const children = new Map<string, StoryEvent[]>();
  for (const e of matches) {
    const p = ids.has(e.parentId) ? e.parentId : "";
    if (!children.has(p)) children.set(p, []);
    children.get(p)!.push(e);
  }
  const result: Occurrence[] = [];
  const stack = (children.get("") ?? []).map((event) => ({ event, depth: 0 })).reverse();
  while (stack.length) {
    const item = stack.pop()!;
    const nested = children.get(item.event.id) ?? [];
    result.push({ ...item, children: nested.length > 0 });
    if (!collapsed.has(item.event.id))
      for (let i = nested.length - 1; i >= 0; i--) stack.push({ event: nested[i], depth: item.depth + 1 });
  }
  return result;
}
export function trackGroups(events: StoryEvent[], clock: Clock) {
  const cols: { label: string; items: StoryEvent[] }[] = [];
  for (const e of events) {
    const last = cols.at(-1);
    if (last && e.start && (clock.mode === "date" || clock.mode === "day") && last.items[0].start === e.start)
      last.items.push(e);
    else cols.push({ label: dateLabel(e, clock), items: [e] });
  }
  return cols;
}
