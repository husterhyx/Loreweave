import {
  changeTiming,
  spansDays,
  lineEvents,
  onLine,
  simultaneous,
  dateLabel,
  type Board,
  type Clock,
  type StoryEvent,
  type Schedule,
} from "./timeline";
import type { JSONContent } from "@tiptap/core";
import { hasRouteStructure, scopeFromAttrs, type Scope } from "./branches";
import { singleRoute, starts } from "./scenes";

export const phases = { before: "发生前", during: "进行中", after: "发生后" };
export const continuity = { continuous: "连续", reset: "重新起始", independent: "独立" };
export type Mode = keyof typeof continuity;
export type Stamp = {
  id: string;
  timelineId: string;
  name: string;
  mode: Clock["mode"];
  value: string;
  detail?: string;
  eventId?: string;
  phase?: keyof typeof phases;
  endOf?: string;
  inline?: boolean;
  paired?: boolean;
};
export type Point = {
  stamp: Stamp;
  pos: number;
  docId: string;
  title: string;
  name: string;
  label: string;
  warning?: string;
  // A shared reading can agree on a time without a single editable source.
  multipleSources?: boolean;
  closedBy?: Point;
};
export type Current = { point: Point; previous?: Point };
export type Times = Map<string, Current>;
export type Chapter = { initial: Times; points: Point[]; states: Times[]; mode: Mode };
type Body = { id: string; title: string; content: string };

export function validValue(mode: Clock["mode"], value: string) {
  if (!value.trim() || [...value].length > 120) return false;
  if (mode === "date")
    return (
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      !value.startsWith("0000") &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value
    );
  if (mode === "day" || mode === "order")
    return (
      /^[+-]?\d+$/.test(value) &&
      Number.isSafeInteger(+value) &&
      (mode === "order" || (+value >= -2147483648 && +value <= 2147483647))
    );
  return true;
}
export function eventTime(e: Schedule & { title: string }, c: Clock, phase: keyof typeof phases) {
  const date = dateLabel(e, c);
  return (date === "待安排" || date === "已安排" ? "" : date + " · ") + e.title + " · " + phases[phase];
}
// The editor can always select from the full library. Only the current
// route (or the agreed time of a shared scene) supplies the displayed date.
export function anchorMoment(
  board: Board, eventId: string, line: string, original?: StoryEvent, unresolvedRoute = false,
) {
  const shared = board.anchorTimes?.[eventId]?.[line];
  if (unresolvedRoute) return "剧情路线待确定";
  if (shared?.varies) return "时间因路线而异";
  if (shared) return { ...shared.slot, title: shared.title, timeConflict: shared.conflict };
  if (board.uncertainEvents?.includes(eventId)) return "此事件的适用路线待确定";
  if (board.excludedEvents?.includes(eventId)) return "当前路线不经过此事件";
  if (!original || original.progress === "discarded") return "关联事件已失效";
  return onLine(original, line) ?? "事件在此时间线没有安排";
}
export function stampLabel(s: Stamp) {
  return s.endOf
    ? "结束范围"
    : s.eventId
      ? s.value
      : s.mode === "day"
        ? "第 " + s.value + " 天"
        : s.mode === "order"
          ? "顺序 " + s.value
          : s.value;
}
// These editor-only keys must never be sent as named route IDs.
const conditionalPrefix = "\0scope:";
const sharedPrefix = "\0routes:";
export function timeScopeKey(scope: Scope) {
  if (scope.kind === "event" || scope.kind === "node")
    return conditionalPrefix + JSON.stringify([scope.kind, scope.id, scope.kind === "node" ? scope.optionId : null]);
  if (scope.kind !== "routes" || scope.ids.length < 2) return singleRoute(scope);
  return sharedPrefix + JSON.stringify([...new Set(scope.ids)].sort());
}
export function timeProjectionKey(key: string) {
  return key.startsWith(conditionalPrefix) ? "" : key;
}
export function isSharedTimeKey(key: string) {
  return key.startsWith(sharedPrefix);
}
export function parseTime(content: string) {
  const marks: { stamp: Stamp; pos: number; scope?: Scope }[] = [];
  let mode: Mode = "continuous";
  let routeId = "";
  let scope: Scope = { kind: "common" };
  const localRoutes = new Set<string>();
  const groups = new Map<string, string[]>();
  // Keep explicit links separate from time anchors. Even a chapter with no
  // clock can start following an event or list it in a scene plan.
  const eventLinks = new Set<string>();
  function link(scope?: Scope) {
    if (scope?.kind === "event") eventLinks.add(scope.id);
  }
  function remember(scope: Scope) {
    localRoutes.add(singleRoute(scope));
    if (scope.kind === "routes" && scope.ids.length > 1) {
      groups.set(timeScopeKey(scope), scope.ids);
      for (const id of scope.ids) localRoutes.add(id);
    }
  }
  if (/"(timeAnchor|timeMode|routeId|storyScope|sceneBoundary)"/.test(content)) {
    try {
      const root = JSON.parse(content) as JSONContent;
      scope = scopeFromAttrs(root.attrs);
      link(scope);
      routeId = singleRoute(scope);
      if (scope.kind === "routes" && scope.ids.length > 1) remember(scope);
      if (root.attrs?.timeMode === "reset" || root.attrs?.timeMode === "independent")
        mode = root.attrs.timeMode;
      // ProseMirror positions use UTF-16 code units and two boundaries per container.
      function visit(n: JSONContent, pos: number, local?: Scope): number {
        if (n.type !== "doc" && n.attrs?.storyScope) {
          local = scopeFromAttrs(n.attrs);
          link(local);
          remember(local);
        }
        for (const mark of n.marks ?? []) {
          link(mark.attrs?.storyScope);
          // An empty ID explicitly selects the shared route inside a scoped chapter.
          if (mark.type === "storyRoute") {
            local = scopeFromAttrs(mark.attrs);
            remember(local);
          }
        }
        if (n.type === "text") return pos + (n.text?.length ?? 0);
        if (n.type === "timeAnchor" && typeof n.attrs?.stamp?.timelineId === "string" && n.attrs.stamp.id)
          marks.push({ pos, stamp: n.attrs.stamp, scope: local });
        if (["image", "timeAnchor", "storyCue", "flagToken", "hardBreak", "horizontalRule"].includes(n.type ?? ""))
          return pos + 1;
        return (n.content ?? []).reduce((p, c) => visit(c, p, local), pos + 1) + 1;
      }
      let scene: Scope | undefined;
      let pos = 0;
      for (const block of root.content ?? []) {
        const boundary = block.attrs?.sceneBoundary;
        if (boundary) {
          if (starts(boundary)) {
            link(boundary.storyScope);
            for (const id of boundary.events ?? []) eventLinks.add(id);
          }
          scene = boundary.storyScope;
          if (scene) remember(scene);
        }
        pos = visit(block, pos, scene);
      }
    } catch {
      /* Plain legacy text has no markers. */
    }
  }
  return { mode, marks, routeId, scope, localRoutes, groups, eventLinks };
}
const cache = new WeakMap<Body, ReturnType<typeof parseTime>>();
export function bodyTime(doc: Body) {
  const parsed = cache.get(doc) ?? parseTime(doc.content);
  cache.set(doc, parsed);
  return parsed;
}
export type RouteStatus = "ready" | "loading" | "unresolved";
// For time projection only. Ordinary text after the last anchor is irrelevant,
// but the position of each anchor, chapter order and local routes are not.
export function timeInputs<T extends Body>() {
  let previous: T[] = [], stable: T[] = [];
  const key = (doc: T) => {
    const { mode, routeId, scope, marks, localRoutes, groups } = bodyTime(doc);
    return JSON.stringify([mode, routeId, scope, marks, [...localRoutes], [...groups.keys()]]);
  };
  return (docs: T[]) => {
    if (docs.length !== previous.length || docs.some((d, i) => {
      const old = previous[i];
      return d !== old && (d.id !== old.id || d.title !== old.title || key(d) !== key(old));
    })) stable = docs;
    previous = docs;
    return stable;
  };
}

// A named view follows that route and shared chapters. The unprojected
// index keeps distinct clocks for named chapters, seeded by common time.
function timeRoutes(scope: Scope, events: ReadonlyMap<string, StoryEvent>, board?: Board): string[] | undefined {
  if (scope.kind === "common") return undefined;
  if (scope.kind === "routes") return scope.ids;
  const route = board?.projectedRoute;
  if (scope.kind === "event") {
    const followed = events.get(scope.id);
    if (!board || !followed || followed.progress === "discarded" ||
        board.uncertainEvents?.includes(scope.id) || board.excludedEvents?.includes(scope.id)) return [];
    // In a linear manuscript a confirmed event belongs to the sole clock
    // stream, including when the following chapter inherits its time.
    if (!route && !hasRouteStructure(board.branches)) return undefined;
    return route && route !== "?" ? [route] : [];
  }
  if (!route || route === "?") return [];
  if (scope.kind === "node" && board.projectedNodes?.status[scope.id] === "reached" &&
    (!scope.optionId || board.projectedNodes.choices[scope.id] === scope.optionId)) return [route];
  return [];
}

function advance(state: Times, point: Point) {
  const { timelineId: line, endOf } = point.stamp;
  const last = state.get(line);
  const next = new Map(state);
  if (!endOf) next.set(line, { point, previous: last?.point });
  else if (last?.point.stamp.id === endOf) {
    if (last.previous) next.set(line, { point: last.previous });
    else next.delete(line);
  }
  return next;
}

// A conditional view replays only the open chapter from its common starting
// time. Its anchors must not change the stream inherited by other chapters.
export function storyTime(
  docs: Body[], board?: Board, routeStatus: RouteStatus = "ready",
  passage?: { key: string; initial: Times },
) {
  const clocks = new Map(board?.clocks.map((c) => [c.id, c]));
  const events = new Map(board?.events.map((e) => [e.id, e]));
  const pathsFor = (scope: Scope) => {
    if (!passage) return timeRoutes(scope, events, board);
    return scope.kind === "common" || timeScopeKey(scope) === passage.key ? undefined : [];
  };
  const chapters = new Map<string, Chapter>();
  const paired: Point[] = [];
  const view = passage ? "" : board?.projectedRoute;
  const streams = new Map<string, Times>([[view ?? "", passage?.initial ?? new Map()]]);
  const inherited = (id: string) => streams.get(id) ?? streams.get("")!;
  const targets = (ids?: string[]) => !ids ? streams.keys() : view === undefined ? ids : ids.filter(id => id === view);
  for (const doc of docs) {
    const { mode, marks, scope, routeId } = bodyTime(doc);
    const routes = pathsFor(scope);
    const route = view ?? routeId;
    // A hidden chapter can contain a visible scene or inline exception. Its
    // first visible words continue the selected route, never the hidden one.
    const resetHere = mode === "reset" && (!routes || routes.includes(route));
    let state: Times = mode !== "independent" && !resetHere ? inherited(route) : new Map();
    if (mode === "reset") for (const id of targets(routes)) streams.set(id, new Map());
    const chapter: Chapter = { initial: state, points: [], states: [], mode };
    chapters.set(doc.id, chapter);
    for (const { pos, stamp: s, scope: local } of marks) {
      const paths = local ? pathsFor(local) : routes;
      const onRoute = !paths || paths.includes(route);
      const applies = onRoute || (!local && view === undefined);
      const line = s.timelineId, clock = clocks.get(line);
      const p: Point = {
        stamp: s,
        pos,
        docId: doc.id,
        title: doc.title,
        name: clock?.name ?? s.name,
        label: stampLabel(s),
      };
      const last = state.get(line);
      if (s.endOf) {
        if (applies && last?.point.stamp.id === s.endOf) {
          // A branch may end a common range without closing it on other paths.
          if ((onRoute && !passage) || last.point.docId === doc.id) last.point.closedBy = p;
          p.label = last.previous ? "结束范围 · 恢复" + last.previous.label : "结束范围 · 回到未指定";
        } else if (applies) p.warning = "未找到当前对应的开始节点，可能已切换时间或范围交叉";
      } else {
        // Keep every marker in the chapter, including ones whose event is
        // absent from the current projection. Each one replaces the old time.
        if (board && !clock) p.warning = "原时间线不可用";
        else if (board && s.eventId && routeStatus === "loading") {
          // Never present a stored date or a route error while a cold preview loads.
          const title = events.get(s.eventId)?.title;
          p.label = title ? title + " · " + phases[s.phase ?? "during"] : "正在读取时间";
        } else if (board && clock && s.eventId) {
          const moment = anchorMoment(board, s.eventId, clock.id, events.get(s.eventId), routeStatus === "unresolved");
          if (typeof moment === "string") p.warning = moment;
          else {
            p.label = eventTime(moment, clock, s.phase ?? "during");
            if (moment.timeConflict) p.warning = "关联事件存在时间冲突";
          }
        } else if (clock && (clock.mode !== s.mode || !validValue(s.mode, s.value)))
          p.warning = "时间表达已改变，请核对";
        if (p.warning && s.eventId) p.label = p.warning;
        else if (s.detail && (!s.eventId || routeStatus !== "loading")) p.label += " · " + s.detail;
        if (s.paired && applies) paired.push(p);
      }
      // Keep every marker editable, even when it doesn't advance this view.
      const before = state;
      if (applies) state = advance(before, p);
      if (mode !== "independent") {
        for (const id of targets(paths)) {
          const carry = inherited(id);
          streams.set(id, applies && carry === before ? state : advance(carry, p));
        }
      }
      chapter.points.push(p);
      chapter.states.push(state);
    }
  }
  for (const p of paired) if (!p.closedBy) p.warning = p.warning ?? "缺少配对结束节点，请检查范围";
  return chapters;
}

// Projected chapters keep every physical marker at the same index. Merge
// independently per timeline, including the clock at the start of the chapter.
export function sharedChapter(base: Chapter, paths: Chapter[]): Chapter {
  function merge(points: Point[]): Point {
    const first = points[0];
    const missing = points.length !== paths.length || points.some(p => p.warning);
    const varies = points.some(p =>
      p.stamp.eventId !== first.stamp.eventId ||
      (p.stamp.phase ?? "during") !== (first.stamp.phase ?? "during") ||
      (p.stamp.detail ?? "") !== (first.stamp.detail ?? "") ||
      (first.stamp.eventId ? p.label !== first.label : p.stamp.value !== first.stamp.value),
    );
    if (missing || varies) {
      const label = missing ? "时间待确定" : "时间因路线而异";
      return {
        stamp: { id: "", timelineId: first.stamp.timelineId, name: first.name, mode: first.stamp.mode, value: "" },
        pos: -1, docId: "", title: "", name: first.name, label, warning: label, multipleSources: true,
      };
    }
    if (points.every(p => p.docId === first.docId && p.stamp.id === first.stamp.id)) return first;
    return { ...first, multipleSources: true };
  }
  function at(states: Times[]): Times {
    const times: Times = new Map();
    const lines = new Set(states.flatMap(s => [...s.keys()]));
    for (const line of lines) {
      const active = states.flatMap(s => s.get(line) ?? []);
      const point = merge(active.map(s => s.point));
      // A shared anchor may end by returning to a different clock on each route.
      const before = active.flatMap(s => s.previous ?? []);
      times.set(line, { point, previous: before.length ? merge(before) : undefined });
    }
    return times;
  }
  const states = base.points.map((_, i) => at(paths.map((c) => c.states[i])));
  const points = base.points.map((p, i) => {
    const now = states[i].get(p.stamp.timelineId)?.point;
    if (!p.stamp.endOf && now && paths.every((c) => c.states[i].get(p.stamp.timelineId)?.point === c.points[i])) {
      return now.multipleSources ? { ...p, label: now.label, warning: now.warning } : now;
    }
    return p;
  });
  return { ...base, initial: at(paths.map((c) => c.initial)), points, states };
}
export function timeIndex(chapter: Chapter, pos: number) {
  let l = 0,
    r = chapter.points.length;
  while (l < r) {
    const m = (l + r) >> 1;
    if (chapter.points[m].pos < pos) l = m + 1;
    else r = m;
  }
  return l;
}
export function timesAt(chapter: Chapter | undefined, pos: number): Times {
  if (!chapter) return new Map();
  const l = timeIndex(chapter, pos);
  return l ? chapter.states[l - 1] : chapter.initial;
}
// A second clock can confirm or contradict a past experience. Never infer
// chronology from the visual order of two unplaced, simultaneous or tied items.
function evidence(board: Board, times: Times, settingId?: string, primary = "") {
  const past = new Map<string, StoryEvent>(),
    blocked = new Set<string>(),
    uncertain = new Set<string>();
  for (const [line, { point }] of [...times].sort(
    ([a], [b]) => Number(b === primary) - Number(a === primary),
  )) {
    const a = point.stamp,
      events = lineEvents(board, line).filter((e) => e.progress !== "discarded");
    const ref = a.eventId ? events.find((e) => e.id === a.eventId) : undefined;
    const mode = board.clocks.find((c) => c.id === line)?.mode;
    const groups = ref ? simultaneous(events) : undefined;
    const timing = ref && changeTiming(events, mode, a, groups);
    const crossesDay = ref && a.phase === "after" && spansDays(ref, mode);
    const value = ref ? ref.start : a.value;
    const when = a.detail || ref?.at;
    const refIndex = ref ? events.indexOf(ref) : -1;
    for (const [index, e] of events.entries()) {
      if (
        (settingId !== undefined && !(
          e.placeId === settingId ||
          e.participantIds?.includes(settingId) ||
          e.documentIds.includes(settingId)
        ))
      )
        continue;
      let prior: boolean | undefined;
      if (board.orderWarning || point.warning || (a.eventId && !ref) || ref?.timeConflict || e.timeConflict) {
        uncertain.add(e.id);
        continue;
      }
      if (timing && (e.end || crossesDay)) {
        prior = timing(index).included;
        if (prior == null) uncertain.add(e.id);
      } else if (ref && groups?.get(ref.id) === groups?.get(e.id)) prior = a.phase === "after";
      else if (
        ref?.relations.some((r) => r.target === e.id && r.kind === "after") ||
        e.relations.some((r) => r.target === ref?.id && r.kind === "before")
      )
        prior = true;
      else if (
        ref?.relations.some((r) => r.target === e.id && r.kind === "before") ||
        e.relations.some((r) => r.target === ref?.id && r.kind === "after")
      )
        prior = false;
      else if ((mode === "day" || mode === "date") && value && e.start) {
        const n = (s: string) => (mode === "day" ? Number(s) : Date.parse(s));
        if (n(e.end || e.start) < n(value)) prior = true;
        else if (n(e.start) > n(value) || (e.end && n(e.end) >= n(value))) prior = false;
        else if (e.at && when && /^\d\d:\d\d$/.test(when)) prior = e.at < when;
      } else if (mode === "order" && !ref && e.rank != null) prior = e.rank < Number(value);
      else if (mode === "order" && ref) {
        const order = e.sequence ?? e.rank,
          reference = ref.sequence ?? ref.rank;
        if (order != null && reference != null && order !== reference)
          prior = board.lineOrder?.[line] ? index < refIndex : order < reference;
      }
      if (prior === true && !past.has(e.id)) past.set(e.id, e);
      if (prior === false) blocked.add(e.id);
    }
  }
  let conflicts = 0;
  for (const id of past.keys())
    if (blocked.has(id) || uncertain.has(id)) {
      past.delete(id);
      conflicts++;
    }
  return { events: [...past.values()], conflicts };
}
export function pastEvents(board: Board, times: Times, settingId?: string) {
  return evidence(board, times, settingId).events;
}

export function settingHistory(board: Board, times: Times, settingId: string, primary: string) {
  // The board already respects explicit event ordering. Independent clocks have no shared dates.
  const groups = [...times]
    .sort(([a], [b]) => Number(b === primary) - Number(a === primary))
    .map(([id, { point }]) => ({
      id,
      clock: board.clocks.find((c) => c.id === id),
      when: point.name + " · " + (point.warning ?? point.label),
      events: [] as StoryEvent[],
    }));
  const byLine = new Map(groups.map((g) => [g.id, g]));
  const { events: past, conflicts } = evidence(board, times, settingId, primary);
  for (const event of past.reverse()) byLine.get(event.timelineId)?.events.push(event);
  const recent: { id: string; time: string; title: string }[] = [];
  for (const group of groups) {
    for (const event of group.events.slice(0, 3 - recent.length)) {
      const line = groups.length > 1 ? group.clock?.name + " · " : "";
      recent.push({ id: event.id, time: line + dateLabel(event, group.clock), title: event.title });
    }
    if (recent.length === 3) break;
  }
  return {
    groups,
    conflicts,
    state: undefined as ReturnType<typeof import("./relations").cardState> | undefined,
    when: groups.map((g) => g.when).join(" / ") || "时间未指定",
    total: past.length,
    recent,
  };
}
export type SettingHistory = ReturnType<typeof settingHistory>;
