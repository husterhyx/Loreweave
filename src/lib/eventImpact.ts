import type { JSONContent } from "@tiptap/core";
import type { ProjectDocument } from "./project-api";
import { hasRouteStructure, type Rule } from "./branches";
import { phaseName, planTitle, readPlans } from "./flagPlans";
import { labels, describe, phaseText, worldOf, type Change } from "./relations";
import { manuscript, sceneTitle, starts, type Boundary } from "./scenes";
import { sourceBlock, sourceBreak, sourceValue } from "./sourceText";
import { bodyTime, eventTime, phases, storyTime, validValue, type Stamp } from "./storyTime";
import { conflictOn, dateLabel, detachesSame, lineEvents, links, projectTimes, roles, schedules, simultaneous, stages, unscheduled,
  type Anchor, type Board, type PreviewTimes, type Schedule, type StoryEvent } from "./timeline";

type Delta = { label: string; before: string; after: string; line?: string; allLines?: boolean };
const temporal = (e: StoryEvent) => e.relations.filter(r => ["same", "before", "after"].includes(r.kind));
const binding = (e: StoryEvent) => e.people.map((name, i) => [name.trim(), e.participantIds?.[i] || ""]);
const slotKey = (s?: Schedule) => s && JSON.stringify([s.start, s.at || "", s.end, s.duration,
  s.inheritedFrom || "", s.position || "", s.relativeTo || "", !!s.detachSame]);

function eventTitle(board: Board, id: string) {
  const event = board.events.find(e => e.id === id);
  if (!event) return "事件已移除 · " + id;
  const others = board.events.filter(e => e.id !== id && e.title === event.title);
  if (!others.length) return event.title;
  const when = (e: StoryEvent) => schedules(e).map(s => {
    const clock = board.clocks.find(c => c.id === s.timelineId);
    return (clock?.name ?? "时间线已移除") + " · " + dateLabel(s, clock);
  }).join("、") || "待安排";
  const date = when(event);
  return event.title + "（" + date + (others.some(e => when(e) === date) ? " · " + id : "") + "）";
}

// Compare the editable fields, excluding resolved sequence numbers and other display data.
export function eventDeltas(board: Board, docs: ProjectDocument[], saved: StoryEvent, draft: StoryEvent) {
  const changes: Delta[] = [];
  const title = (id: string) => eventTitle(board, id);
  const before = binding(saved), after = binding(draft);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    const titles = new Map(docs.map(d => [d.id, d.title]));
    const people = (list: string[][]) => list.map(([name, id]) => {
      if (!id) return name + "（文字）";
      const title = titles.get(id) ?? "设定已移除";
      const ambiguous = [...before, ...after].some(([, other]) => other && other !== id && titles.get(other) === title);
      return (name || "未填称谓") + "（关联「" + title + "」" + (ambiguous ? " · " + id : "") + "）";
    }).join("、") || "无";
    changes.push({ label: "参与者", before: people(before), after: people(after) });
  }
  const old = new Map(schedules(saved).map(s => [s.timelineId, s]));
  const next = new Map(schedules(draft).map(s => [s.timelineId, s]));
  for (const line of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(line), b = next.get(line);
    if (slotKey(a) === slotKey(b)) continue;
    const clock = board.clocks.find(c => c.id === line);
    function display(slot?: Schedule) {
      if (!slot) return "未关联";
      const p = slot.position;
      if (p === "waiting") return "待安排" + (slot.detachSame ? " · 解除所有时间线上的同时关系" : "");
      const move = p === "before" || p === "after"
        ? (slot.relativeTo ? "「" + title(slot.relativeTo) + "」" + (p === "before" ? "之前" : "之后") : "待选择参照事件")
        : p === "first" ? "移至开头" : p === "last" ? "移至末尾" : "";
      return [dateLabel(slot, clock), slot.duration && "持续 " + slot.duration, move,
        slot.inheritedFrom && "随「" + title(slot.inheritedFrom) + "」"].filter(Boolean).join(" · ");
    }
    changes.push({ label: clock?.name ?? "已移除的时间线", line, before: display(a), after: display(b) });
  }
  const order = (e: StoryEvent) => temporal(e).map(r => [r.kind, r.target]).sort();
  if (JSON.stringify(order(saved)) !== JSON.stringify(order(draft))) {
    const display = (e: StoryEvent) => temporal(e).map(r => links[r.kind] + "「" + title(r.target) + "」").join("、") || "无";
    changes.push({ label: "先后关系", allLines: true, before: display(saved), after: display(draft) });
  }
  if ((saved.progress === "discarded") !== (draft.progress === "discarded")) {
    changes.push({ label: "创作进度", allLines: true, before: stages[saved.progress], after: stages[draft.progress] });
  }
  return changes;
}

export const impactGroups = ["原文", "事件", "状态与信息", "剧情结构", "伏笔计划"] as const;
export type ImpactRow = {
  group: typeof impactGroups[number];
  title: string;
  reasons: string[];
  excerpts: string[];
  uncertain?: boolean;
};
type Sources = Map<string, { source: Anchor; reason: string }[]>;

// Joining, leaving or splitting a group can affect both past and new peers.
// Which of them actually inherit is determined by the projected slots.
function simultaneousPeers(board: Board, projected: Board, id: string, onLine: (line: string) => boolean) {
  const peers = new Map<string, Set<string>>();
  for (const { id: line } of board.clocks) {
    if (!onLine(line)) continue;
    const group = new Set<string>();
    for (const b of [board, projected]) {
      const events = lineEvents(b, line).filter(e => e.progress !== "discarded");
      for (const other of simultaneous(events).get(id) ?? []) group.add(other);
      for (const e of events) {
        const donor = schedules(e).find(s => s.timelineId === line)?.inheritedFrom;
        if (e.id === id && donor) group.add(donor);
        if (donor === id) group.add(e.id);
      }
    }
    group.delete(id);
    if (group.size) peers.set(line, group);
  }
  return peers;
}

// Standalone and older projections may only mark the owner of the edge.
// A peer's summary can also refer to a different constraint entirely.
function orderConflicts(board: Board, events: Map<string, StoryEvent>, id: string, onLine: (line: string) => boolean) {
  const lines = new Set<string>();
  const clocks = new Map(board.clocks.map(c => [c.id, c.mode]));
  for (const owner of board.events) {
    if (owner.progress === "discarded") continue;
    for (const { kind, target } of owner.relations) {
      if ((owner.id !== id && target !== id) || (kind !== "before" && kind !== "after")) continue;
      const other = events.get(target);
      if (!other || other.progress === "discarded") continue;
      const [earlier, later] = kind === "before" ? [owner, other] : [other, owner];
      for (const a of schedules(earlier)) {
        const line = a.timelineId, mode = clocks.get(line);
        if (!onLine(line) || (mode !== "day" && mode !== "date")) continue;
        const b = schedules(later).find(s => s.timelineId === line);
        if (!b || !validValue(mode, a.start) || !validValue(mode, b.start)) continue;
        const first = mode === "day" ? Number(a.start) : a.start;
        const second = mode === "day" ? Number(b.start) : b.start;
        // Same-day order is unconstrained until both hours are known.
        if (first > second || (first === second && a.at && b.at && a.at >= b.at)) lines.add(line);
      }
    }
  }
  return lines;
}

type ImpactQuery = {
  eventId: string;
  lines: string[];
  allAnchors: boolean;
  peers: Record<string, string[]>;
  recalls: string[];
};

// Mirror time::impact_index in the write transaction. Keep the order and
// scopes of time inputs, never prose offsets. A previously unmarked chapter
// can start supplying a clock or acquire a direct event anchor at any time.
export function impactIndex(docs: ProjectDocument[], query: ImpactQuery) {
  const recalls = new Set(query.recalls);
  const bodies = docs.filter(d => d.kind === "body");
  const links: string[] = [];
  let last = -1;
  bodies.forEach((doc, i) => { if (recalls.has(doc.id)) last = i; });
  const pages = bodies.flatMap((doc, i) => {
    const { mode, scope, marks, eventLinks } = bodyTime(doc);
    if (eventLinks.has(query.eventId)) links.push(doc.id);
    const inputs = marks.filter(({ stamp: s }) => {
      const affected = !query.lines.length || query.lines.includes(s.timelineId);
      if (i <= last && affected) return true;
      return !s.endOf && !!s.eventId && (s.eventId === query.eventId
        ? query.allAnchors || affected : query.peers[s.timelineId]?.includes(s.eventId));
    }).map(({ stamp, scope }) => [stamp, scope ?? null]);
    if (!inputs.length && !recalls.has(doc.id) && (i > last || mode === "continuous")) return [];
    return [[doc.id, mode, scope, inputs]];
  });
  const flags = docs.filter(d => d.kind === "flag" && readPlans(d.content).some(p => p.eventId === query.eventId))
    .map(d => d.id).sort();
  return { pages, flags, links: links.sort() };
}

function references(rule: Rule | null | undefined, eventId: string, facts: Set<string>): string[] {
  if (!rule) return [];
  if (rule.kind === "event" && rule.eventId === eventId) return ["引用本事件"];
  if (rule.kind === "fact" && rule.factId && facts.has(rule.factId)) return ["检查本事件涉及的状态"];
  return rule.items?.flatMap(child => references(child, eventId, facts)) ?? [];
}

export function eventImpact(board: Board, docs: ProjectDocument[], saved: StoryEvent, draft: StoryEvent,
  changes: Delta[], times?: PreviewTimes) {
  const rows = new Map<string, ImpactRow>();
  const version = new Map<string, string>();
  const sources: Sources = new Map();
  const people = new Set([...(saved.participantIds ?? []), ...(draft.participantIds ?? [])]);
  const { id } = saved;
  const names = labels(board, docs);
  const facts = new Set((saved.changes ?? []).map(f => f.id));
  const lines = new Set(changes.flatMap(c => c.line ? [c.line] : []));
  const detach = detachesSame(draft);
  const discarded = draft.progress === "discarded";
  const allLines = detach || changes.some(c => c.allLines);
  const participants = changes.some(c => !c.allLines && !c.line);
  const timing = allLines || !!lines.size;
  const onLine = (line: string) => allLines || lines.has(line);
  const projected = timing ? projectTimes(board, draft, times) : board;
  const resolved = new Map(projected.events.map(e => [e.id, e]));
  const current = resolved.get(id)!;
  const conflicts = timing && (!times || !current.timeConflictLines)
    ? orderConflicts(projected, resolved, id, onLine) : new Set<string>();
  const peers = simultaneousPeers(board, projected, id, onLine);
  const query: ImpactQuery = {
    eventId: id, lines: allLines ? [] : [...lines], allAnchors: participants,
    peers: Object.fromEntries([...peers].map(([line, group]) => [line, [...group]])), recalls: [],
  };
  const byId = new Map(board.events.map(e => [e.id, e]));
  const add = (key: string, group: ImpactRow["group"], title: string, reason: string, excerpt = "", uncertain = false) => {
    const row: ImpactRow = rows.get(key) ?? { group, title, reasons: [], excerpts: [] };
    if (!row.reasons.includes(reason)) row.reasons.push(reason);
    if (excerpt && !row.excerpts.includes(excerpt)) row.excerpts.push(excerpt);
    if (uncertain) row.uncertain = true;
    rows.set(key, row);
  };
  function collect(e: StoryEvent, why: string, recallsOnly = false) {
    for (const s of e.sources) {
      if (recallsOnly && s.role !== "recall") continue;
      const entries = sources.get(s.documentId) ?? [];
      entries.push({ source: s, reason: roles[s.role] + " · " + e.title + (why ? " · " + why : "") });
      sources.set(s.documentId, entries);
    }
  }
  const named = { ...saved, title: draft.title };
  collect(named, "");
  const related = new Map<string, Set<string>>();
  function relate(target: string, why: string) {
    if (target === id) return;
    const reasons = related.get(target) ?? new Set();
    reasons.add(why);
    related.set(target, reasons);
  }
  const state = (e: StoryEvent, fact: Change, reason: string) => {
    people.add(fact.subject);
    if (fact.kind === "relation" && fact.target) people.add(fact.target);
    const label = fact.ended && fact.kind === "knowledge"
      ? (names.get(fact.subject) ?? "人物已移除") + " · 记录结束 · " + (names.get(fact.target ?? "") ?? "信息已移除")
      : describe(fact, names);
    add(JSON.stringify(["change", e.id, fact.id, fact.phase, label]), "状态与信息", label,
      e.title + " · " + phaseText[fact.phase ?? "after"] + " · " + reason);
  };
  for (const f of saved.changes ?? []) state(named, f, "本事件的变化");
  const info = new Set((saved.changes ?? []).flatMap(f => f.kind === "knowledge" && f.target ? [f.target] : []));
  for (const secret of worldOf(board).secrets) {
    const direct = secret.eventIds.includes(id);
    if (!direct && !info.has(secret.id)) continue;
    add("secret:" + secret.id, "状态与信息", secret.title, direct ? "信息关联本事件" : "本事件改变了知情记录");
    if (direct) info.add(secret.id);
    if (timing) for (const target of secret.eventIds) {
      const e = byId.get(target);
      if (e && target !== id && e.progress !== "discarded") collect(e, "同一信息「" + secret.title + "」", true);
    }
  }
  if (saved.parentId) relate(saved.parentId, "本事件的父事件");
  for (const r of saved.relations) relate(r.target, "本事件的关系 · " + links[r.kind]);
  for (const r of temporal(draft)) relate(r.target, "草稿的关系 · " + links[r.kind]);
  for (const s of schedules(draft)) if (s.relativeTo) relate(s.relativeTo, "草稿的排序参照");
  for (const e of board.events) {
    if (e.id === id || e.progress === "discarded") continue;
    if (e.parentId === id) relate(e.id, "本事件的子事件");
    for (const r of e.relations) if (r.target === id) relate(e.id, "该事件的关系 · " + links[r.kind]);
    for (const reason of references(e.requirement, id, facts)) relate(e.id, "发生前要求 · " + reason);
    for (const f of e.changes ?? []) {
      if (f.kind === "knowledge" && f.target && info.has(f.target)) {
        state(e, f, "涉及同一信息");
        relate(e.id, "知情变化涉及「" + (names.get(f.target) ?? "已移除信息") + "」");
      } else if (timing && facts.has(f.id)) {
        state(e, f, "涉及同一状态");
        relate(e.id, "修改同一状态");
      }
    }
  }
  for (const [target, reasons] of related) {
    const e = byId.get(target);
    if (!e || e.progress === "discarded") continue;
    for (const reason of reasons) {
      add("event:" + target, "事件", eventTitle(board, target), reason);
      collect(e, reason);
    }
  }
  for (const n of board.branches?.nodes ?? []) {
    if (n.eventId === id) add("node:" + n.id, "剧情结构", n.title, "节点绑定本事件");
    for (const reason of references(n.condition, id, facts))
      add("node:" + n.id, "剧情结构", n.title, "节点条件 · " + reason);
  }
  for (const o of board.branches?.overrides ?? []) if (o.eventId === id && onLine(o.timelineId)) {
    const title = board.branches?.routes.find(r => r.id === o.routeId)?.name ?? "路线已移除";
    const clock = board.clocks.find(c => c.id === o.timelineId);
    add("override:" + o.routeId, "剧情结构", title, (clock?.name ?? "时间线") + " · 这条路线单独安排了事件时间");
  }

  const linked = new Set(saved.documentIds);
  const bodies = docs.filter(d => d.kind === "body");
  // Keep every marker, even one that has lost its time or been discarded.
  const chapters = timing && !hasRouteStructure(board.branches) &&
    [...sources.values()].some(list => list.some(e => e.source.role === "recall"))
      ? storyTime(bodies, projected) : undefined;
  const revisions = new Map(bodies.map(d => [d.id, d.revision]));
  const nextSlots = new Map(schedules(resolved.get(id)!).map(s => [s.timelineId, s]));
  // Show inherited dates gained or lost even when only the relation changed.
  // Preserve explicit movement instructions, which disappear after applying.
  const displayChanges = timing ? eventDeltas(board, docs, saved, {
    ...draft, schedules: schedules(draft).map(s => {
      const resolved = nextSlots.get(s.timelineId) ?? s;
      if (!s.position) return resolved;
      return { ...resolved, position: s.position, relativeTo: s.relativeTo, detachSame: s.detachSame };
    }),
  }) : changes;
  // Both the source and the quote must describe the same draft time.
  function draftTime(stamp: Stamp) {
    const { eventId, timelineId: line } = stamp;
    if (!eventId || stamp.endOf) return;
    const peer = peers.get(line)?.has(eventId);
    if (eventId !== id && !peer) return;
    if (!onLine(line) && !participants) return;
    const phase = stamp.phase ?? "during";
    const event = resolved.get(eventId);
    if (!event) return;
    const title = peer ? event.title : draft.title;
    const clock = board.clocks.find(c => c.id === line);
    const clockName = clock && board.clocks.length > 1 && (allLines || lines.size > 1) ? " · " + clock.name : "";
    const anchor = "时间锚点" + clockName + " · " + (peer ? title : phases[phase]);
    const slot = schedules(event).find(s => s.timelineId === line);
    const unavailable = (message: string) => ({
      anchor: anchor + " · " + message,
      telling: "讲述时点" + (peer ? "来自「" + title + "」" : "") + clockName + " · " + message, uncertain: true,
    });
    if (event.progress === "discarded") return unavailable("事件废弃后，原时间依据将失效");
    if (!slot) return unavailable("该时间线的安排已移除，原时间依据将不可用");
    if (conflictOn(event, line) || (eventId === id && conflicts.has(line)))
      return unavailable((peer ? "同时事件" : "事件") + "存在时间冲突，时间需核对");
    if (unscheduled(slot) || (!slot.start && (clock?.mode === "day" || clock?.mode === "date"))) {
      const old = schedules(byId.get(eventId)!).find(s => s.timelineId === line);
      if (old?.inheritedFrom) {
        const why = detach ? "解除同时关系后，" : discarded ? "同时事件废弃后，" : "";
        return unavailable(why + "原继承时间将不可用，时间需核对");
      }
      return unavailable("事件待安排，原时间依据将不可用");
    }
    if (!clock) return unavailable("原时间线不可用");
    const label = eventTime({ ...slot, title }, clock, phase) + (stamp.detail ? " · " + stamp.detail : "");
    const follows = slot.inheritedFrom === id;
    const source = slot.inheritedFrom && !follows ? " · 继承「" + eventTitle(projected, slot.inheritedFrom) + "」的时间" : "";
    const movement = peer ? " · 保留独立安排" : lines.has(line) ? " · 随本事件移动" : "";
    return {
      anchor: anchor + (follows ? " · 同时发生，继承本事件时间" : source || movement),
      telling: (follows ? "讲述时点通过同时事件跟随本事件" : peer ? "讲述时点来自关联事件" : "讲述时点跟随本事件")
        + clockName + " · " + label + source,
      uncertain: false,
    };
  }
  const scopeNote = discarded ? " · 事件废弃后，跟随关系将失效" : "跟随本事件";
  for (const doc of docs) {
    const entries = sources.get(doc.id) ?? [];
    sources.delete(doc.id);
    if (people.has(doc.id) && doc.revision) version.set(doc.id, doc.revision);
    if (doc.kind === "flag") {
      for (const plan of readPlans(doc.content)) {
        if (plan.eventId !== id) continue;
        if (doc.revision) version.set(doc.id, doc.revision);
        add(JSON.stringify(["plan", doc.id, plan.id]), "伏笔计划", doc.title + " · " + planTitle(plan),
          phaseName(plan) + "计划关联本事件");
      }
    }
    const documentHit = linked.has(doc.id);
    if (!entries.length && !documentHit) {
      if (doc.kind !== "body") continue;
      const { eventLinks, marks } = bodyTime(doc);
      if (!eventLinks.has(id) && !marks.some(({ stamp: s }) =>
        s.eventId === id || (s.eventId && peers.get(s.timelineId)?.has(s.eventId)))) continue;
    }
    const hit = (key: string, title: string, reason: string, excerpt = "", uncertain = false) => {
      if (doc.revision) version.set(doc.id, doc.revision);
      add(JSON.stringify(["doc", doc.id, key]), "原文", title, reason, excerpt, uncertain);
    };
    if (documentHit) hit("doc", doc.title, "事件关联整篇文档");
    const root = manuscript(doc.content ?? "");
    if (root.attrs?.storyScope?.kind === "event" && root.attrs.storyScope.id === id)
      hit("doc", doc.title, "整篇" + scopeNote, "", discarded);
    const blocks = root.content ?? [];
    const text = blocks.map(sourceBlock);
    const full = entries.length ? text.join("\n") : "";
    const ends: number[] = [];
    let length = 0;
    for (const line of text) {
      length += line.length;
      ends.push(length);
      length++;
    }
    const title = (i: number) => doc.title + " · 第 " + (i + 1) + " 段";
    const recalls = new Map<number, Map<string, { start: number; end: number }>>();
    for (const { source: s, reason } of entries) {
      if (!s.excerpt) {
        hit("doc", doc.title, reason + " · 整篇文档", "", s.state !== "current");
        continue;
      }
      const pos = full.indexOf(s.excerpt);
      if (s.state !== "current" || pos < 0 || pos !== full.lastIndexOf(s.excerpt)) {
        hit("unknown:" + s.excerpt, doc.title, reason + " · 摘录待重新定位", s.excerpt, true);
        continue;
      }
      const i = ends.findIndex(end => end > pos);
      const last = ends.findIndex(end => end >= pos + s.excerpt.length);
      hit(String(i), title(i), reason + (last > i ? " · 至第 " + (last + 1) + " 段" : ""), s.excerpt);
      if (timing && s.role === "recall") {
        const quotes = recalls.get(i) ?? new Map();
        quotes.set(s.excerpt, { start: pos, end: pos + s.excerpt.length });
        recalls.set(i, quotes);
      }
    }
    if (doc.kind !== "body") continue;
    const offsets = new Map<string, number>();
    let scoped = root.attrs?.storyScope?.kind === "pending" || root.attrs?.routeId === "?";
    for (const [i, block] of blocks.entries()) {
      const at = (reason: string, uncertain = false) => hit(String(i), title(i), reason, text[i], uncertain);
      let offset = i ? ends[i - 1] + 1 : 0;
      const boundary = block.attrs?.sceneBoundary as Boundary | undefined;
      if (starts(boundary)) {
        if (boundary.storyScope && !["common", "event"].includes(boundary.storyScope.kind)) scoped = true;
        if (boundary.storyScope?.kind === "event" && boundary.storyScope.id === id)
          at("场景「" + sceneTitle(boundary) + "」" + scopeNote, discarded);
        if (boundary.events?.includes(id)) at("场景「" + sceneTitle(boundary) + "」计划关联本事件");
      }
      function visit(n: JSONContent) {
        const stamp: Stamp | undefined = n.type === "timeAnchor" ? n.attrs?.stamp : undefined;
        if (stamp?.id) offsets.set(stamp.id, offset);
        const time = stamp && draftTime(stamp);
        if (time) at(time.anchor, time.uncertain);
        for (const item of [n, ...(n.marks ?? [])]) {
          const scope = item.attrs?.storyScope;
          if (scope?.kind === "event" && scope.id === id) at("段落或选区" + scopeNote, discarded);
          if ((scope && !["common", "event"].includes(scope.kind)) || item.attrs?.routeId) scoped = true;
        }
        if (recalls.size) offset += sourceValue(n.type ?? "", n.text, n.attrs?.title).length;
        n.content?.forEach((child, index) => {
          if (sourceBreak(index, child.type ?? "", false)) offset++;
          visit(child);
        });
      }
      visit(block);
    }
    const chapter = chapters?.get(doc.id);
    if (chapter && !scoped && recalls.size) query.recalls.push(doc.id);
    // Merge the display row, never the intervals on either side of a time switch.
    for (const [i, quotes] of recalls) for (const [excerpt, range] of quotes) {
      const prefix = quotes.size > 1 ? "「" + excerpt + "」 · " : "";
      const explain = (message: string, uncertain = false) => hit(String(i), title(i), prefix + message, "", uncertain);
      if (!chapter || scoped) {
        explain("请按实际路线核对讲述时间", true);
        continue;
      }
      let times = chapter.initial;
      let crossed = false;
      for (const [index, point] of chapter.points.entries()) {
        if (!onLine(point.stamp.timelineId)) continue;
        const pos = offsets.get(point.stamp.id);
        if (pos == null || (pos > range.start && pos < range.end)) { crossed = true; break; }
        if (pos > range.start) break;
        times = chapter.states[index];
      }
      if (crossed) {
        explain("回忆覆盖多个时点，请逐句核对", true);
        continue;
      }
      const points = [...times.values()].map(t => t.point).filter(p => onLine(p.stamp.timelineId));
      if (!points.length) explain("该时间线上没有明确的讲述时点", true);
      for (const p of points) {
        const rev = revisions.get(p.docId);
        if (rev) version.set(p.docId, rev);
        const origin = doc.id !== p.docId ? " · 承接《" + p.title + "》" : "";
        const time = draftTime(p.stamp);
        if (time?.uncertain) explain(time.telling + (origin && " · 原依据来自《" + p.title + "》"), true);
        else if (p.warning) explain(p.warning + origin, true);
        else explain((time?.telling ?? "另有时间依据 · " + p.label) + origin);
      }
    }
  }
  for (const [docId, entries] of sources)
    for (const entry of entries) add("missing:" + docId, "原文", "来源文档不可用", entry.reason, entry.source.excerpt, true);
  // The board can already contain conflicts before the first chapter exists.
  const timeConflict = timing && !discarded &&
    ((current.timeConflictLines?.some(onLine) ?? !!current.timeConflict) || conflicts.size > 0);
  return { rows: [...rows.values()], changes: displayChanges, timeConflict, expectedImpactDocuments: Object.fromEntries(version),
    expectedImpactIndex: { ...query, ...impactIndex(docs, query) } };
}
