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
  before: "必须早于",
  after: "必须晚于",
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
export type Plot = { id: string; name: string; description: string; group: string; color: string };
export type Schedule = {
  timelineId: string;
  start: string;
  end: string;
  at?: string;
  duration: string;
  rank?: number | null;
  sequence?: number | null;
  position?: "before" | "after" | "first" | "last" | "waiting";
  relativeTo?: string;
  inheritedFrom?: string;
  detachSame?: boolean;
};
export type StoryEvent = {
  requirement?: import("./branches").Rule | null;
  changes?: import("./relations").Change[];
  minor?: boolean;
  schedules?: Schedule[];
  plotIds?: string[];
  sequence?: number | null;
  at?: string;
  timeConflict?: boolean;
  // Read-only scope of the warning. Older boards supply just the summary.
  timeConflictLines?: string[];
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
  plots: "",
  timelineId: "",
  person: "",
  coPerson: "",
  query: "",
  progress: "",
  importance: "",
  documentId: "",
  range: "",
  tag: "",
};
export type Filters = typeof cleanFilter;
export type Board = {
  branches?: import("./branches").Story;
  projectedRoute?: string;
  projectedNodes?: Pick<import("./branches").Run, "status" | "choices">;
  excludedEvents?: string[];
  uncertainEvents?: string[];
  // Time-only projection for explicitly anchored events in shared scenes.
  anchorTimes?: Record<string, Record<string, {
    title: string;
    slot: Schedule;
    varies: boolean;
    conflict: boolean;
  }>>;
  world?: import("./relations").World;
  orderWarning?: string;
  plots?: Plot[];
  lineOrder?: Record<string, string[]>;
  projectType?: string;
  // Frontend only. Confirmed preference writes keep route previews valid,
  // but the server still requires the new revision for the next write.
  storyRevision?: string;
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
export type CollaborationSave = { previousRevision: string; board: Board };
export type TimelineRequest = {
  proposalId?: string;
  selection?: string;
  memory?: Memory;
  eventId?: string;
  routeId?: string;
  timelineId?: string;
  returnToPair?: boolean;
  documentId?: string;
};
export type TimelineSession = {
  projectId: string;
  request: TimelineRequest;
  relationBoard?: Board;
  paused: boolean;
  key: number;
};

// Only the sidebar and an event opened from the pair's own history resume
// the paused view. Other explicit targets must still start a fresh session.
export function openTimelineSession(
  current: TimelineSession | null,
  projectId: string,
  request?: TimelineRequest,
): TimelineSession {
  if (current?.paused && current.projectId === projectId && (!request || (request.returnToPair && request.eventId)))
    return { ...current, request: request ?? current.request, paused: false };
  return { projectId, request: request ?? {}, paused: false, key: (current?.key ?? 0) + 1 };
}
export type PreviewTimes = Record<string, Pick<StoryEvent, "relations" | "timeConflict" | "timeConflictLines"> & { schedules: Schedule[] }>;
export const timelineApi = {
  load: (projectId: string) => invoke<Board>("project_timeline", { projectId }),
  previewTimes: async (projectId: string, expectedRevision: string, draft: StoryEvent) => {
    const { eventId, expectedRevision: revision, progress, relations, schedules: slots } =
      eventInput({ ...draft, schedules: schedules(draft) });
    return invoke<PreviewTimes>("preview_event_times", {
      projectId, expectedRevision, detachSame: detachesSame(draft),
      event: { eventId, expectedRevision: revision, progress, relations, schedules: slots },
    });
  },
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
    ...(e.schedules
      ? {
          schedules: e.schedules.map(({ sequence, rank, inheritedFrom, detachSame, ...s }) => {
            // A placement moves the group. Only editing start/at clears the
            // inheritance marker and makes the displayed time an assignment.
            return inheritedFrom ? { ...s, start: "", at: "" } : s;
          }),
        }
      : {}),
    ...(!e.schedules && e.at ? { at: e.at } : {}),
    ...(e.plotIds ? { plotIds: e.plotIds } : {}),
    ...(e.requirement !== undefined ? { requirement: e.requirement } : {}),
    ...(e.changes ? { changes: e.changes } : {}),
    ...(e.minor !== undefined ? { minor: e.minor } : {}),
    ...(id ? { eventId: id, expectedRevision: revision } : {}),
    title,
    description,
    outcome,
    start: e.schedules?.[0]?.inheritedFrom ? "" : start,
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
export const unscheduled = (e: Schedule) =>
  e.position === "waiting" || (!e.start && e.rank == null && e.sequence == null && !e.position);
export function schedules(e: StoryEvent): Schedule[] {
  if (e.schedules) return e.schedules;
  const { timelineId, start, end, at, duration, rank, sequence } = e;
  return timelineId ? [{ timelineId, start, end, duration, at, rank, sequence }] : [];
}
// Confirming on one slot detaches this event in both directions on every clock.
export const detachesSame = (e: StoryEvent) =>
  schedules(e).some(s => s.position === "waiting" && s.detachSame === true);
export const vacant = (timelineId: string): Schedule => ({ timelineId, start: "", end: "", duration: "" });
export function useSlots(slots: Schedule[]): Partial<StoryEvent> {
  const s = slots[0] ?? vacant("");
  return {
    schedules: slots,
    timelineId: s.timelineId,
    start: s.start,
    end: s.end,
    duration: s.duration,
    rank: s.rank ?? null,
    at: s.at,
    sequence: s.sequence,
  };
}
export function conflictOn(e: StoryEvent, line: string) {
  return e.timeConflictLines?.includes(line) ?? !!e.timeConflict;
}
export function onLine(e: StoryEvent, line: string): StoryEvent | undefined {
  if (!e.schedules) return e.timelineId === line ? e : undefined;
  const s = e.schedules.find((s) => s.timelineId === line);
  return s ? { ...e, ...s, rank: s.rank ?? null, at: s.at, sequence: s.sequence, timeConflict: conflictOn(e, line) } : undefined;
}
const projected = new WeakMap<Board, Map<string, StoryEvent[]>>();
export function lineEvents(b: Board, line: string) {
  let byLine = projected.get(b);
  if (!byLine) {
    byLine = new Map();
    projected.set(b, byLine);
  }
  const cached = byLine.get(line);
  if (cached) return cached;
  const order = b.lineOrder?.[line];
  const index = new Map(order?.map((id, i) => [id, i]));
  const events = b.events.flatMap((e) => onLine(e, line) ?? []);
  if (order) events.sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity));
  byLine.set(line, events);
  return events;
}
export function viewEvents(b: Board, layout: string, filter: Filters) {
  if (["story", "tracks", "lanes"].includes(layout)) {
    const all = b.clocks
      .filter((c) => !filter.timelineId || c.id === filter.timelineId)
      .flatMap((c) => lineEvents(b, c.id));
    if (!filter.timelineId && layout === "story") all.push(...b.events.filter((e) => !schedules(e).length));
    return all;
  }
  return filter.timelineId ? lineEvents(b, filter.timelineId) : b.events;
}
export function simultaneous(events: StoryEvent[]) {
  const links = new Map<string, string[]>();
  const groups = new Map<string, string[]>();
  for (const e of events) links.set(e.id, []);
  for (const e of events)
    for (const r of e.relations)
      if (r.kind === "same" && links.has(r.target)) {
        links.get(e.id)!.push(r.target);
        links.get(r.target)!.push(e.id);
      }
  for (const e of events) {
    if (groups.has(e.id)) continue;
    const group = [e.id];
    groups.set(e.id, group);
    for (let i = 0; i < group.length; i++)
      for (const id of links.get(group[i])!)
        if (!groups.has(id)) {
          group.push(id);
          groups.set(id, group);
        }
  }
  return groups;
}
// The editor needs synchronous group membership while a relation is being edited.
// The desktop comparison supplies the native save projection instead of re-solving it.
function localTimes(board: Board, events: StoryEvent[], draft: StoryEvent): PreviewTimes {
  const detach = detachesSame(draft);
  const dated = new Set(board.clocks.filter(c => c.mode === "day" || c.mode === "date").map(c => c.id));
  const rows: PreviewTimes = Object.fromEntries(events.map(e => [e.id, {
    relations: e.relations.filter(r => !(detach && r.kind === "same" && (r.target === draft.id || e.id === draft.id))),
    schedules: schedules(e).map(s => {
      const { inheritedFrom, ...raw } = s;
      if (s.position === "waiting" || inheritedFrom || (dated.has(s.timelineId) && !s.start))
        return { timelineId: s.timelineId, start: "", end: s.position === "waiting" ? "" : s.end, duration: s.duration };
      return raw;
    }),
  }]));
  const active = events.filter(e => e.progress !== "discarded").map(e => ({ ...e, relations: rows[e.id].relations }));
  for (const { id: line, mode } of board.clocks) {
    const slots = new Map(active.map(e => [e.id, rows[e.id].schedules.find(s => s.timelineId === line)]));
    const groups = simultaneous(active.filter(e => slots.get(e.id)));
    const precision = (s: Schedule) => (s.start ? 2 : 0) + (s.at ? 1 : 0);
    for (const group of new Set(groups.values())) {
      if (group.length < 2) continue;
      const fixed = group.filter(id => !unscheduled(slots.get(id)!));
      const donor = fixed.sort((a, b) => precision(slots.get(b)!) - precision(slots.get(a)!))[0];
      if (!donor) continue;
      const source = slots.get(donor)!;
      const conflict = (mode === "day" || mode === "date") && fixed.some(id => {
        const s = slots.get(id)!;
        if (!s.start || !source.start) return false;
        const same = mode === "day" ? Number(s.start) === Number(source.start) : s.start === source.start;
        return !same || (!!s.at && !!source.at && s.at !== source.at);
      });
      for (const id of group) {
        const slot = slots.get(id)!;
        if (conflict) {
          rows[id].timeConflict = true;
          (rows[id].timeConflictLines ??= []).push(line);
        } else if (unscheduled(slot)) Object.assign(slot, {
          inheritedFrom: donor, start: source.start, at: source.at, sequence: source.sequence ?? source.rank,
        });
      }
    }
  }
  return rows;
}

export function projectTimes(board: Board, draft: StoryEvent, native?: PreviewTimes): Board {
  const events = board.events.map(e => e.id === draft.id ? draft : e);
  if (!draft.id) events.push(draft);
  const times = native ?? localTimes(board, events, draft);
  return { ...board, events: events.map(e => {
    const row = times[e.id];
    return { ...e, ...useSlots(row.schedules), relations: row.relations,
      timeConflict: !!row.timeConflict, timeConflictLines: row.timeConflictLines };
  }) };
}

export function plotIds(f: Filters) {
  return f.plots?.split(",").filter(Boolean) ?? [];
}
export const hasWaiting = (e: StoryEvent) => !schedules(e).length || schedules(e).some(unscheduled);

export function dateLabel(e: Schedule, clock?: Clock) {
  const fmt = (v: string) => (clock?.mode === "day" ? "第 " + v + " 天" : v);
  return (
    (e.start ? fmt(e.start) : unscheduled(e) ? "待安排" : "已安排") +
    (e.at ? " · " + e.at : "") +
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
export function selectedCharacter(key: string, docs: Map<string, ProjectDocument>) {
  const doc = key?.startsWith("id:") ? docs.get(key.slice(3)) : undefined;
  return doc?.kind === "setting" && doc.setting?.base === "character" ? doc : undefined;
}

export function timelineRows(
  events: StoryEvent[],
  f: Filters,
  layout: string,
  docs: ProjectDocument[],
  collapsed: Set<string>,
  timeLinks?: ReadonlyMap<string, readonly { docId: string }[]>,
  board?: Board,
): Occurrence[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const first = selectedCharacter(f.person, byId);
  const second = selectedCharacter(f.coPerson, byId);
  function participating(e: StoryEvent) {
    // A stale saved pair must never broaden into a name or single-person search.
    if (f.coPerson) {
      if (!first || !second || first.id === second.id) return false;
      return [first.id, second.id].every(id => e.people.some((_, i) => e.participantIds?.[i] === id));
    }
    return !f.person || actors(e, byId).some(a => a.key === f.person) ||
      (!f.person.startsWith("id:") && e.people.includes(f.person));
  }
  const doc = byId.get(f.documentId);
  const q = f.query.trim().toLowerCase();
  const wanted = plotIds(f);
  const plotNames = new Map(board?.plots?.map((p) => [p.id, [p.name, p.group]]));
  const clocks = new Map(board?.clocks.map((c) => [c.id, c]));
  function planTerms(e: StoryEvent) {
    const slots = ["story", "tracks", "lanes"].includes(layout) || f.timelineId ? [e] : schedules(e);
    return [
      ...(e.plotIds ?? []).flatMap((id) => plotNames.get(id) ?? []),
      ...slots.flatMap((s) => {
        const c = clocks.get(s.timelineId);
        return [
          c?.name ?? "",
          s.start,
          s.end,
          s.at ?? "",
          s.duration,
          dateLabel(s, c),
          c?.mode === "day" ? "第" + s.start + "天" : "",
        ];
      }),
    ];
  }
  const matches = events.filter(
    (e) =>
      (!f.timelineId || f.timelineId === e.timelineId) &&
      (!wanted.length || wanted.some((id) => e.plotIds?.includes(id))) &&
      participating(e) &&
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
          ...planTerms(e),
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
        (f.range === "minor"
          ? e.minor
          : f.range === "unplanned"
            ? layout === "library" && !f.timelineId
              ? hasWaiting(e)
              : unscheduled(e)
            : f.range === "noPlot"
              ? !e.plotIds?.length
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
