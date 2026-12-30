import { lineEvents, simultaneous, unscheduled, type Board, type StoryEvent } from "./timeline";
import type { ProjectDocument } from "./project-api";
import type { Stamp, Times } from "./storyTime";
export type Phase = "before" | "during" | "after";
export const phaseText = { before: "发生前", during: "进行中", after: "发生后" };
export const categories = { relation: "关系", attribute: "属性", knowledge: "知情" };
export type Change = {
  id: string;
  kind: keyof typeof categories;
  subject: string;
  target?: string;
  name?: string;
  value: string;
  reverse?: string;
  phase?: Phase;
  ended?: boolean;
  level?: number;
  note?: string;
  properties?: Record<string, string>;
  format?: "text" | "number" | "boolean" | "choice";
  options?: string[];
  previous?: string;
  secretId?: string;
  reveal?: boolean;
};
export type Secret = { id: string; title: string; content: string; settingIds: string[]; eventIds: string[] };
export type Kind = { name: string; reverse: string };
export type Layout = Record<string, { x: number; y: number }>;
export type GraphView = {
  event?: string;
  phase?: Phase;
  name: string;
  line: string;
  focus: string;
  filter: string;
  depth: number;
  positions: Layout;
  plot: string;
  kind: string;
  nodeType: string;
};
export type World = {
  initial: Change[];
  secrets: Secret[];
  types: Kind[];
  views: GraphView[];
  direct: boolean;
  pending: { id: string; items: Change[] }[];
};
export const emptyWorld: World = {
  initial: [],
  secrets: [],
  types: [],
  views: [],
  direct: false,
  pending: [],
};
export const kinds: Kind[] = [
  ["朋友", "朋友"],
  ["伙伴", "伙伴"],
  ["恋人", "恋人"],
  ["夫妻", "夫妻"],
  ["敌对", "敌对"],
  ["合作", "合作"],
  ["父亲", "子女"],
  ["母亲", "子女"],
  ["师父", "徒弟"],
  ["信任", ""],
  ["怀疑", ""],
  ["喜欢", ""],
  ["憎恨", ""],
  ["隶属于", "成员"],
  ["领导", "下属"],
  ["持有", "持有者"],
  ["保管", "保管人"],
  ["居住于", "居民"],
  ["驻扎于", "驻地部队"],
  ["位于", ""],
  ["控制", "受控于"],
].map(([name, reverse]) => ({ name, reverse }));
export type Moment = {
  timelineId: string;
  eventId?: string;
  phase?: Phase;
  value?: string;
  detail?: string;
  uncertain?: boolean;
};
export type RecordAt = { fact: Change; event?: StoryEvent; prior?: Change; warning?: string };
export const worldOf = (b: Board) => b.world ?? emptyWorld;
export const pendingChanges = (b: Board) => b.pending.filter((p) => p.event.changes?.length);
export const relationCount = (b?: Board | null) =>
  b ? worldOf(b).pending.length + pendingChanges(b).length : 0;
export function applies(f: Change, id: string) {
  return !id || f.subject === id || (f.kind === "relation" && f.target === id);
}
export function describe(f: Change, names: Map<string, string>, focus = "") {
  const other = names.get(f.target || "") || "已删除",
    subject = names.get(f.subject) || "已删除";
  if (f.kind === "attribute")
    return (focus === f.subject ? "" : subject + " · ") + f.name + "　" + (f.ended ? "已结束" : f.value);
  if (f.kind === "knowledge")
    return (focus === f.subject ? "" : subject + " · ") + (f.ended ? "不再知情" : f.value) + " · " + other;
  if (f.ended) {
    const previous = f.previous || f.value;
    return "结束关系 · " + subject + " → " + other + (previous ? "（" + previous + "）" : "");
  }
  const end = f.level != null ? " · " + f.level : "";
  if (f.target === focus) return (f.reverse ? f.reverse + " · " + subject : subject + " → " + f.value) + end;
  if (f.subject === focus) return f.value + " · " + other + end;
  return subject + " " + (f.reverse === f.value ? " — " : " → ") + f.value + " · " + other + end;
}
export function labels(b: Board, docs: ProjectDocument[]) {
  return new Map([...docs, ...worldOf(b).secrets].map((d) => [d.id, d.title]));
}
export function activeEvents(b: Board, line: string) {
  return lineEvents(b, line).filter((e) => e.progress !== "discarded");
}
export function sameFact(a?: Change, b?: Change) {
  return (
    a?.value === b?.value &&
    !!a?.ended === !!b?.ended &&
    a?.level === b?.level &&
    (a?.reverse || "") === (b?.reverse || "") &&
    (a?.secretId || "") === (b?.secretId || "") &&
    JSON.stringify(a?.properties ?? {}) === JSON.stringify(b?.properties ?? {})
  );
}
function before(e: StoryEvent, mode: string, p: Moment) {
  if (!p.value) return false;
  if (mode === "order") return e.rank != null && e.rank < Number(p.value);
  if (!e.start || !["date", "day"].includes(mode)) return false;
  const num = (v: string) => (mode === "day" ? Number(v) : Date.parse(v));
  const d = num(e.end || e.start) - num(p.value);
  return (
    d < 0 || (d === 0 && !e.end && !!e.at && !!p.detail && /^\d\d:\d\d$/.test(p.detail) && e.at < p.detail)
  );
}
type Snapshot = ReturnType<typeof projectState>;
type Checkpoint = Pick<Snapshot, "now" | "conflicts"> & {
  warnings: Set<string>;
};
type LineIndex = {
  history: RecordAt[];
  ends: Map<string, number[]>;
  checkpoints: Map<number, Checkpoint>;
};
// A projected route has its own immutable Board. A replacement from the server,
// even with identical event IDs, cannot see the previous route's checkpoints.
const projections = new WeakMap<Board, Map<string, LineIndex | null>>();
const stride = 256;
function indexLine(board: Board, line: string): LineIndex | null {
  const events = activeEvents(board, line);
  // Simultaneous groups can span nonadjacent rows. Keep the full group resolver
  // for them, as well as uncertain and multi-clock reads.
  if (events.length < 128 || events.some((e) => e.timeConflict || e.relations.some((r) => r.kind === "same")))
    return null;
  // The full resolver collapses duplicate history entries but still records
  // conflicts. Those cannot be reconstructed from a history prefix alone.
  for (const event of events) {
    if (!event.changes || event.changes.length < 2) continue;
    const keys = new Set(event.changes.map((f) => (f.phase || "after") + ":" + f.id));
    if (keys.size < event.changes.length) return null;
  }
  const scheduled = events.filter((e) => !unscheduled(e));
  const last = scheduled.at(-1);
  if (!last) return null;
  const { history } = projectState(board, [{ timelineId: line, eventId: last.id, phase: "after" }]);
  let cursor = worldOf(board).initial.length;
  const ends = new Map<string, number[]>();
  for (const e of scheduled) {
    const offsets = Object.keys(phaseText).map((phase) => {
      while (history[cursor]?.event?.id === e.id && (history[cursor].fact.phase || "after") === phase) cursor++;
      return cursor;
    });
    ends.set(e.id, offsets);
  }
  return cursor === history.length ? { history, ends, checkpoints: new Map() } : null;
}
export function snapshot(board: Board, points: Moment[]): Snapshot {
  const p = points[0];
  if (board.events.length < 128 || points.length !== 1 || !p.eventId || p.uncertain || board.orderWarning)
    return projectState(board, points);
  let lines = projections.get(board);
  if (!lines) {
    lines = new Map();
    projections.set(board, lines);
  }
  if (!lines.has(p.timelineId)) lines.set(p.timelineId, indexLine(board, p.timelineId));
  const index = lines.get(p.timelineId);
  const end = index?.ends.get(p.eventId)?.[Object.keys(phaseText).indexOf(p.phase || "during")];
  if (!index || end === undefined) return projectState(board, points);
  let start = 0;
  for (const pos of index.checkpoints.keys()) if (pos <= end && pos > start) start = pos;
  const prior = index.checkpoints.get(start);
  const now = new Map(prior?.now),
    conflicts = new Set(prior?.conflicts),
    warnings = new Set(prior?.warnings);
  for (let i = start; i < end; i++) {
    const r = index.history[i];
    if (r.warning && r.event) warnings.add(r.event.title + " · " + r.warning);
    if (r.warning === "同时变化冲突") conflicts.add(r.fact.id);
    now.set(r.fact.id, r);
    if ((i + 1) % stride === 0 && end - i <= stride) {
      if (index.checkpoints.size >= 8) index.checkpoints.delete(index.checkpoints.keys().next().value!);
      index.checkpoints.set(i + 1, {
        now: new Map(now),
        conflicts: new Set(conflicts),
        warnings: new Set(warnings),
      });
    }
  }
  for (const id of conflicts) now.delete(id);
  return {
    now,
    conflicts,
    issues: [...warnings],
    history: index.history.slice(0, end),
    rows: [...now.values()].filter((r) => !r.fact.ended),
  };
}

export function projectState(board: Board, points: Moment[]) {
  const initial = new Map<string, RecordAt>(),
    history: RecordAt[] = [],
    issues = new Set<string>(),
    conflicts = new Set<string>(),
    seen = new Set<string>();
  for (const f of worldOf(board).initial) {
    const r = { fact: f };
    initial.set(f.id, r);
    history.push(r);
  }
  const now = new Map(initial);
  const evidence = new Map<string, RecordAt | undefined>();
  for (const p of points) {
    const line = p.timelineId,
      mode = board.clocks.find((c) => c.id === line)?.mode || "",
      events = activeEvents(board, line);
    const groups = simultaneous(events);
    const ref = events.findIndex((e) => e.id === p.eventId);
    const group = groups.get(p.eventId || "");
    const invalid =
      !!p.uncertain ||
      !!board.orderWarning ||
      (!!p.eventId && (ref < 0 || events[ref]?.timeConflict || unscheduled(events[ref])));
    const state = new Map(initial),
      affected = new Set<string>();
    const batches = new Map<string, RecordAt[]>();
    events.forEach((e, i) => {
      if (!e.changes?.length || unscheduled(e)) return;
      const same = !!group && group === groups.get(e.id);
      for (const fact of e.changes) {
        affected.add(fact.id);
        if (invalid || e.timeConflict) {
          conflicts.add(fact.id);
          continue;
        }
        if (ref < 0 ? !before(e, mode, p) : !same && i > ref) continue;
        const stages = Object.keys(phaseText);
        if (same && stages.indexOf(fact.phase || "after") > stages.indexOf(p.phase || "during")) continue;
        const g = groups.get(e.id)?.[0] || e.id;
        if (!batches.has(g)) batches.set(g, []);
        batches.get(g)!.push({ fact, event: e });
      }
    });
    for (const rows of batches.values()) {
      for (const phase of Object.keys(phaseText)) {
        const batch = new Map<string, RecordAt>();
        for (const r of rows.filter((r) => (r.fact.phase || "after") === phase)) {
          const f = r.fact,
            id = f.id;
          const prior = state.get(id)?.fact;
          r.prior = prior?.ended ? undefined : prior;
          if (f.previous != null && f.previous !== (r.prior?.value || "")) r.warning = "原状态已改变";
          else if ((f.ended && !r.prior) || sameFact(f, r.prior)) r.warning = "重复变化";
          if (batch.has(id) && !sameFact(batch.get(id)!.fact, f)) {
            conflicts.add(id);
            r.warning = "同时变化冲突";
          }
          if (r.warning) issues.add(r.event!.title + " · " + r.warning);
          batch.set(id, r);
          const marker = JSON.stringify([id, r.event!.id, phase]);
          if (!seen.has(marker)) {
            history.push(r);
            seen.add(marker);
          }
        }
        for (const [id, r] of batch) state.set(id, r);
      }
    }
    for (const id of affected) {
      const r = state.get(id);
      if (evidence.has(id) && !sameFact(evidence.get(id)?.fact, r?.fact)) conflicts.add(id);
      evidence.set(id, r);
      if (r) now.set(id, r);
    }
  }
  for (const id of conflicts) now.delete(id);
  const rows = [...now.values()].filter((r) => !r.fact.ended);
  return { rows, history, conflicts, issues: [...issues], now };
}
export function timeMoments(times: Times): Moment[] {
  return [...times.values()].map(({ point }) => ({ ...point.stamp, uncertain: !!point.warning }));
}
export function cardState(b: Board, times: Times, id: string, docs: ProjectDocument[], state = snapshot(b, timeMoments(times))) {
  const names = labels(b, docs);
  const facts = state.rows.filter(
    (r) => applies(r.fact, id) && !r.fact.secretId && r.fact.kind !== "knowledge",
  );
  // Prioritize changes actually in force at the hovered point. An event
  // mentioned elsewhere in the chapter must not promote a future value.
  const current = new Set(
    timeMoments(times)
      .map((t) => t.eventId)
      .filter(Boolean),
  );
  const active = new Set(
    state.history
      .filter((r) => r.event && current.has(r.event.id))
      .flatMap((r) => r.event!.participantIds || []),
  );
  const rank = ({ fact, event }: RecordAt) => {
    if (event && current.has(event.id)) return fact.kind === "attribute" ? 4 : 3;
    if (fact.kind === "relation")
      return active.has(fact.subject === id ? fact.target! : fact.subject) ? 2 : 1;
    return 0;
  };
  facts.sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (a.fact.kind === "relation" && b.fact.kind === "relation"
        ? (b.fact.level ?? 0) - (a.fact.level ?? 0)
        : 0),
  );
  return {
    facts: facts.map((r) => describe(r.fact, names, id)),
    attributes: facts.filter((r) => r.fact.kind === "attribute").map((r) => r.fact.name),
    uncertain: state.history.some((r) => state.conflicts.has(r.fact.id) && applies(r.fact, id)),
  };
}
export type Request = {
  routeId?: string;
  line?: string;
  focus?: string;
  counterpart?: string;
  stamp?: Stamp;
  event?: string;
  edit?: boolean;
  initial?: boolean;
  tab?: "graph" | "list" | "history" | "secrets" | "pending";
  source?: { id: string; revision: string; excerpt: string };
};
