import { timeKeyAt, useBodyRoutes } from "./RouteScope";
import { hasRouteStructure } from "../lib/branches";
import { selectedContent } from "../lib/routeCheck";
import { cardState } from "../lib/relations";
import { useState, useEffect, useRef, useMemo, useLayoutEffect, useCallback, useSyncExternalStore } from "react";
import { Clock3, Eye, EyeOff, Plus, ArrowUpRight, X } from "lucide-react";
import type { Editor } from "@tiptap/core";
import type { ProjectDocument } from "../lib/project-api";
import {
  blank,
  lineEvents,
  schedules,
  vacant,
  useSlots,
  dateLabel,
  eventInput,
  modes,
  timelineApi,
  type Board,
  type CollaborationSave,
  type Clock,
} from "../lib/timeline";
import {
  anchorMoment,
  bodyTime,
  continuity,
  phases,
  settingHistory,
  eventTime,
  validValue,
  storyTime,
  sharedChapter,
  timeProjectionKey,
  isSharedTimeKey,
  timeScopeKey,
  timeInputs,
  timesAt,
  timeIndex,
  type Stamp,
  type Point,
  type Chapter,
  type Times,
  type RouteStatus,
} from "../lib/storyTime";
import { canInsertTime, insertTime, endStamp, trackTimeIds } from "./TimeAnchor";
import SearchSelect from "./SearchSelect";
import "../styles/storyTime.css";

type Options = {
  scenes?: boolean;
  projectId?: string;
  activeId?: string | null;
  docs: ProjectDocument[];
  settings?: ProjectDocument[];
  openRelations?: (point: Point) => void;
  navigate: (id: string) => void;
  status: (s: string) => void;
  backup: () => void;
  prepare: () => Promise<void>;
};
type Draft = {
  point?: Point;
  doc: Editor["state"]["doc"];
  from: number;
  to: number;
  docId: string;
  end?: Point;
};
const setting = "loreweave.show-story-time";
export function useStoryTime({
  scenes,
  projectId,
  activeId,
  docs,
  settings,
  openRelations,
  navigate,
  status,
  backup,
  prepare,
}: Options) {
  const [data, setData] = useState<{ id: string; board: Board; preferences?: CollaborationSave }>();
  const board = data?.id === projectId ? data?.board : undefined;
  const [binding, bind] = useState<{ id: typeof activeId; editor: Editor }>();
  const attach = useCallback(
    (editor: Editor | null) => bind(editor ? { id: activeId, editor } : undefined),
    [activeId],
  );
  const editor = binding?.id === activeId ? binding?.editor : undefined;
  const [hidden, hide] = useState(false);
  const [show, setShow] = useState(() => localStorage.getItem(setting) !== "false");
  const [primary, pick] = useState("");
  const [draft, edit] = useState<Draft>();
  const [focus, jump] = useState<Point>();
  const seq = useRef(0);
  const [timelineStatus, setTimelineStatus] = useState<"loading" | "ready" | "failed">("loading");
  const currentProject = useRef(projectId);
  useLayoutEffect(() => {
    currentProject.current = projectId;
  }, [projectId]);
  const refresh = useCallback(() => {
    if (!projectId || currentProject.current !== projectId) return;
    const n = ++seq.current;
    setTimelineStatus("loading");
    timelineApi
      .load(projectId)
      .then((board) => {
        if (seq.current !== n) return;
        setTimelineStatus("ready");
        setData(current => {
          if (current?.id === projectId && current.board.revision === board.revision && current.board.storyRevision) {
            return { id: projectId, board: { ...board, storyRevision: current.board.storyRevision } };
          }
          return { id: projectId, board };
        });
      })
      .catch(() => {
        if (seq.current !== n) return;
        setTimelineStatus("failed");
        status("时间线暂时不可用，已保留正文时间标记");
      });
  }, [projectId, status]);
  function applyPreferences(preferences: CollaborationSave) {
    const { previousRevision, board: next } = preferences;
    if (!projectId || currentProject.current !== projectId) return;
    // A dialog can have a newer base than the editor after another client
    // changed the story. Only carry projections over a verified single write.
    if (board?.revision !== previousRevision) return refresh();
    ++seq.current;
    setTimelineStatus("ready");
    setData(current => {
      if (current?.id !== projectId || current.board.revision !== previousRevision) return current;
      return {
        id: projectId,
        board: { ...next, storyRevision: current.board.storyRevision ?? previousRevision },
        preferences,
      };
    });
  }
  useEffect(() => {
    setData(undefined);
    pick("");
    refresh();
    function changed(e: Event) {
      if ((e as CustomEvent).detail === projectId) refresh();
    }
    window.addEventListener("loreweave-timeline-changed", changed);
    return () => {
      ++seq.current;
      window.removeEventListener("loreweave-timeline-changed", changed);
    };
  }, [refresh]);
  const selectTime = useMemo(() => timeInputs<ProjectDocument>(), [projectId]);
  const timelineDocs = useMemo(() => selectTime(docs), [selectTime, docs]);
  const baseChapters = useMemo(() => storyTime(timelineDocs, board), [timelineDocs, board]);
  const { routes, loading, inspectRoute } = useBodyRoutes(projectId, board, timelineDocs, activeId);
  const active = docs.find((doc) => doc.id === activeId);
  // Read both values from the same editor snapshot, never the previous
  // document's last cursor while the new editor is being attached.
  const subscribe = useCallback((notify: () => void) => {
    if (!editor || editor.isDestroyed) return () => {};
    editor.on("transaction", notify);
    return () => { editor.off("transaction", notify); };
  }, [editor]);
  const scopeKey = useSyncExternalStore(subscribe, () => {
    if (editor && !editor.isDestroyed) return timeKeyAt(editor);
    return active ? timeScopeKey(bodyTime(active).scope) : "";
  });
  const routeKey = timeProjectionKey(scopeKey);
  const shared = isSharedTimeKey(routeKey);
  const routeId = shared ? "" : routeKey;
  const projected = routes.get(routeKey);
  const unresolved = !!board && !projected && (!!routeKey || !!board.branches?.nodes.length || !!board.branches?.overrides.length);
  const routeStatus: RouteStatus = !unresolved ? "ready" : loading(routeKey) ? "loading" : "unresolved";
  const chapters = useMemo(() => {
    if (projected) return projected.chapters;
    if (shared && activeId) {
      const base = baseChapters.get(activeId);
      if (base) return new Map(baseChapters).set(activeId, sharedChapter(base, []));
    }
    if (routeStatus === "ready" || !board) return baseChapters;
    return storyTime(timelineDocs, { ...board, projectedRoute: routeId }, routeStatus);
  }, [projected, routeStatus, routeId, timelineDocs, board, baseChapters, shared, activeId]);
  // The caret, scene bounds and hovered word can each be in a different
  // scope. Use the shared schedule for conditions, never guess a named route.
  const chapterForRoute = useMemo(() => {
    const doc = timelineDocs.find(d => d.id === activeId);
    const local = new Map<string, Chapter>();
    return (key: string) => {
      if (!doc) return undefined;
      const id = timeProjectionKey(key);
      const view = routes.get(id);
      const base = id === routeKey ? chapters : view?.chapters;
      if (!base && board && (id || board.branches?.nodes.length || board.branches?.overrides.length))
        return undefined;
      const chapter = (base ?? baseChapters).get(doc.id);
      if (!chapter || key === id || !hasRouteStructure(board?.branches)) return chapter;
      let result = local.get(key);
      if (!result) {
        result = storyTime([doc], view?.board ?? board, view ? "ready" : routeStatus,
          { key, initial: chapter.initial }).get(doc.id)!;
        local.set(key, result);
      }
      return result;
    };
  }, [activeId, timelineDocs, board, routes, chapters, baseChapters, routeKey, routeStatus]);
  const chapter = chapterForRoute(scopeKey);
  const used = useMemo(() => [...chapters.values()].some((c) => c.points.length), [chapters]);
  const impact = useRef(new Map<string, string>());
  useEffect(() => {
    if (!board) return;
    const next = new Map<string, string>();
    const changed: string[] = [];
    for (const [id, c] of baseChapters) {
      const key = JSON.stringify(
        [...c.initial].map(([line, v]) => [
          line,
          v.point.stamp.id,
          v.point.label,
          v.point.warning,
          v.previous?.label,
        ]),
      );
      next.set(id, key);
      if (impact.current.has(id) && impact.current.get(id) !== key) changed.push(id);
    }
    impact.current = next;
    if (changed.length)
      status(
        "时间继承已更新 · " +
          (docs.find((d) => d.id === changed[0])?.title ?? "正文") +
          (changed.length > 1 ? " 等 " + changed.length + " 篇" : ""),
      );
  }, [baseChapters, board]);
  useEffect(() => {
    edit(undefined);
  }, [activeId, projectId]);
  const position = useSyncExternalStore(subscribe, () => {
    if (!chapter || !editor || editor.isDestroyed) return chapter?.points.length ?? 0;
    const pos = selectedContent(editor.state.selection).from;
    // The start of a paragraph can sit immediately before its inline marker.
    const atMarker = editor.state.doc.nodeAt(pos)?.type.name === "timeAnchor";
    return timeIndex(chapter, atMarker ? pos + 1 : pos);
  });
  const current = chapter?.states[position - 1] ?? chapter?.initial ?? new Map<string, never>();
  const main = current.get(primary) ?? current.values().next().value;
  const color = (line: string) => board?.clocks.find((c) => c.id === line)?.color ?? "violet";
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !chapter) return;
    editor.view.dom.dataset.timeBody = "true";
    editor.view.dom.dataset.timeProject = projectId;
    trackTimeIds(
      editor.view.dom,
      () => new Set([...chapters.values()].flatMap((c) => c.points.map((p) => p.stamp.id))),
    );
    const paint = () => {
      for (const p of chapter.points) {
        if (p.pos >= editor.state.doc.content.size) continue;
        const node = editor.view.nodeDOM(p.pos) as HTMLElement | null;
        if (node?.dataset?.timeId !== p.stamp.id) continue;
        node.dataset.typeColor = color(p.stamp.timelineId);
        const text = (p.warning && p.warning !== p.label ? "待核对 · " : "") + p.name + " · " + p.label;
        if (node.textContent !== text) node.textContent = text;
        node.title = p.warning ?? "点击编辑时间节点";
      }
    };
    paint();
    editor.on("update", paint);
    return () => {
      editor.off("update", paint);
      if (!editor.isDestroyed) delete editor.view.dom.dataset.timeBody;
    };
  }, [editor, chapter, board]);
  function locate(p: Point) {
    hide(false);
    if (p.docId !== activeId) navigate(p.docId);
    jump(p);
  }
  useEffect(() => {
    if (!editor || editor.isDestroyed || !focus || activeId !== focus.docId || !chapter) return;
    const p = chapter.points.find((p) => p.stamp.id === focus.stamp.id);
    if (p) {
      editor.commands.setTextSelection(p.pos + 1);
      const el = editor.view.nodeDOM(p.pos) as HTMLElement | null;
      el?.scrollIntoView?.({ block: "center" });
      el?.animate?.([{ outline: "2px solid currentColor" }, { outline: "2px solid transparent" }], {
        duration: 1500,
      });
    }
    jump(undefined);
  }, [editor, focus, activeId, chapter]);
  function open(point?: Point, end?: Point) {
    if (!editor || !activeId || editor.isDestroyed) return;
    const { from, to } = editor.state.selection;
    if (!point && !canInsertTime(editor, from, end ? from : to)) {
      status("请将光标或选区端点放在正文段落内");
      return;
    }
    edit({
      point,
      end,
      docId: activeId,
      doc: editor.state.doc,
      from: point?.pos ?? from,
      to: point || end ? (point?.pos ?? from) : to,
    });
  }
  function openAnchor(id: string) {
    if (!editor || editor.isDestroyed || !activeId) return;
    // Locate the editable node in the actual document even if a route is
    // unresolved or a just-inserted marker hasn't reached the chapter cache.
    let point = chapter?.points.find((p) => p.stamp.id === id);
    if (!point || point.pos >= editor.state.doc.content.size || editor.state.doc.nodeAt(point.pos)?.attrs.stamp?.id !== id) {
      const live = { id: activeId, title: "", content: JSON.stringify(editor.getJSON()) };
      point = storyTime([live], projected?.board ?? board, routeStatus)
        .get(activeId)?.points.find((p) => p.stamp.id === id);
    }
    if (point) open(point);
  }
  const ready = () =>
    !!editor && !editor.isDestroyed && draft?.docId === activeId && editor.state.doc.eq(draft!.doc);
  function apply(stamps: Stamp[]) {
    if (!editor || !draft || !ready()) throw Error("正文已有变化，请关闭后重新定位");
    const { point, from, to } = draft;
    if (point) {
      const tr = editor.state.tr;
      if (stamps.length) tr.setNodeMarkup(from, undefined, { stamp: stamps[0] });
      else {
        const pair = point.closedBy;
        if (pair?.docId === activeId) tr.delete(pair!.pos, pair!.pos + 1);
        tr.delete(from, from + 1);
      }
      editor.view.dispatch(tr.scrollIntoView());
    } else if (!insertTime(editor, from, to, stamps)) throw Error("请在可输入文字的段落中插入时间节点");
    hide(false);
    edit(undefined);
  }
  async function create(clock: Clock, title: string, value: string) {
    if (!projectId || !board) throw Error("时间线不可用");
    await prepare();
    if (!ready()) throw Error("正文已变化，请重新选择");
    const event = {
      ...blank(clock.id),
      title,
      progress: "written" as const,
      ...(clock.mode === "order" ? useSlots([{ ...vacant(clock.id), position: "last" }]) : { start: value }),
    };
    const b = await timelineApi.save(projectId, board.revision, { type: "save", event: eventInput(event) });
    ++seq.current;
    setTimelineStatus("ready");
    setData({ id: projectId, board: b });
    backup();
    return b.events.find((e) => e.id === b.selected)!;
  }
  const hover = useMemo(() => {
    // Moving within one linked word should only reposition the card.
    let last: { times: Times; id: string; history: ReturnType<typeof settingHistory> } | undefined;
    return (pos: number, id: string) => {
      if (!board || !chapter || (!used && !board.world?.initial.length)) return undefined;
      const key = timeKeyAt(editor, pos);
      const routeKey = timeProjectionKey(key);
      const route = routes.get(routeKey);
      if (!route && (routeKey || board.branches?.nodes.length || board.branches?.overrides.length)) return undefined;
      const visible = route?.board ?? board;
      const times = timesAt(chapterForRoute(key), pos);
      if (last?.times === times && last.id === id) return last.history;

      // A shared scene can have a definite time even when its facts depend
      // on the route. Keep each clock's own label or warning from the anchor.
      const history = settingHistory(visible, times, id, primary);
      const needsRoute = (!routeKey || isSharedTimeKey(routeKey)) && visible.uncertainEvents?.length;
      if (!needsRoute && ![...times.values()].some(({ point }) => point.warning)) {
        history.state = cardState(visible, times, id, settings || []);
      }
      last = { times, id, history };
      return history;
    };
  }, [board, chapter, used, primary, settings, editor, routes, chapterForRoute]);
  // A confirmation may wait for another write. Guard the snapshot the author
  // actually saw even when a newer request has started but has yet to render.
  const displayedRequest = seq.current;
  return {
    attach,
    scenes,
    visibleBoard: projected?.board ?? board,
    routeStatus,
    shared,
    emptyTime: shared ? (loading(routeKey) ? "正在读取时间" : "时间待确定") : "未指定时间",
    routeId,
    chapters,
    chapter,
    chapterForRoute,
    routes,
    loading,
    inspectRoute,
    editor,
    hidden,
    hide,
    show,
    toggle: (v: boolean) => {
      setShow(v);
      localStorage.setItem(setting, String(v));
    },
    primary,
    pick,
    main,
    current,
    used,
    board,
    color,
    open,
    openAnchor,
    locate,
    hover,
    openRelations,
    timelineStatus,
    timelineCurrent: () => timelineStatus !== "loading" && displayedRequest === seq.current,
    refresh,
    applyPreferences,
    preferences: data?.id === projectId ? data?.preferences : undefined,
    dialog:
      draft && board && activeId === draft.docId ? (
        <TimeDialog
          board={board}
          visible={projected?.board ?? board}
          routeStatus={routeStatus}
          draft={draft}
          current={timesAt(chapter, draft.from)}
          points={chapter?.points ?? []}
          apply={apply}
          create={create}
          manage={openRelations}
          close={() => edit(undefined)}
        />
      ) : null,
  };
}
export type StoryModel = ReturnType<typeof useStoryTime>;
export function TimeChip({ model: m }: { model: StoryModel }) {
  const p = m.main?.point;
  if (!m.used || !m.show) return null;
  return (
    <button
      className="story-chip"
      data-type-color={m.color(p?.stamp.timelineId ?? "")}
      title={(p ? p.name + " · " + p.label : m.emptyTime) + " · 插入时间节点"}
      onClick={() => m.open()}
    >
      <Clock3 size={14} />
      {p && <em>{p.name} · </em>}
      <strong>{p ? (p.warning && p.warning !== p.label ? "待核对 · " : "") + p.label : m.emptyTime}</strong>
      {m.current.size > 1 && <b>+{m.current.size - 1}</b>}
    </button>
  );
}

export function TimePanel({ model: m }: { model: StoryModel }) {
  const ch = m.chapter;
  if (!ch) return null;
  const issues = ch.points.filter((p) => p.warning).length;
  const lines = [...m.current].sort(([, a], [, b]) => Number(b === m.main) - Number(a === m.main));
  return (
    <div className="story-panel">
      <div className="story-row">
        <b>本文时间</b>
        {m.used && (
          <button title={m.hidden ? "显示时间标记" : "隐藏时间标记"} onClick={() => m.hide(!m.hidden)}>
            {m.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}
        <button disabled={!m.board} className="story-add" onClick={() => m.open()}>
          <Plus size={14} />
          插入时间
        </button>
      </div>
      <label className="story-row">
        跨章继承
        <select
          aria-label="跨章继承"
          value={ch.mode}
          onChange={(e) => {
            const ed = m.editor;
            if (ed)
              ed.view.dispatch(
                ed.state.tr.setDocAttribute(
                  "timeMode",
                  e.target.value === "continuous" ? null : e.target.value,
                ),
              );
          }}
        >
          {Object.entries(continuity).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      {ch.mode === "continuous" && !!m.board?.branches?.routes.length && (
        <small>
          {m.shared ? "分别承接所选路线的时间，时间不一致时提示核对" : m.routeId && m.routeId !== "?"
            ? "沿当前路线承接时间，包含通用章节"
            : "未指定单条路线时，只承接通用章节的时间"}
        </small>
      )}
      {ch.mode !== "continuous" && (
        <small>{ch.mode === "reset" ? "从本篇重新计时，传给后文" : "只在本篇生效，后文承接前篇"}</small>
      )}
      {m.used && (
        <>
          <div className="story-now">当前故事时间</div>
          {!m.current.size && <small>{m.shared ? m.emptyTime : "未指定"}</small>}
          {lines.map(([id, { point: p, previous }]) => (
            <div
              className="story-line"
              data-primary={p === m.main?.point}
              data-type-color={m.color(id)}
              key={id}
            >
              <div className="story-row">
                <strong>{p.name}</strong>
                {lines.length > 1 &&
                  (p === m.main?.point ? (
                    <span className="story-primary">主显示</span>
                  ) : (
                    <button onClick={() => m.pick(id)}>设为主显示</button>
                  ))}
              </div>
              <b>
                {p.warning && p.warning !== p.label ? "待核对 · " : ""}
                {p.label}
              </b>
              {p.multipleSources ? (
                !p.warning && <small>各路线时间一致，来源不同</small>
              ) : <button className="story-source" onClick={() => m.locate(p)}>
                {ch.points.includes(p) ? "定位开始节点" : "继承自「" + p.title + "」"}{" "}
                <ArrowUpRight size={12} />
              </button>}
              {m.openRelations && !p.warning && !p.multipleSources && (
                <button className="story-source" onClick={() => m.openRelations?.(p)}>
                  {p.stamp.eventId ? "本事件的设定变化" : "在此时添加变化"} ↗
                </button>
              )}
              {p.multipleSources ? null : p.closedBy ? (
                <button onClick={() => m.locate(p.closedBy!)}>定位结束节点 ↗</button>
              ) : (
                <button className="story-end" onClick={() => m.open(undefined, p)}>
                  结束「{p.name}」 · {previous?.warning && previous.multipleSources ? "按各路线恢复" : previous ? "恢复" + previous.label : "回到未指定"}
                </button>
              )}
            </div>
          ))}
          {!!ch.points.length && (
            <details open={issues > 0 || undefined}>
              <summary>
                本文节点 · {ch.points.length}
                {issues > 0 && "　" + issues + " 处待核对"}
              </summary>
              {ch.points.map((p) => (
                <div className="story-row" key={p.pos} data-type-color={m.color(p.stamp.timelineId)}>
                  <button className="story-point" title={p.warning ?? "跳到正文"} onClick={() => m.locate(p)}>
                    {p.warning && "⚠ "}
                    {p.name} · {p.label}
                  </button>
                  <button onClick={() => m.open(p)}>编辑</button>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}

type Input = {
  line: string;
  source: "direct" | "event" | "new";
  value: string;
  eventId: string;
  phase: keyof typeof phases;
  detail: string;
  title: string;
};
const defaults = (line: string, s?: Stamp): Input => ({
  line,
  source: s?.eventId ? "event" : "direct",
  value: s?.eventId ? "" : (s?.value ?? ""),
  eventId: s?.eventId ?? "",
  phase: s?.phase ?? "during",
  detail: s?.detail ?? "",
  title: "",
});
function TimeDialog({
  board,
  visible,
  routeStatus,
  draft,
  current,
  points,
  apply,
  create,
  manage,
  close,
}: {
  board: Board;
  visible: Board;
  routeStatus: RouteStatus;
  draft: Draft;
  current: Times;
  points: Point[];
  apply: (s: Stamp[]) => void;
  manage?: (point: Point) => void;
  create: (clock: Clock, title: string, value: string) => Promise<Board["events"][number]>;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const displayed = useMemo(() => new Map(visible.events.map((e) => [e.id, e])), [visible]);
  function eventDate(id: string, clock: Clock) {
    if (routeStatus === "loading") return "";
    const moment = anchorMoment(visible, id, clock.id, displayed.get(id), routeStatus === "unresolved");
    return typeof moment === "string" ? moment : dateLabel(moment, clock);
  }
  const { point, end, from, to } = draft,
    old = point?.stamp;
  const ending = end || old?.endOf;
  const [inputs, set] = useState([
    defaults(old?.timelineId ?? end?.stamp.timelineId ?? board.clocks[0].id, old),
  ]);
  const [inline, display] = useState(!!(old ?? end?.stamp)?.inline);
  const dirty = useRef({inputs,inline}).current;
  const [endOf, setEndOf] = useState(old?.endOf);
  const match = old?.endOf && point?.warning ? current.get(old.timelineId) : undefined;
  const repair = match?.point.multipleSources ? undefined : match;
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [removing, remove] = useState(false);
  const next = board.clocks.find((c) => inputs.every((i) => i.line !== c.id));
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function save() {
    if (busy) return;
    fail("");
    wait(true);
    try {
      if (removing) return apply([]);
      if (ending) return apply([{ ...(end ? endStamp(end.stamp) : { ...old!, endOf }), inline }]);
      const stamps: Stamp[] = [];
      for (const i of inputs) {
        const c = board.clocks.find((t) => t.id === i.line);
        if (!c) throw Error("请重新选择时间线");
        if (!point && current.get(i.line)?.point.closedBy)
          throw Error("「" + c.name + "」已有时间范围，请先调整结束位置");
        if (from < to && points.some((p) => p.pos >= from && p.pos < to && p.stamp.timelineId === i.line))
          throw Error("选区内已有同线时间节点，请缩小选区");
        if (
          i.source !== "event" &&
          !(i.source === "new" && c.mode === "order") &&
          !validValue(c.mode, i.value.trim())
        )
          throw Error("请填写有效的" + modes[c.mode]);
        if (i.detail && !/^([01]\d|2[0-3]):[0-5]\d$/.test(i.detail) && !c.periods?.includes(i.detail))
          throw Error("请输入 24 小时时刻（如 08:30）或选择已定义的时段");
        if (i.source === "new" && !i.title.trim()) throw Error("请填写事件名称");
        let e =
          i.source === "event"
            ? lineEvents(board, c.id).find((e) => e.id === i.eventId && e.progress !== "discarded")
            : undefined;
        if (i.source === "event" && !e) throw Error("请选择有效的正式事件");
        if (i.source === "new") e = await create(c, i.title.trim(), i.value.trim());
        stamps.push({
          id: old?.id ?? crypto.randomUUID(),
          name: c.name,
          timelineId: c.id,
          mode: c.mode,
          inline,
          ...(old?.paired ? { paired: true } : {}),
          ...(i.detail ? { detail: i.detail } : {}),
          value: e ? eventTime(e, c, i.phase) : i.value.trim(),
          ...(e ? { eventId: e.id, phase: i.phase } : {}),
        });
      }
      apply(stamps);
    } catch (e) {
      fail(String(e).replace(/^Error: /, ""));
    } finally {
      wait(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="story-form"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <header>
          <Clock3 size={18} />
          <b>
            {point ? "编辑时间节点" : end ? "结束时间范围" : from === to ? "插入时间节点" : "为选区设置时间"}
          </b>
          <button type="button" disabled={busy} aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="story-fields">
          {point && !ending && !removing && manage && (
            <button
              type="button"
              className="rw-anchor"
              title="请先保存对时间节点的修改"
              disabled={busy||inputs!==dirty.inputs||inline!==dirty.inline||!!point.warning}
              onClick={() => {
                close();
                manage(point);
              }}
            >
              {old?.eventId
                ? "本事件的设定变化 · " +
                  (board.events.find((e) => e.id === old.eventId)?.changes?.length ?? 0)
                : "按原时间新建事件并添加变化"}{" "}
              ↗
            </button>
          )}
          {point?.warning && <p role="alert">{point.warning}</p>}
          {removing ? (
            <p>
              移除「{point?.name} · {point?.label}」
              {point?.closedBy
                ? point.closedBy.docId === point.docId
                  ? "及配对结束节点"
                  : "，其他章节的结束节点将提示核对"
                : ""}
              ？后文会重新计算时间。
            </p>
          ) : (
            <>
              {ending ? (
                <p>
                  {end
                    ? "在当前光标处结束「" +
                      end.name +
                      "」的 " +
                      end.label +
                      (current.get(end.stamp.timelineId)?.previous?.multipleSources
                        ? "，各路线恢复各自此前的时间"
                        : "，回到 " + (current.get(end.stamp.timelineId)?.previous?.label ?? "未指定")) +
                      "。其他时间线保持当前时间。"
                    : point?.name + " · " + point?.label}
                </p>
              ) : (
                inputs.map((i, index) => {
                  const c = board.clocks.find((t) => t.id === i.line);
                  function change(patch: Partial<Input>) {
                    set(inputs.map((x, k) => (index === k ? { ...x, ...patch } : x)));
                    fail("");
                  }
                  return (
                    <fieldset disabled={busy} key={index}>
                      <label>
                        时间线
                        <SearchSelect
                          label="时间线"
                          value={i.line}
                          disabled={!!point?.closedBy}
                          missing="原时间线不可用"
                          options={board.clocks
                            .filter((line) => !inputs.some((x, k) => k !== index && x.line === line.id))
                            .map((line) => ({ id: line.id, label: line.name, detail: modes[line.mode] }))}
                          change={(id) => change(defaults(id))}
                        />
                      </label>
                      {index > 0 && (
                        <button type="button" onClick={() => set(inputs.filter((x) => x !== i))}>
                          移除此线
                        </button>
                      )}
                      {c && (
                        <>
                          <div className="story-tabs">
                            {(["direct", "event", "new"] as const).map((source, k) => (
                              <button
                                key={source}
                                type="button"
                                disabled={source === "new" && inputs.length > 1}
                                aria-pressed={source === i.source}
                                onClick={() => change({ source })}
                              >
                                {["指定时间", "已有事件", "新建事件"][k]}
                              </button>
                            ))}
                          </div>
                          {i.source === "new" && (
                            <label>
                              事件名称
                              <input
                                maxLength={120}
                                value={i.title}
                                onChange={(e) => change({ title: e.target.value })}
                              />
                            </label>
                          )}
                          {i.source === "event" ? (
                            <label>
                              关联事件
                              <SearchSelect
                                label="关联事件"
                                value={i.eventId}
                                empty="选择正式事件"
                                change={(eventId) => change({ eventId })}
                                options={lineEvents(board, i.line)
                                  .filter((e) => e.progress !== "discarded")
                                  .map((e) => ({ id: e.id, label: e.title, detail: eventDate(e.id, c) }))}
                              />
                            </label>
                          ) : c.mode === "order" && i.source === "new" ? (
                            <small>新事件放在末尾，可在时间线中调整位置。</small>
                          ) : (
                            <label>
                              {modes[c.mode]}
                              <input
                                maxLength={120}
                                type={c.mode === "date" ? "date" : "text"}
                                placeholder={
                                  {
                                    day: "填写天数，如 60",
                                    order: "原有数字时间，建议直接选择事件",
                                    free: "如 第三声钟响",
                                    custom: "如 星历三年初夏",
                                    date: "",
                                  }[c.mode]
                                }
                                value={i.value}
                                onChange={(e) => change({ value: e.target.value })}
                              />
                            </label>
                          )}
                          {index === 0 &&
                            !point &&
                            i.source === "event" &&
                            i.eventId &&
                            (() => {
                              const event = board.events.find((e) => e.id === i.eventId);
                              if (!event) return null;
                              return schedules(event)
                                .filter((s) => s.timelineId !== i.line)
                                .map((s) => {
                                  const clock = board.clocks.find((c) => c.id === s.timelineId);
                                  const other = inputs.find((k) => k.line === s.timelineId);
                                  if (!clock || (other && other.eventId !== i.eventId)) return null;
                                  return (
                                    <label key={clock.id} className="story-check">
                                      <input
                                        type="checkbox"
                                        checked={!!other}
                                        onChange={(ev) =>
                                          set(
                                            ev.target.checked
                                              ? [
                                                  ...inputs,
                                                  {
                                                    ...defaults(clock.id),
                                                    source: "event",
                                                    eventId: i.eventId,
                                                    phase: i.phase,
                                                  },
                                                ]
                                              : inputs.filter((k) => k.line !== clock.id),
                                          )
                                        }
                                      />
                                      同时更新「{clock.name}」· {eventDate(i.eventId, clock)}
                                    </label>
                                  );
                                });
                            })()}
                          {i.source !== "direct" && (
                            <label>
                              与事件的关系
                              <select
                                value={i.phase}
                                onChange={(e) => change({ phase: e.target.value as Input["phase"] })}
                              >
                                {Object.entries(phases).map(([k, v]) => (
                                  <option key={k} value={k}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          <label>
                            时刻或时段（可选）
                            <input
                              list={"periods" + index}
                              maxLength={24}
                              placeholder="如 08:30，可在管理时间线中设置时段"
                              value={i.detail}
                              onChange={(e) => change({ detail: e.target.value })}
                            />
                            <datalist id={"periods" + index}>
                              {c.periods?.map((p) => <option key={p}>{p}</option>)}
                            </datalist>
                          </label>
                        </>
                      )}
                    </fieldset>
                  );
                })
              )}
              {!point && !ending && next && inputs[0].source !== "new" && (
                <button
                  className="story-add"
                  type="button"
                  onClick={() => set([...inputs, defaults(next.id)])}
                >
                  ＋ 同时指定另一条时间线
                </button>
              )}
              {repair && !repair.point.closedBy && (
                <label className="story-check">
                  <input
                    type="checkbox"
                    checked={endOf === repair.point.stamp.id}
                    onChange={(e) => setEndOf(e.target.checked ? repair.point.stamp.id : old?.endOf)}
                  />
                  改为结束「{repair.point.name} · {repair.point.label}」
                </label>
              )}
              <label className="story-check">
                <input type="checkbox" checked={inline} onChange={(e) => display(e.target.checked)} />
                行内显示标记
              </label>
              {!ending && !point && (
                <small>
                  {from === to
                    ? "从光标处持续生效，直到同线下一节点或手动结束范围。"
                    : "自动添加起止节点，选区结束后恢复之前的时间。"}
                </small>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer>
          {point && (
            <button type="button" disabled={busy} onClick={() => remove(!removing)}>
              {removing ? "返回编辑" : "移除节点"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="story-submit" disabled={busy}>
            {removing
              ? "确认移除"
              : point
                ? "保存修改"
                : end
                  ? "结束范围"
                  : inputs[0].source === "new"
                    ? "创建事件并插入"
                    : "插入时间"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
