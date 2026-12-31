import { RouteSelector, useRouteView } from "./RouteScope";
import { useState, useLayoutEffect, useRef, useMemo, useEffect } from "react";
import {
  Network,
  Plus,
  X,
  ChevronLeft,
  ChevronRight,
  History,
  Rows3,
  LockKeyhole,
  Inbox,
  SlidersHorizontal,
  ArrowRight,
  GitCompareArrows,
  RefreshCw,
} from "lucide-react";
import { type ProjectDocument } from "../lib/project-api";
import {
  type Board,
  type CollaborationSave,
  type TimelineRequest,
  type StoryEvent,
  blank,
  calendarDay,
  unscheduled,
  dateLabel,
  timelineApi,
  lineEvents,
  eventInput,
} from "../lib/timeline";
import {
  type Change,
  type Phase,
  type Request,
  type Secret,
  type GraphView,
  type Layout,
  type RecordAt,
  pendingChanges,
  relationCount,
  phaseText,
  labels,
  worldOf,
  describe,
  activeEvents,
  sameFact,
  snapshot,
  categories,
  kinds,
  applies,
} from "../lib/relations";
import { settingTypes } from "../lib/settings";
import { stampLabel, validValue } from "../lib/storyTime";
import SearchSelect, { documentChoice } from "./SearchSelect";
import {
  FactBadge,
  FactForm,
  ChangeList,
  ChangesEditor,
  changeError,
  newFact,
  nextFact,
  allFacts,
  bindFields,
} from "./FactEditor";
import RelationGraph, { type Edge } from "./RelationGraph";
import "../styles/relations.css";
type Props = {
  projectId: string;
  docs: ProjectDocument[];
  initial: Board;
  request: Request;
  close: () => void;
  saved: (update: CollaborationSave, preferencesOnly: boolean) => void;
  onEvent: (request: TimelineRequest) => void;
};
type Panel = "initial" | "event" | "secret" | "types" | "view";
const tabs = [
  ["graph", "关系图", Network],
  ["list", "列表", Rows3],
  ["history", "变化历史", History],
  ["secrets", "秘密与信息", LockKeyhole],
  ["pending", "待确认", Inbox],
] as const;
const eventsFor = (b: Board, line: string) => activeEvents(b, line).filter((e) => !unscheduled(e));
// The list is ordered by start. A change at the end of a long event may
// take effect after the last item in that list, including on a route override.
function pairHistoryMoment(events: StoryEvent[], mode: string, request: Request) {
  let latest: string | undefined, day: number | undefined;
  let pairEnd = false;
  for (const e of events) {
    if (!e.changes?.length) continue;
    const after = e.end ? e.changes.filter(f => !f.phase || f.phase === "after") : [];
    const effective = calendarDay(mode, after.length ? e.end : e.start);
    // Another event on the end date cannot prove the interval is over.
    // Prefer the pair's own end marker in that tie. Otherwise keep line order.
    const ownEnd = after.some(f => f.kind === "relation" &&
      applies(f, request.focus || "") && applies(f, request.counterpart || ""));
    if (day != null && effective != null && (day > effective || (day === effective && pairEnd && !ownEnd))) continue;
    latest = e.id;
    day = effective;
    pairEnd = ownEnd;
  }
  return latest ?? "";
}
const eventOptions = (b: Board, line: string, events: StoryEvent[]) =>
  events.map((e) => ({
    id: e.id,
    label: e.title,
    detail: dateLabel(
      e,
      b.clocks.find((c) => c.id === line),
    ),
  }));
const keyFor = (f: Change) => (f.kind === "attribute" ? f.name || "" : f.value);
const emptySecret = (): Secret => ({
  id: crypto.randomUUID(),
  title: "",
  content: "",
  settingIds: [],
  eventIds: [],
});
export function SettingRelations({
  board,
  docs,
  id,
  open,
}: {
  board: Board;
  docs: ProjectDocument[];
  id: string;
  open: (r: Request) => void;
}) {
  const [line, select] = useState(board.clocks[0].id),
    [event, go] = useState("");
  const timeline = board.clocks.some((c) => c.id === line) ? line : board.clocks[0].id;
  const events = eventsFor(board, timeline);
  const time = events.find((e) => e.id === event);
  const state = useMemo(
    () => snapshot(board, time ? [{ timelineId: timeline, eventId: time.id, phase: "after" }] : []),
    [board, timeline, time?.id],
  );
  const rows = state.rows.filter(
    (r) => applies(r.fact, id) && r.fact.kind !== "knowledge" && !r.fact.secretId,
  );
  const names = labels(board, docs);
  return (
    <details className="rw-profile profile-fields">
      <summary>关系与状态 · {rows.length}</summary>
      <div className="rw-line">
        <select
          aria-label="资料时间线"
          value={timeline}
          onChange={(e) => {
            select(e.target.value);
            go("");
          }}
        >
          {board.clocks.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <SearchSelect
          label="资料查看时间"
          value={time?.id || ""}
          options={eventOptions(board, timeline, events)}
          empty="初始状态"
          change={go}
        />
      </div>
      {rows.slice(0, 5).map(({ fact: f }) => (
        <div className="rw-line" key={f.id}>
          <span>{describe(f, names, id)}</span>
          <button onClick={() => open({ focus: id, tab: "history", event: time?.id, line: timeline })}>
            变化历史 ↗
          </button>
        </div>
      ))}
      {!rows.length && <small>暂未记录此时的公开关系与属性。</small>}
      <div className="rw-line">
        <button onClick={() => open({ focus: id, initial: true })}>＋ 初始资料</button>
        <button onClick={() => open({ focus: id, edit: true, event: time?.id, line: timeline })}>
          记录变化
        </button>
        <button onClick={() => open({ focus: id, tab: "graph", event: time?.id, line: timeline })}>
          查看关系图 ↗
        </button>
      </div>
    </details>
  );
}
export default function Relations({ initial, docs, request: r, projectId, close, saved, onEvent }: Props) {
  const [canonical,setBoard]=useState(initial);
  const route=useRouteView(projectId,canonical,r.routeId);
  const b=route.result?.board??canonical, w=worldOf(b);
  const stamp = r.stamp,
    origin = initial.events.find((e) => e.id === (stamp?.eventId || r.event));
  const initialLine = r.line || stamp?.timelineId || origin?.timelineId || b.clocks[0].id;
  const [requestedLine, setLine] = useState(initialLine),
    [requestedFocus, center] = useState<string | undefined>(r.focus);
  const selectedClock = b.clocks.find(c => c.id === requestedLine);
  const line = selectedClock?.id ?? "";
  const [onlyPair, setOnlyPair] = useState(!!r.counterpart);
  const [tab, setTab] = useState<Request["tab"]>(
    r.tab || (!initial.events.some((e) => e.changes) && !w.initial.length ? "list" : "graph"),
  );
  // Undefined defers the default until the requested route has been projected.
  // An explicit empty selection still means the author's initial state.
  const anchor = stamp && !stamp.eventId && !r.edit && !r.initial && stamp.timelineId === initialLine &&
    ["day", "date", "order"].includes(stamp.mode) && validValue(stamp.mode, stamp.value) ? stamp : undefined;
  const anchorChoice = anchor && {
    id: "@anchor:" + anchor.id, label: "正文 · " + [stampLabel(anchor), anchor.detail].filter(Boolean).join(" · "),
  };
  const [selectedMoment, go] = useState<string | undefined>(
    origin?.id ?? anchorChoice?.id ?? (stamp || r.initial || (r.line && !r.counterpart) ? "" : undefined),
  );
  const [phase, setPhase] = useState<Phase>(stamp?.phase ?? "after");
  const [compare, setCompare] = useState(false),
    [other, setOther] = useState(""),
    [onlyDiff, diffOnly] = useState(false);
  const [showAll, all] = useState(false),
    [onlyMinor, minor] = useState(false),
    [selected, pick] = useState("");
  const [filter, search] = useState(""),
    [depth, expand] = useState(1),
    [kind, chooseKind] = useState(""),
    [plot, choosePlot] = useState(""),
    [nodeType, chooseType] = useState("");
  const [layout, place] = useState<Layout>({}),
    [viewName, nameView] = useState("");
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [notice, inform] = useState(""),
    [stale, mark] = useState(false);
  const [discard, ask] = useState(false),
    [removing, remove] = useState(false);
  const readOnly = !!route.id || !selectedClock;
  const [panel, setPanel] = useState<Panel | undefined>(
    readOnly ? undefined : r.initial ? "initial" : r.edit ? "event" : undefined,
  );
  const editDisabled = readOnly || !!panel || busy;
  const [fact, editFact] = useState(() => newFact(r.focus));
  const [typeName, type] = useState(""),
    [reverse, reverseType] = useState(""),
    [direction, direct] = useState("one");
  const [secret, editSecret] = useState(emptySecret);
  const [knowers, setKnowers] = useState<string[]>([]);
  const [eventId, editEvent] = useState(origin?.id || "");
  const [items, update] = useState<Change[]>(origin?.changes || []);
  const [switchTo, requestSwitch] = useState<string>();
  // The shortcut from a selected record starts with a prefilled change.
  // Until edited, carry that selection to the event the author chooses.
  const seed = useRef<Change | undefined>(undefined);
  const eventDrafts = useRef(
    new Map<string, { items: Change[]; title: string; light: boolean; start: string; at: string }>(),
  );
  function switchEditor(id: string) {
    if (id === eventId) return;
    eventDrafts.current.set(eventId, { items, title, light, start, at });
    const next = eventDrafts.current.get(id);
    if (next) {
      editEvent(id);
      titleEvent(next.title);
      lightEvent(next.light);
      date(next.start);
      clockTime(next.at);
      update(next.items);
    } else changeEvent(id);
    requestSwitch(undefined);
  }
  const [title, titleEvent] = useState(""),
    [light, lightEvent] = useState(true),
    [start, date] = useState(!stamp?.eventId ? stamp?.value || "" : "");
  const [at, clockTime] = useState(stamp?.detail?.match(/^\d\d:\d\d$/)?.[0] || "");
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    const update = (e: Event) => {
      if ((e as CustomEvent).detail === projectId) mark(true);
    };
    window.addEventListener("loreweave-timeline-changed", update);
    return () => window.removeEventListener("loreweave-timeline-changed", update);
  }, [projectId]);
  const names = labels(b, docs),
    settings = docs.filter((d) => d.kind === "setting");
  const actors = settings.filter((d) => ["character", "group"].includes(d.setting?.base || ""));
  const clock = selectedClock ?? b.clocks[0];
  const local = selectedClock ? activeEvents(b, line) : [],
    scheduled = local.filter((e) => !unscheduled(e));
  const moment = selectedMoment ?? (r.counterpart
    ? pairHistoryMoment(scheduled, clock.mode, r)
    : (route.id ? scheduled : scheduled.filter(e => e.changes?.length)).at(-1)?.id ?? "");
  const atAnchor = anchorChoice && anchorChoice.id === moment && anchor?.timelineId === line ? anchor : undefined;
  const events = scheduled.filter((e) => showAll || !!e.changes?.length || [moment, other].includes(e.id));
  const current = scheduled.find((e) => e.id === moment);
  const event = b.events.find((e) => e.id === eventId);
  const index = events.findIndex((e) => e.id === moment);
  const state = useMemo(
    () => snapshot(b, atAnchor ? [atAnchor] : current ? [{ timelineId: line, eventId: current.id, phase }] : []),
    [b, atAnchor, line, current?.id, phase],
  );
  const comparison = useMemo(
    () => (compare ? snapshot(b, other ? [{ timelineId: line, eventId: other, phase: "after" }] : []) : null),
    [b, line, other, compare],
  );
  const left = new Map((comparison || state).rows.map((r) => [r.fact.id, r]));
  const right = new Map(state.rows.map((r) => [r.fact.id, r]));
  const conflicts = new Set([...state.conflicts, ...(comparison?.conflicts || [])]);
  const definitions = allFacts(b);
  const unresolved = new Map(
    definitions.filter((f) => conflicts.has(f.id)).map((fact) => [fact.id, { fact }]),
  );
  const records = [...new Set([...right.keys(), ...left.keys(), ...unresolved.keys()])].map((id) => {
    const prev = left.get(id),
      cur = right.get(id),
      row: RecordAt = (cur || prev || unresolved.get(id))!;
    return {
      ...row,
      delta: conflicts.has(id)
        ? "待核对"
        : !prev
          ? "新增"
          : !cur
            ? "结束"
            : !sameFact(cur.fact, prev.fact)
              ? "改变"
              : "",
      prev: prev?.fact,
    };
  });
  const matchingIds = nodeType ? new Set(docs.filter(d => d.setting?.base === nodeType).map(d => d.id)) : null;
  const matches = (row: RecordAt) => {
    const f = row.fact;
    return (
      (!filter ||
        [describe(f, names), f.reverse, f.note, row.event?.title, ...Object.values(f.properties || {})]
          .join(" ")
          .toLowerCase()
          .includes(filter.toLowerCase())) &&
      (!kind || kind === f.kind || kind === "=" + keyFor(f)) &&
      (!matchingIds || matchingIds.has(f.subject) || (f.kind === "relation" && matchingIds.has(f.target || ""))) &&
      (!plot || row.event?.plotIds?.includes(plot))
    );
  };
  const eligible = records.filter((row) => matches(row) && (!compare || !onlyDiff || row.delta));
  const graphFacts = tab === "graph" ? eligible.filter(row=>row.fact.kind==="relation") : [];
  const automatic = requestedFocus == null && graphFacts.length > 120;
  const focus = requestedFocus ?? (automatic ? graphFacts[0].fact.subject : "");
  const visible = new Set([focus]);
  for (let i = 0; focus && i < depth; i++) {
    const next = eligible.filter(
      ({ fact: f }) => f.kind === "relation" && (visible.has(f.subject) || visible.has(f.target!)),
    );
    for (const { fact: f } of next) {
      visible.add(f.subject);
      visible.add(f.target!);
    }
  }
  const shown = eligible.filter(
    ({ fact: f }) =>
      !focus ||
      applies(f, focus) ||
      (tab === "graph" && visible.has(f.subject) && (!f.target || visible.has(f.target))),
  );
  const details = shown.find((r) => r.fact.id === selected);
  function view(next: Request["tab"]) {
    if (next !== tab) pick("");
    setTab(next);
  }
  function toggleSelection(id: string) {
    pick((previous) => (previous === id ? "" : id));
  }
  const edges: Edge[] = shown
    .filter(({ fact: f }) => f.kind === "relation")
    .map(({ fact, delta }) => ({ f: fact, delta }));
  // A comparison can include events that have no counterpart in the initial state.
  const initialRelations = current ? [] : edges.filter(({ f }) => right.has(f.id));
  const showInitial = !current && !atAnchor && !details && tab !== "pending";
  const conflictTitle = (f: Change) => {
    const label = names.get(f.subject) || "已删除";
    return (
      label + (f.kind === "relation" ? " 与 " : " · ") + (f.name || names.get(f.target || "") || "已删除")
    );
  };
  const history = [...(comparison?.history || []), ...state.history];
  const simultaneousConflicts = new Set(
    history.filter((r) => r.warning === "同时变化冲突").map((r) => r.fact.id),
  );
  const problems = [
    ...new Set(
      history
        .filter((r) => r.warning && !conflicts.has(r.fact.id))
        .map((r) => r.event!.title + " · " + r.warning),
    ),
  ];
  for (const f of definitions) {
    if (!names.has(f.subject) || (f.target && !names.has(f.target)) || (f.secretId && !names.has(f.secretId)))
      problems.push("引用已失效 · " + describe(f, names));
    if (conflicts.has(f.id))
      problems.push(
        (simultaneousConflicts.has(f.id) ? "同时变化冲突" : "时间待核对") + " · " + conflictTitle(f),
      );
  }
  const projectEvents = useMemo(() => new Set(canonical.events.map(e => e.id)), [canonical.events]);
  const routeEvents = useMemo(() => new Map(b.events.map(e => [e.id, e])), [b.events]);
  for (const s of w.secrets)
    if (
      s.eventIds.some((id) => !projectEvents.has(id)) ||
      s.settingIds.some((id) => !names.has(id))
    )
      problems.push("秘密关联已失效 · " + s.title);
  const counterpart = focus && focus === r.focus ? r.counterpart : undefined;
  const inPair = (fact: Change) => !onlyPair || !counterpart ||
    (fact.kind === "relation" && applies(fact, focus) && applies(fact, counterpart));
  const waiting = b.events.filter(
    (e) =>
      e.changes?.some(inPair) &&
      e.progress !== "discarded" &&
      (!e.timelineId || local.some((x) => x.id === e.id && unscheduled(x))),
  );
  const pending = pendingChanges(b);
  function panelFor(k?: Panel) {
    if (k && readOnly) return;
    eventDrafts.current.clear();
    seed.current = undefined;
    requestSwitch(undefined);
    setPanel(k);
    ask(false);
    remove(false);
    fail("");
    inform("");
  }
  function cancel() {
    if (busy) return;
    if (discard) {
      ask(false);
      return;
    }
    if (panel && panel !== "types" && panel !== "view") {
      ask(true);
      return;
    }
    if (panel) panelFor();
    else close();
  }
  function openInitial(f?: Change) {
    editFact(f || newFact(focus));
    panelFor("initial");
  }
  function changeEvent(id: string, record?: Change) {
    const e = b.events.find((e) => e.id === id);
    const changes = e?.changes || [];
    const next = record ? nextFact(record) : undefined;
    editEvent(id);
    titleEvent("");
    date("");
    clockTime("");
    lightEvent(true);
    if (!next || changes.some((x) => x.id === next.id)) {
      seed.current = undefined;
      update(changes);
    } else {
      seed.current = record;
      update([next, ...changes]);
    }
  }
  function transition(id: string, f?: Change) {
    panelFor("event");
    changeEvent(id, f);
  }
  function secretForm(s: Secret) {
    editSecret(s);
    setKnowers(
      w.initial
        .filter((f) => f.kind === "knowledge" && f.target === s.id && f.value === "知情")
        .map((f) => f.subject),
    );
    panelFor("secret");
  }
  function viewEvent(eventId: string) {
    onEvent({
      eventId, routeId: route.id,
      timelineId: local.some(e => e.id === eventId) ? line : routeEvents.get(eventId)?.timelineId,
      returnToPair: !!r.counterpart,
    });
  }
  function goto(id: string | undefined, stage: Phase = "after") {
    go(id);
    setPhase(stage);
    pick("");
  }
  function switchClock(id: string) {
    setLine(id);
    // Pair history opens at the last change on each clock. Explicitly
    // choosing initial state (including from a prose anchor) still uses "".
    goto(r.counterpart ? undefined : "");
    setOther("");
    setCompare(false);
  }
  async function save(action: Record<string, unknown>, keep = false) {
    if (busy || readOnly) return;
    wait(true);
    fail("");
    try {
      const board = await timelineApi.save(projectId, b.revision, action);
      setBoard(board);
      mark(false);
      if (!keep) panelFor();
      if (action.type === "save") {
        const e = board.events.find((e) => e.id === board.selected);
        if (e) {
          const lineId = e.schedules?.some((s) => s.timelineId === line) ? line : e.timelineId;
          if (lineId) setLine(lineId);
          goto(board.selected);
          view("history");
        }
      }
      inform("已保存");
      const preferencesOnly = action.type === "world" && typeof action.direct === "boolean" && Object.keys(action).length === 2;
      saved({ previousRevision: b.revision, board }, preferencesOnly);
    } catch (e) {
      fail(String(e));
      if (String(e).includes("VERSION_CONFLICT")) mark(true);
    } finally {
      wait(false);
    }
  }
  const world = (patch: Record<string, unknown>, keep = false) => save({ type: "world", ...patch }, keep);
  const [viewId, setView] = useState("");
  function restore(v: GraphView) {
    switchClock(b.clocks.some((c) => c.id === v.line) ? v.line : b.clocks[0].id);
    goto(v.event || "", v.phase);
    center(v.focus);
    search(v.filter);
    chooseKind(v.kind);
    choosePlot(v.plot);
    chooseType(v.nodeType);
    expand(v.depth);
    place(v.positions);
    view("graph");
    setView(v.name);
  }
  async function reload() {
    try {
      const data = await timelineApi.load(projectId);
      setBoard(data);
      mark(false);
      fail("");
    } catch (e) {
      fail(String(e));
    }
  }
  function submit() {
    if (panel === "initial") {
      const next = w.initial.filter((v) => v.id !== fact.id);
      if (!removing) next.push({ ...fact, phase: undefined });
      void world({ initial: bindFields(b, next) });
    } else if (panel === "event") {
      const e = event
        ? { eventId: event.id, expectedRevision: event.revision, changes: bindFields(b, items) }
        : eventInput({
            ...blank(line),
            title,
            minor: light,
            changes: bindFields(b, items),
            ...(clock.mode === "order" ? { rank: start ? Number(start) : null } : { start, at }),
            sources: r.source
              ? [
                  {
                    documentId: r.source.id,
                    sourceRevision: r.source.revision,
                    role: "primary",
                    excerpt: r.source.excerpt,
                  },
                ]
              : [],
          });
      void save({ type: "save", event: e });
    } else if (panel === "secret") {
      const prior = w.initial.filter((f) => f.kind === "knowledge" && f.target === secret.id);
      const initial = w.initial.filter(
        (f) => !prior.includes(f) || (f.value === "线索" && !knowers.includes(f.subject)),
      );
      for (const id of knowers)
        initial.push({
          ...(prior.find((f) => f.subject === id) ?? newFact(id, "knowledge")),
          value: "知情",
          target: secret.id,
        });
      void world(
        removing
          ? {
              removeSecret: secret.id,
              initial: initial.filter((f) => f.kind !== "knowledge" || f.target !== secret.id),
            }
          : { secret, initial: bindFields(b, initial) },
      );
    } else if (panel === "view" && viewName.trim()) {
      const next: GraphView = {
        name: viewName.trim(),
        focus,
        line,
        filter,
        depth,
        event: current?.id,
        phase,
        positions: layout,
        kind,
        plot,
        nodeType,
      };
      void world({ views: [...w.views.filter((v) => v.name !== next.name), next] });
    }
  }
  const controls = panel && panel !== "types";
  const issue =
    switchTo !== undefined
      ? "请先确认是否切换事件"
      : panel === "event"
        ? changeError(bindFields(b, items)) ||
          (!event && (!title.trim() || !items.length) ? "请填写事件名称并添加变化" : "")
        : panel === "initial"
          ? changeError(bindFields(b, [fact]))
          : panel === "secret" && !removing && (!secret.content.trim() || !secret.title.trim())
            ? "请补全秘密标题和内容"
            : panel === "view" && !viewName.trim()
              ? "请输入视图名称"
              : "";
  const isInitial = w.initial.some((f) => f.id === fact.id);
  const isSecret = w.secrets.some((s) => s.id === secret.id);
  const selectionHeader = details && (
    <div className="rw-line">
      <div className="rw-meta">
        <FactBadge kind={details.fact.kind} />
        <small>{details.delta || "选中资料"}</small>
      </div>
      <button type="button" aria-label="取消选择" title="取消选择" onClick={() => pick("")}>
        <X size={15} />
      </button>
    </div>
  );
  const headings = {
    initial: isInitial ? "修改初始资料" : "添加初始资料",
    event: "记录设定变化",
    secret: isSecret ? "编辑秘密" : "新建秘密",
    types: "关系类型与权限",
    view: "保存关系图视图",
  };
  const hist = [...state.history]
    .reverse()
    .filter((r) => inPair(r.fact) && applies(r.fact, focus) && matches(r) && (!onlyMinor || r.event?.minor));
  return (
    <dialog
      className="memory-center rw"
      ref={ref}
      aria-label="关系中心"
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <header>
        <Network size={19} />
        <strong>关系中心</strong>
        <span>{notice}</span>
        <RouteSelector
          board={canonical}
          id={route.id}
          set={id => { route.set(id); setCompare(false); pick(""); inform(""); }}
          disabled={!!panel || busy}
        />
        <button title="刷新" disabled={busy || !!panel} onClick={reload}>
          <RefreshCw size={15} />
        </button>
        <button disabled={editDisabled} onClick={() => panelFor("types")}>
          <SlidersHorizontal size={14} />
          管理
        </button>
        <button disabled={editDisabled} className="rw-outline" onClick={() => openInitial()}>
          <Plus size={14} />
          初始资料
        </button>
        <button disabled={editDisabled} className="memory-primary" onClick={() => transition(current?.id || "")}>
          <Plus size={14} />
          记录变化
        </button>
        <button aria-label="关闭关系中心" onClick={cancel}>
          <X size={18} />
        </button>
      </header>
      {!!route.id && (
        <div className="br-info" role={route.missing ? "alert" : undefined}>
          {route.error || (!route.result ? "正在计算路线…" : (
            <>
              {moment && !current && !atAnchor ? "此路线未经过所选事件，当前显示初始资料。" : "正在查看路线状态 · "}
              修改资料请切回全部路线
            </>
          ))}
        </div>
      )}
      {!route.id&&canonical.branches?.nodes.some(n=>n.kind==="event")&&<div className="br-info">汇合后的状态可能因路线而异。选择路线可单独核对。</div>}
      {(error || stale) && (
        <div className="rw-alert" role="alert">
          {error || "资料已有更新，请刷新核对。"}
          {stale && panel && " 当前草稿已保留。请先备好修改，再取消并刷新。"}
        </div>
      )}
      {!route.waiting && !selectedClock && (
        <div className="rw-alert rw-line" role="alert">
          所选时间线已失效，请重新选择时间线。
          <select aria-label="关系时间线" value="" onChange={e => switchClock(e.target.value)}>
            <option value="" disabled>选择时间线</option>
            {b.clocks.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      )}
      {!route.waiting && selectedClock && <div className="rw-layout">
        <div className="rw-body">
          <div className="rw-tabs">
            {tabs.map(([id, n, Icon]) => (
              <button key={id} disabled={!!panel} aria-pressed={tab === id} onClick={() => view(id)}>
                <Icon size={15} />
                {n}
                {id === "pending" && " " + relationCount(b)}
              </button>
            ))}
          </div>
          {tab !== "pending" && (
            <>
              <fieldset disabled={!!panel} className="rw-time">
                <div className="rw-moment">
                  <select aria-label="关系时间线" value={line} onChange={(e) => switchClock(e.target.value)}>
                    {b.clocks.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <div className="rw-step" role="group" aria-label="切换时点">
                    <button
                      aria-label="上一个变化事件"
                      title={index === 0 ? "返回初始状态" : "上一个变化事件"}
                      disabled={index < 0}
                      onClick={() => goto(events[index - 1]?.id || "")}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      aria-label="下一个变化事件"
                      title="下一个变化事件"
                      disabled={!!atAnchor || index + 1 >= events.length}
                      onClick={() => goto(events[index + 1].id)}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                  <SearchSelect
                    label="查看时点"
                    empty="初始状态"
                    options={anchorChoice && anchor?.timelineId === line ?
                      [anchorChoice, ...eventOptions(b, line, events)] : eventOptions(b, line, events)}
                    value={atAnchor ? moment : current?.id || ""}
                    change={(id) => goto(id)}
                  />
                  <select
                    aria-label="查看阶段"
                    disabled={!current}
                    value={current ? phase : ""}
                    onChange={(e) => setPhase(e.target.value as Phase)}
                  >
                    {!current && <option value="">事件阶段</option>}
                    {Object.entries(phaseText).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <button
                    aria-pressed={compare}
                    onClick={() => {
                      setCompare(!compare);
                      setOther(events[index - 1]?.id || "");
                    }}
                  >
                    <GitCompareArrows size={15} />
                    对比
                  </button>
                </div>
                <div className="rw-line">
                  <small>初始</small>
                  <input disabled={!!atAnchor}
                    type="range"
                    aria-label="时间浏览"
                    value={index + 1}
                    min={0}
                    max={events.length}
                    onChange={(e) => goto(events[Number(e.target.value) - 1]?.id || "")}
                  />
                  <small>{events.length} 个事件</small>
                  <label className="rw-check">
                    <input type="checkbox" checked={showAll} onChange={(e) => all(e.target.checked)} />
                    显示全部事件
                  </label>
                </div>
                {compare && (
                  <div className="rw-line">
                    <span>从</span>
                    <SearchSelect
                      label="对比起点"
                      options={eventOptions(b, line, events)}
                      empty="初始状态"
                      value={other}
                      change={setOther}
                    />
                    <ArrowRight size={14} />
                    <span>当前时点</span>
                    <label className="rw-check">
                      <input
                        type="checkbox"
                        checked={onlyDiff}
                        onChange={(e) => diffOnly(e.target.checked)}
                      />
                      只看变化
                    </label>
                    <small>
                      {records.filter((v) => v.delta && v.delta !== "待核对").length} 项变化
                      {conflicts.size > 0 && " · " + conflicts.size + " 项冲突"}
                    </small>
                  </div>
                )}
              </fieldset>
              {!!problems.length && (
                <details className="rw-alert">
                  <summary>{problems.length} 项待核对</summary>
                  {problems.map((v, i) => (
                    <p key={i}>{v}</p>
                  ))}
                </details>
              )}
            </>
          )}
          {tab !== "pending" && tab !== "secrets" && (
            <div className="rw-line rw-filters">
              <SearchSelect
                label="聚焦设定"
                options={settings.map(documentChoice)}
                empty="全部设定"
                value={focus}
                change={center}
              />
              <input
                aria-label="搜索关系"
                placeholder="搜索名称、关系或说明"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <select aria-label="关系分类" value={kind} onChange={(e) => chooseKind(e.target.value)}>
                <option value="">全部类型</option>
                {Object.entries(categories).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
                {[...new Set(records.map(({ fact: f }) => keyFor(f)))].map((k) => (
                  <option key={k} value={"=" + k}>
                    {k}
                  </option>
                ))}
              </select>
              <select aria-label="设定类别" value={nodeType} onChange={(e) => chooseType(e.target.value)}>
                <option value="">全部设定类型</option>
                {Object.entries(settingTypes).map(([id, v]) => (
                  <option key={id} value={id}>
                    {v}
                  </option>
                ))}
              </select>
              {!!b.plots?.length && (
                <select aria-label="按剧情线" value={plot} onChange={(e) => choosePlot(e.target.value)}>
                  <option value="">全部剧情线</option>
                  {b.plots.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {tab === "graph" && focus && (
                <select aria-label="关系层数" value={depth} onChange={e=>expand(Number(e.target.value))}>
                  <option value="1">直接关系</option><option value="2">展开两层</option><option value="3">展开三层</option>
                </select>
              )}
              {tab === "graph" && (
                <button
                  disabled={editDisabled || !!atAnchor}
                  title={atAnchor ? "保存视图前请选择事件或初始状态" : undefined}
                  onClick={() => {
                    nameView("");
                    panelFor("view");
                  }}
                >
                  保存视图
                </button>
              )}
              {tab === "graph" && !!w.views.length && (
                <select
                  aria-label="已保存视图"
                  value={viewId}
                  disabled={!!panel}
                  onChange={(e) => {
                    const v = w.views.find((v) => v.name === e.target.value);
                    if (v) restore(v);
                  }}
                >
                  <option value="">已保存视图</option>
                  {w.views.map((v) => (
                    <option key={v.name}>{v.name}</option>
                  ))}
                </select>
              )}
            </div>
          )}

          {tab === "graph" ? (
            <>
              <RelationGraph
                edges={edges}
                docs={settings}
                focus={focus}
                selected={selected}
                choose={toggleSelection}
                center={(id) => {
                  center(id === focus ? "" : id);
                  pick("");
                  expand(1);
                }}
                positions={layout}
                place={place}
              />
              <div className="rw-foot">
                <span>{automatic && "自动聚焦 · "}{focus ? edges.length+" / "+graphFacts.length : edges.length} 条关系</span>
                {focus && <button onClick={()=>{center("");pick("");expand(1)}}>查看全部关系</button>}
                {!focus && graphFacts.length > 120 && <button onClick={()=>center(undefined)}>自动聚焦</button>}
                {compare && (
                  <>
                    <span data-delta="新增">新增</span>
                    <span data-delta="改变">改变</span>
                    <span data-delta="结束">结束</span>
                  </>
                )}
                {!!conflicts.size && <span data-delta="待核对">待核对</span>}
                <button disabled={!!panel} onClick={() => view("list")}>
                  查看关系与属性列表 ↗
                </button>
              </div>
            </>
          ) : (
            <div className="rw-scroll">
              {tab === "list" && (
                <>
                  {!shown.length && (
                    <div className="rw-empty">
                      <Network />
                      <h3>{records.length ? "没有匹配的资料" : "从初始资料开始"}</h3>
                      <p>先建立两个设定之间的关系，或为单个设定填写初始属性。</p>
                      <button className="memory-primary" disabled={editDisabled} onClick={() => openInitial()}>
                        ＋ 添加初始资料
                      </button>
                    </div>
                  )}
                  {shown.map(({ fact: f, event, delta, prev }) => (
                    <button
                      key={f.id}
                      data-delta={delta}
                      aria-pressed={selected === f.id}
                      className="rw-record"
                      onClick={() => toggleSelection(f.id)}
                    >
                      <span className="rw-record-kind">
                        <FactBadge kind={f.kind} />
                        {delta && <small>{delta}</small>}
                      </span>
                      <strong>
                        {delta === "待核对" ? conflictTitle(f) : describe(f, names)}
                        {delta === "改变" && <small>　原为 {prev?.value}</small>}
                      </strong>
                      <span>{delta === "待核对" ? "时间或变化冲突" : event?.title || "初始"}</span>
                    </button>
                  ))}
                </>
              )}
              {tab === "history" && (
                <>
                  <div className="rw-line">
                    <strong>截至当前时点 · {current?.timeConflict ? "时间待核对" : hist.length + " 条"}</strong>
                    {counterpart && (
                      <label className="rw-check">
                        <input type="checkbox" checked={onlyPair} onChange={e => setOnlyPair(e.target.checked)} />
                        只看与「{names.get(counterpart) || "已删除"}」的关系
                      </label>
                    )}
                    <label className="rw-check">
                      <input type="checkbox" checked={onlyMinor} onChange={(e) => minor(e.target.checked)} />
                      只看轻量事件
                    </label>
                  </div>
                  {current?.timeConflict && (
                    <div className="rw-alert" role="status">
                      当前查看时点存在时间冲突，部分历史记录暂时无法确定。可切换至较早时点查看。
                    </div>
                  )}
                  {hist.map(({ fact: f, event: e, prior, warning }, i) => (
                    <div className="rw-block" key={i}>
                      <div className="rw-line">
                        <div className="rw-meta">
                          <FactBadge kind={f.kind} />
                          <small>
                            {e ? dateLabel(e, clock) + " · " + phaseText[f.phase || "after"] : "初始状态"}
                          </small>
                        </div>
                        {e && (
                          <button disabled={!!panel} onClick={() => viewEvent(e.id)}>
                            {e.title} ↗
                          </button>
                        )}
                      </div>
                      <strong>{describe(f, names)}</strong>
                      {prior && <small>原为 {prior.value}</small>}
                      {f.note && <p>{f.note}</p>}
                      {warning && <em>{warning}</em>}
                      <button disabled={editDisabled} onClick={() => (e ? transition(e.id) : openInitial(f))}>
                        {e ? "修改本次变化" : "修改初始资料"}
                      </button>
                    </div>
                  ))}
                  {!!waiting.length && (
                    <details>
                      <summary>待安排 · {waiting.length} 个事件，暂不计入此时状态</summary>
                      {waiting.map((e) => (
                        <button key={e.id} disabled={!!panel} onClick={() => viewEvent(e.id)}>
                          {e.title} ↗
                        </button>
                      ))}
                    </details>
                  )}
                  {!hist.length && !current?.timeConflict && <div className="rw-empty">此时还没有符合条件的变化记录。</div>}
                </>
              )}
              {tab === "secrets" && (
                <>
                  <div className="rw-line">
                    <b>秘密与信息 · {w.secrets.length}</b>
                    <button
                      className="memory-primary"
                      disabled={editDisabled}
                      onClick={() => secretForm(emptySecret())}
                    >
                      ＋ 新建秘密
                    </button>
                  </div>
                  <p>作者视图可查看秘密原文。知情名单随所选时点变化，参与事件不会自动知情。</p>
                  {w.secrets.map((s) => (
                    <article className="rw-block" key={s.id}>
                      <div className="rw-line">
                        <strong>{s.title}</strong>
                        <button disabled={editDisabled} onClick={() => secretForm(s)}>
                          编辑秘密
                        </button>
                      </div>
                      <p>{s.content}</p>
                      {(["知情", "线索"] as const).map((v) => (
                        <div key={v} className="rw-line">
                          <small>{v === "知情" ? "此时知情" : "仅有线索"}</small>
                          <span>
                            {state.rows
                              .filter(
                                ({ fact: f }) => f.kind === "knowledge" && f.target === s.id && f.value === v,
                              )
                              .map(({ fact: f }) => names.get(f.subject))
                              .join("、") || "暂无"}
                          </span>
                        </div>
                      ))}
                      <small>{s.settingIds.map((id) => names.get(id)).join(" · ")}</small>
                      {s.eventIds.map((id) => {
                        const linked = routeEvents.get(id);
                        if (!linked) return projectEvents.has(id) ? null : <small key={id}>事件已删除</small>;
                        return (
                          <button disabled={!!panel} key={id} onClick={() => viewEvent(id)}>
                            {linked.title} ↗
                          </button>
                        );
                      })}
                      <button
                        disabled={editDisabled}
                        onClick={() => {
                          transition(current?.id || "");
                          update([
                            ...(current?.changes || []),
                            { ...newFact("", "knowledge"), target: s.id },
                          ]);
                        }}
                      >
                        ＋ 记录知情变化
                      </button>
                    </article>
                  ))}
                </>
              )}
              {tab === "pending" && (
                <>
                  {w.pending.map((s) => (
                    <div className="rw-block" key={s.id}>
                      <strong>初始资料建议</strong>
                      <ChangeList board={b} docs={docs} items={s.items} />
                      <div className="rw-line">
                        <button
                          disabled={editDisabled}
                          onClick={() => world({ proposalId: s.id, accept: false })}
                        >
                          拒绝
                        </button>
                        <button
                          disabled={editDisabled}
                          className="memory-primary"
                          onClick={() => world({ proposalId: s.id, accept: true })}
                        >
                          确认这组资料
                        </button>
                      </div>
                    </div>
                  ))}
                  {pending.map((p) => (
                    <div key={p.id} className="rw-block">
                      <strong>事件建议 · {p.event.title}</strong>
                      <ChangeList board={b} docs={docs} items={p.event.changes!} />
                      <button disabled={!!panel} onClick={() => onEvent({ proposalId: p.id })}>
                        在时间线核对事件和变化 ↗
                      </button>
                    </div>
                  ))}
                  {!pending.length && !w.pending.length && (
                    <div className="rw-empty">暂无待确认的设定变化。</div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <aside className="rw-side" hidden={!panel && tab === "pending"} data-editing={!!panel}>
          {panel ? (
            <>
              <div className="rw-line rw-heading">
                <strong>{headings[panel]}</strong>
                <button disabled={busy || discard} onClick={cancel}>
                  取消
                </button>
                {controls && (
                  <button className="memory-primary" disabled={busy || !!issue || discard} onClick={submit}>
                    {removing ? "确认移除" : "保存"}
                  </button>
                )}
              </div>
              {discard && (
                <div className="rw-discard" role="group" aria-label="放弃尚未保存的修改？">
                  <strong>放弃尚未保存的修改？</strong>
                  <div>
                    <button className="rw-discard-action" onClick={() => panelFor()}>
                      放弃修改
                    </button>
                    <button className="memory-primary" autoFocus onClick={() => ask(false)}>
                      继续编辑
                    </button>
                  </div>
                </div>
              )}
              {!discard && issue && <small className="rw-hint">{issue}</small>}
              <fieldset disabled={busy || discard} className="rw-scroll">
                {panel === "initial" && (
                  <>
                    <p>初始资料在故事开始前就已存在。记录后来的变化请使用「记录变化」。</p>
                    <FactForm f={fact} board={b} docs={docs} initial onChange={editFact} />
                    {isInitial && (
                      <label className="rw-check">
                        <input
                          type="checkbox"
                          checked={removing}
                          onChange={(e) => remove(e.target.checked)}
                        />
                        移除此条初始资料，保留后续变化
                      </label>
                    )}
                  </>
                )}
                {panel === "event" && (
                  <>
                    <span>变化依据</span>
                    <SearchSelect
                      label="变化依据"
                      value={eventId}
                      empty="＋ 新建事件"
                      options={b.events
                        .filter((e) => e.progress !== "discarded")
                        .map((e) => ({
                          id: e.id,
                          label: e.title,
                          detail: dateLabel(
                            e,
                            b.clocks.find((c) => c.id === e.timelineId),
                          ),
                        }))}
                      change={(id) => {
                        const expected = event?.changes || [];
                        const pristine =
                          seed.current &&
                          !title &&
                          !start &&
                          !at &&
                          JSON.stringify(items) === JSON.stringify([nextFact(seed.current), ...expected]);
                        if (pristine && !eventDrafts.current.has(id)) {
                          changeEvent(id, seed.current);
                          requestSwitch(undefined);
                        } else if (
                          title ||
                          (!event && (start || at)) ||
                          JSON.stringify(items) !== JSON.stringify(expected)
                        ) {
                          requestSwitch(id);
                        } else switchEditor(id);
                      }}
                    />
                    {!discard && switchTo !== undefined && (
                      <div className="rw-alert">
                        切换后可在本次编辑中切回草稿。保存时只提交当前事件。
                        <button onClick={() => requestSwitch(undefined)}>继续编辑</button>
                        <button onClick={() => switchEditor(switchTo)}>暂存并切换</button>
                      </div>
                    )}
                    {event ? (
                      <small>修改会同时更新关联此事件的全部时间线及正文。</small>
                    ) : (
                      <>
                        <input
                          aria-label="新事件名称"
                          placeholder="事件名称，如 海上背叛"
                          value={title}
                          maxLength={120}
                          onChange={(e) => titleEvent(e.target.value)}
                        />
                        <div className="rw-line">
                          <select
                            aria-label="新事件时间线"
                            value={line}
                            onChange={(e) => {
                              switchClock(e.target.value);
                              date("");
                              clockTime("");
                            }}
                          >
                            {b.clocks.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          <input
                            aria-label="发生时间"
                            placeholder={
                              clock.mode === "day" ? "第几天" : clock.mode === "order" ? "顺序" : "留空待安排"
                            }
                            type={
                              clock.mode === "date"
                                ? "date"
                                : ["order", "day"].includes(clock.mode)
                                  ? "number"
                                  : "text"
                            }
                            value={start}
                            onChange={(e) => {
                              date(e.target.value);
                              if (!e.target.value) clockTime("");
                            }}
                          />
                        </div>
                        {clock.mode !== "order" && !!start && (
                          <label>
                            时刻（可选）
                            <input
                              aria-label="发生时刻"
                              type="time"
                              value={at}
                              onChange={(e) => clockTime(e.target.value)}
                            />
                          </label>
                        )}
                        <label className="rw-check">
                          <input
                            type="checkbox"
                            checked={light}
                            onChange={(e) => lightEvent(e.target.checked)}
                          />
                          轻量事件
                        </label>
                        {r.source && (
                          <small>将关联当前正文{r.source.excerpt ? "选区" : ""}，原时间标记保持不变。</small>
                        )}
                      </>
                    )}
                    <ChangesEditor
                      key={eventId}
                      board={b}
                      docs={docs}
                      event={{ ...(event || blank(line)), changes: items }}
                      focus={focus}
                      expanded
                      showError={false}
                      onChange={update}
                    />
                  </>
                )}
                {panel === "secret" && (
                  <>
                    <label>
                      秘密名称
                      <input
                        maxLength={100}
                        value={secret.title}
                        onChange={(e) => editSecret({ ...secret, title: e.target.value })}
                      />
                    </label>
                    <label>
                      实际内容
                      <textarea
                        rows={5}
                        maxLength={4000}
                        value={secret.content}
                        onChange={(e) => editSecret({ ...secret, content: e.target.value })}
                      />
                    </label>
                    <Multi
                      title="初始知情者"
                      options={actors.map(documentChoice)}
                      ids={knowers}
                      set={setKnowers}
                    />
                    <Multi
                      title="关联设定"
                      options={settings.map(documentChoice)}
                      ids={secret.settingIds}
                      set={(settingIds) => editSecret({ ...secret, settingIds })}
                    />
                    <Multi
                      title="关联事件"
                      options={b.events.map((e) => ({ id: e.id, label: e.title }))}
                      ids={secret.eventIds}
                      set={(eventIds) => editSecret({ ...secret, eventIds })}
                    />
                    <small>知情范围只用于结构化查询，不会遮盖其他文档、简介和项目记忆中写出的内容。</small>
                    {isSecret && (
                      <label className="rw-check">
                        <input
                          type="checkbox"
                          checked={removing}
                          onChange={(e) => remove(e.target.checked)}
                        />
                        删除此秘密和初始知情名单
                      </label>
                    )}
                  </>
                )}
                {panel === "types" && (
                  <>
                    <b>AI 协作</b>
                    <label className="rw-check">
                      <input
                        type="checkbox"
                        checked={w.direct}
                        onChange={(e) => world({ direct: e.target.checked }, true)}
                      />
                      完整读写时允许直接写入设定变化
                    </label>
                    <small>随事件写入还需开启正式事件直接写入。读写建议始终进入待确认。</small>
                    <h3>自定义关系类型</h3>
                    {w.types.map((k, i) => (
                      <div key={k.name} className="rw-line">
                        <span>
                          {k.name} {k.reverse ? "↔ " + k.reverse : "→"}
                        </span>
                        <button onClick={() => world({ types: w.types.filter((_, j) => i !== j) }, true)}>
                          移除模板
                        </button>
                      </div>
                    ))}
                    <input
                      aria-label="关系类型名称"
                      placeholder="名称，如 契约"
                      maxLength={48}
                      value={typeName}
                      onChange={(e) => type(e.target.value)}
                    />
                    <select aria-label="类型方向" value={direction} onChange={(e) => direct(e.target.value)}>
                      <option value="one">单向</option>
                      <option value="both">双方相同</option>
                      <option value="pair">双向不同称谓</option>
                    </select>
                    {direction === "pair" && (
                      <input
                        aria-label="默认反向称谓"
                        value={reverse}
                        onChange={(e) => reverseType(e.target.value)}
                        placeholder="反向称谓"
                      />
                    )}
                    <button
                      className="memory-primary"
                      disabled={
                        !typeName.trim() ||
                        (direction === "pair" && !reverse.trim()) ||
                        [...kinds, ...w.types].some((t) => t.name === typeName.trim())
                      }
                      onClick={() =>
                        world(
                          {
                            types: [
                              ...w.types,
                              {
                                name: typeName.trim(),
                                reverse:
                                  direction === "one"
                                    ? ""
                                    : direction === "both"
                                      ? typeName.trim()
                                      : reverse.trim(),
                              },
                            ],
                          },
                          true,
                        )
                      }
                    >
                      添加类型
                    </button>
                    <p>移除模板不会改写已建立的关系。</p>
                    <h3>已保存的关系图</h3>
                    {w.views.map((v) => (
                      <div className="rw-line" key={v.name}>
                        <span>{v.name}</span>
                        <button
                          onClick={() => world({ views: w.views.filter((a) => a.name !== v.name) }, true)}
                        >
                          删除视图
                        </button>
                      </div>
                    ))}
                  </>
                )}
                {panel === "view" && (
                  <>
                    <label>
                      视图名称
                      <input value={viewName} maxLength={60} onChange={(e) => nameView(e.target.value)} />
                    </label>
                    <small>保存聚焦设定、筛选、时间线和手动固定的位置。同名视图将被更新。</small>
                  </>
                )}
              </fieldset>
            </>
          ) : (
            <>
              <div className="rw-heading">
                {showInitial ? (
                  <div className="rw-line">
                    <strong>初始关系 · {initialRelations.length}</strong>
                    <button disabled={editDisabled} onClick={() => openInitial()}>
                      <Plus size={14} />
                      添加关系
                    </button>
                  </div>
                ) : (
                  <strong>{atAnchor ? anchorChoice?.label : current?.title || "初始状态"}</strong>
                )}
                {current && (
                  <>
                    <small>
                      {dateLabel(current, clock)} · {phaseText[phase]}
                    </small>
                    <button onClick={() => viewEvent(current.id)}>查看事件 ↗</button>
                  </>
                )}
              </div>
              <div className="rw-scroll" key={details?.fact.id || current?.id}>
                {showInitial && (
                  <div className="rw-initial" aria-label="初始关系" role="group">
                    {initialRelations.map(({ f }) => (
                      <button className="rw-initial-row" key={f.id} onClick={() => pick(f.id)}>
                        <span>
                          <strong>
                            {names.get(f.subject) || "已删除"} {f.reverse ? "↔" : "→"}{" "}
                            {names.get(f.target || "") || "已删除"}
                          </strong>
                          <span className="rw-meta">
                            <span className="rw-badge" data-fact-kind="relation">
                              {f.value}
                              {f.reverse && f.reverse !== f.value ? " / " + f.reverse : ""}
                            </span>
                            {f.level != null && <small>数值 {f.level}</small>}
                            {f.secretId && <LockKeyhole size={13} aria-label="受保护" />}
                          </span>
                        </span>
                        <ChevronRight size={15} />
                      </button>
                    ))}
                    {!initialRelations.length && (
                      <p>
                        {w.initial.some((f) => f.kind === "relation")
                          ? "当前筛选下没有初始关系。"
                          : "还没有初始关系。可添加故事开始前就已存在的关系。"}
                      </p>
                    )}
                  </div>
                )}
                {details?.delta === "待核对" ? (
                  <div className="rw-block rw-conflict">
                    {selectionHeader}
                    <strong>{conflictTitle(details.fact)}</strong>
                    <small>时点存在冲突，无法确定此项的状态。请核对关联事件的时间和生效阶段。</small>
                    {[
                      ...new Map(
                        [...(comparison?.history || []), ...state.history]
                          .filter((r) => r.event && r.fact.id === details.fact.id)
                          .map((r) => [r.event!.id, r.event!]),
                      ).values(),
                    ].map((e) => (
                      <button key={e.id} disabled={editDisabled} onClick={() => transition(e.id)}>
                        核对 · {e.title} ↗
                      </button>
                    ))}
                  </div>
                ) : (
                  details && (
                    <div className="rw-block">
                      {selectionHeader}
                      <strong>{describe(details.fact, names)}</strong>
                      {details.fact.reverse && <small>反向 · {details.fact.reverse}</small>}
                      {details.delta === "改变" && <small>原为 {details.prev?.value}</small>}
                      {details.fact.note && <p>{details.fact.note}</p>}
                      {Object.entries(details.fact.properties || {}).map(([k, v]) => (
                        <span key={k}>
                          {k} · {v}
                        </span>
                      ))}
                      {details.event ? (
                        <button onClick={() => viewEvent(details.event!.id)}>
                          依据 · {details.event.title} ↗
                        </button>
                      ) : (
                        <button disabled={editDisabled} onClick={() => openInitial(details.fact)}>修改初始资料</button>
                      )}
                      <button className="memory-primary" disabled={editDisabled} onClick={() => transition("", details.fact)}>
                        记录一次变化
                      </button>
                    </div>
                  )
                )}
                {current && (
                  <>
                    <div className="rw-line">
                      <b>本次变化 · {current.changes?.length || 0}</b>
                      <button disabled={editDisabled} onClick={() => transition(current.id)}>编辑变化</button>
                    </div>
                    <ChangeList board={b} docs={docs} items={current.changes || []} />
                  </>
                )}
                {!showInitial && (
                  <small>同一事件的变化只记录一次，调整事件时间后随之移动。关系图使用已确认资料。</small>
                )}
              </div>
            </>
          )}
        </aside>
      </div>}
    </dialog>
  );
}

function Multi({
  title,
  options,
  ids,
  set,
}: {
  title: string;
  options: { id: string; label: string }[];
  ids: string[];
  set: (v: string[]) => void;
}) {
  return (
    <div>
      <b>{title}</b>
      <div className="rw-line">
        {ids.map((id) => (
          <button type="button" key={id} onClick={() => set(ids.filter((i) => i !== id))}>
            {options.find((o) => o.id === id)?.label || "已删除"} ×
          </button>
        ))}
      </div>
      <SearchSelect
        label={title}
        options={options.filter((o) => !ids.includes(o.id))}
        empty={"＋ 添加" + title}
        value=""
        change={(id) => {
          if (id) set([...ids, id]);
        }}
      />
    </div>
  );
}
