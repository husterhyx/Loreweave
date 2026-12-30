import { RouteSelector, useRouteView } from "./RouteScope";
import { ChangeList } from "./FactEditor";
import { PlotBar, PlotManager, EventLibrary, LibraryTabs, Positions } from "./PlotManager";
import { StoryBoard, Swimlanes } from "./StoryBoard";
import { PlotTags } from "./EventSchedules";
import { memo, useState, useRef, useMemo, useEffect, useLayoutEffect } from "react";
import {
  X,
  Plus,
  Check,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ListTree,
  ListOrdered,
  GitCommitVertical,
  Columns3,
  Library,
  Rows3,
  Settings2,
  Search,
  RefreshCw,
  SlidersHorizontal,
  Inbox,
  BookOpen,
  Clock3,
  ClockPlus,
  Pencil,
  MapPin,
  Users,
} from "lucide-react";
import {
  timelineApi,
  viewEvents,
  plotIds,
  schedules,
  useSlots,
  blank,
  cleanFilter,
  dateLabel,
  levels,
  links,
  modes,
  roles,
  stages,
  needsReview,
  timelineRows,
  trackGroups,
  type Board,
  type CollaborationSave,
  actors,
  selectedCharacter,
  type StoryEvent,
  type TimelineRequest,
  type Filters,
  type Clock,
  type Occurrence,
} from "../lib/timeline";
import { phases, type Point, type Chapter } from "../lib/storyTime";
import type { ProjectDocument } from "../lib/project-api";
import EventEditor, { choices } from "./EventEditor";
import SearchSelect, { documentChoice } from "./SearchSelect";
import TimelineEditor from "./TimelineEditor";
import "../styles/memory.css";
import "../styles/timeline.css";
import "../styles/planning.css";

type Props = {
  pairHistory?: (request: import("../lib/relations").Request) => void;
  audit?: import("../lib/audit").AuditLink;
  projectId: string;
  projectName: string;
  docs: ProjectDocument[];
  activeId: string | null;
  timeChapters?: ReadonlyMap<string, Chapter>;
  locateTime?: (point: Point) => void;
  request: TimelineRequest;
  paused?: boolean;
  preferences?: CollaborationSave;
  relationBoard?: Board;
  close: () => void;
  ready: () => boolean;
  refreshDocuments?: () => Promise<void>;
  onSaved: (documentChanged?: boolean, preferences?: CollaborationSave) => void;
  locate: (id: string, q?: string) => void;
  inspectRecall?: (documentId: string, eventId: string, excerpt: string, revision: string) => void;
};
const layouts = [
  ["story", "故事顺序", GitCommitVertical],
  ["lanes", "剧情线泳道", Rows3],
  ["library", "事件库", Library],
  ["narrative", "叙述顺序", ListOrdered],
  ["tree", "事件层级", ListTree],
  ["tracks", "参与者对照", Columns3],
] as const;
const unique = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, "zh-CN"));
function Tracks({
  docs,
  rows,
  clocks,
  select,
  selected,
  selectedLine,
}: {
  docs: ProjectDocument[];
  rows: Occurrence[];
  clocks: Clock[];
  select: (id: string, line: string) => void;
  selected: string;
  selectedLine?: string;
}) {
  const [scope, setScope] = useState("all");
  const byId = new Map(docs.map((d) => [d.id, d]));
  return (
    <div className="tl-tracks">
      <label className="lw-participant-filter">
        显示范围
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">全部参与者</option>
          <option value="character">仅人物</option>
          <option value="group">仅组织与群体</option>
        </select>
      </label>
      {clocks.map((clock) => {
        const events = rows.filter((r) => r.event.timelineId === clock.id).map((r) => r.event);
        if (!events.length) return null;
        const active = selectedLine === clock.id ? selected : "";
        const cols = trackGroups(events, clock);
        const roster = events.map((e) => actors(e, byId));
        const rowsByKey = new Map(roster.flat().map((a) => [a.key, a]));
        const people = [...rowsByKey.values()]
          .filter((a) => scope === "all" || (!a.invalid && (a.group ? "group" : "character") === scope))
          .sort((a, b) => a.label.localeCompare(b.label, "zh"))
          .map((a) => a.key);
        const participants = roster.map((list) => new Set(list.map((a) => a.key)));
        const unassigned = scope === "all" && participants.some((set) => !set.size);
        if (!people.length && !unassigned)
          return <section key={clock.id}>{clock.name} · 当前范围内没有参与者</section>;
        return (
          <section key={clock.id}>
            <div className="tl-track-heading">
              <h3>{clock.name}</h3>
              <small>
                参与者 {people.length} · {events.length} 个事件
              </small>
              <small className="tl-legend">
                <Check aria-hidden size={14} />
                参与事件，点击查看详情
              </small>
            </div>
            <div className="tl-table">
              <table aria-label={clock.name + " · 参与者对照"}>
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    {cols.map((c, i) => (
                      <th key={i} scope="colgroup" colSpan={c.items.length}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                  <tr>
                    <th scope="col">参与者</th>
                    {events.map((e) => (
                      <th key={e.id} scope="col">
                        <button
                          className="tl-col-title"
                          aria-pressed={active === e.id}
                          onClick={() => select(e.id, clock.id)}
                          title={e.title}
                        >
                          <span>{e.title}</span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(unassigned ? [...people, null] : people).map((p) => {
                    const participating = participants.map((set) => (p === null ? !set.size : set.has(p)));
                    const person = p === null ? undefined : rowsByKey.get(p);
                    const name = person?.label ?? "未标注参与者";
                    return (
                      <tr key={p === null ? "empty" : "person:" + p}>
                        <th scope="row">
                          <span>{name}</span>
                          <small>
                            {person?.invalid
                              ? "待核对 · "
                              : person?.group
                                ? "群体 · "
                                : person && !person.id
                                  ? "未关联 · "
                                  : ""}
                            {participating.filter(Boolean).length} 件
                          </small>
                        </th>
                        {events.map((e, i) => (
                          <td key={e.id} className={active === e.id ? "is-current" : undefined}>
                            {participating[i] ? (
                              <button
                                className="tl-participation"
                                aria-pressed={active === e.id}
                                aria-label={
                                  p === null ? "未标注参与者 · " + e.title : name + "参与《" + e.title + "》"
                                }
                                title={name + " · " + e.title}
                                onClick={() => select(e.id, clock.id)}
                              >
                                {p === null ? (
                                  <Plus aria-hidden size={16} />
                                ) : (
                                  <Check aria-hidden size={16} strokeWidth={3} />
                                )}
                              </button>
                            ) : (
                              <span className="tl-absent" aria-label="未标注参与">
                                —
                              </span>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
function Details({
  item,
  board,
  docs,
  select,
  locate,
  source,
  timeLinks = [],
  jump,
  locateTime,
  inspectRecall,
}: {
  inspectRecall?: (documentId: string, eventId: string, excerpt: string) => void;
  timeLinks?: Point[];
  jump?: (id: string) => void;
  locateTime?: Props["locateTime"];
  item: StoryEvent;
  board: Board;
  docs: ProjectDocument[];
  select: (id: string) => void;
  locate: Props["locate"];
  source?: Occurrence["source"];
}) {
  const find = (id: string) => board.events.find((e) => e.id === id);
  const conflictClocks = board.clocks.filter(c => item.timeConflictLines?.includes(c.id)).map(c => c.name);
  return (
    <div className="tl-detail">
      <h2>{item.title}</h2>
      <Positions board={board} event={item} jump={jump} />
      {item.timeConflict && (
        <small className="tl-alert">
          时间冲突{conflictClocks.length > 0 && " · " + conflictClocks.join("、")}。请核对日期、时刻及事件之间的时间关系。
        </small>
      )}
      <div className="tl-chips">
        <span>{levels[item.importance]}</span>
        <span>{stages[item.progress]}</span>
        {item.tags.map((t) => (
          <span key={t}>#{t}</span>
        ))}
      </div>
      {!!item.people.length && (
        <p>
          <Users size={14} /> {item.people.join("、")}
        </p>
      )}
      {item.place && (
        <p>
          <MapPin size={14} /> {item.place}
        </p>
      )}
      {item.participantIds?.map((id, i) => {
        if (!id) return null;
        const d = docs.find((d) => d.id === id);
        const kind = d?.setting?.base;
        return (
          <button key={id} disabled={!d} onClick={() => locate(id)}>
            {kind === "group" ? "群体" : kind === "character" ? "人物" : "待核对"} · {item.people[i]}
            {d?.title !== item.people[i] ? " → " + (d?.title ?? "设定已删除") : ""} <ArrowUpRight size={13} />
          </button>
        );
      })}
      {item.placeId && (
        <button disabled={!docs.some((d) => d.id === item.placeId)} onClick={() => locate(item.placeId!)}>
          地点 · {docs.find((d) => d.id === item.placeId)?.title ?? "设定已删除"} <ArrowUpRight size={13} />
        </button>
      )}
      {item.description && <p>{item.description}</p>}
      {item.outcome && (
        <>
          <h4>事件结果</h4>
          <p>{item.outcome}</p>
        </>
      )}
      {item.parentId && (
        <button onClick={() => select(item.parentId)}>
          父事件 · {find(item.parentId)?.title}
          <ArrowUpRight size={13} />
        </button>
      )}
      {!!item.relations.length && <h4>关联事件</h4>}
      {item.relations.map((r, i) => (
        <button key={i} onClick={() => select(r.target)}>
          {links[r.kind]} · {find(r.target)?.title}
          <ArrowUpRight size={13} />
        </button>
      ))}
      {!!item.documentIds.length && <h4>相关资料</h4>}
      {item.documentIds.map((id) => {
        const d = docs.find((x) => x.id === id);
        return (
          <button key={id} disabled={!d} onClick={() => locate(id)}>
            {d?.title ?? "文档已删除"}
            <ArrowUpRight size={13} />
          </button>
        );
      })}
      {!!item.memoryIds.length && <small>已关联 {item.memoryIds.length} 条关键事件记忆</small>}
      {!!timeLinks.length && (
        <>
          <h4>正文时间节点 · {timeLinks.length}</h4>
          {timeLinks.map((p) => (
            <div key={p.stamp.id} className="tl-source">
              <button onClick={() => locateTime?.(p)}>
                {p.title} · {phases[p.stamp.phase ?? "during"]} {p.stamp.detail} {p.warning && " · 待核对"}
                <ArrowUpRight size={13} />
              </button>
            </div>
          ))}
        </>
      )}
      <h4>原文来源 · {item.sources.length}</h4>
      {!item.sources.length && <small>写到这里时，选中正文后点「事」，即可关联到这个事件。</small>}
      {item.sources.map((s, i) => (
        <div key={i} className={"tl-source" + (source === s ? " is-current" : "")}>
          <button
            disabled={s.state === "missing" || !docs.some((d) => d.id === s.documentId)}
            onClick={() => locate(s.documentId, s.state === "current" ? s.excerpt : undefined)}
          >
            {roles[s.role]} · {docs.find((d) => d.id === s.documentId)?.title ?? "来源已删除"}
            <ArrowUpRight size={13} />
          </button>
          {s.state !== "current" && (
            <small className="tl-alert">
              {s.state === "missing" ? "来源已删除，保留摘录" : "无法唯一定位，请复核原文"}
            </small>
          )}
          {s.excerpt && <blockquote>{s.excerpt}</blockquote>}
          {s.role === "recall" && inspectRecall && s.state === "current" && s.excerpt.trim() &&
            docs.some(d => d.id === s.documentId && d.kind === "body") && (
              <button className="review-outline" onClick={() => inspectRecall(s.documentId, item.id, s.excerpt)}>
                核对这段
              </button>
            )}
        </div>
      ))}
    </div>
  );
}

const updateNotice = "时间线资料已有更新，请刷新查看。刷新会保留当前表单。";

function Timeline(props: Props) {
  const { projectId, projectName, docs, request, activeId, close } = props;
  const modal = useRef<HTMLDialogElement>(null);
  const [canonical, setData] = useState<Board>();
  // The relations center can save preferences while this view is paused.
  // Advance only a matching base, leaving the author's current view intact.
  useEffect(() => {
    const update = props.preferences;
    if (update && props.paused)
      setData(current => current?.revision === update.previousRevision ? update.board : current);
  }, [props.preferences, props.paused]);
  const route = useRouteView(projectId, canonical, request.routeId);
  const data = route.result?.board ?? canonical;
  const [fault, setFault] = useState("");
  const [impactConflict, setImpactConflict] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [plotForm, resetPlotForm] = useState(0);
  const [pendingDirect, setPendingDirect] = useState<boolean>();
  const [pendingAnchors, setPendingAnchors] = useState<boolean>();
  const switching = pendingDirect !== undefined || pendingAnchors !== undefined;
  const [layout, setLayout] = useState("story");
  const [filters, setFilters] = useState({
    ...cleanFilter, documentId: request.documentId ?? "", timelineId: request.timelineId ?? "",
  });
  const [more, setMore] = useState(!!request.documentId);
  const [collapsed, fold] = useState(new Set<string>());
  const [selected, pick] = useState(request.eventId ?? "");
  const [anchor, setAnchor] = useState<Occurrence["source"]>();
  const [panel, show] = useState<"browse" | "settings" | "pending" | "view" | "plots">(
    request.proposalId ? "pending" : "browse",
  );
  const [draft, edit] = useState<StoryEvent | undefined>(
    request.memory || request.selection ? blank("main") : undefined,
  );
  const [seed, setSeed] = useState<TimelineRequest | undefined>(request);
  const [deleting, ask] = useState("");
  const [leaving, discard] = useState(false);
  // Creation can temporarily cover either editor without replacing the draft underneath.
  const [creating, setCreating] = useState<Clock>();
  const [editing, setEditing] = useState<{ original: Clock; value: Clock }>();
  const [createdForEvent, setCreatedForEvent] = useState<string>();
  const clock = creating ?? editing?.value;
  const dirtyEdit = !!editing && JSON.stringify(editing.value) !== JSON.stringify(editing.original);
  const dirtyClock = creating
    ? !!creating.name.trim() || creating.mode !== "free" || !!creating.periods || !!creating.color
    : dirtyEdit;
  const [viewName, setViewName] = useState("");
  const [proposal, choose] = useState(request.proposalId ?? "");
  const [page, setPage] = useState(100);
  const pane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const reveal = useRef(!!request.eventId);
  const [focusLine, setFocusLine] = useState(request.timelineId ?? "");
  const returnPoint = useRef<{
    positions: { element: HTMLElement; top: number; left: number }[];
    revisions: Map<string, string>;
  } | null>(null);
  const timeLinks = useMemo(() => {
    const map = new Map<string, Point[]>();
    props.timeChapters?.forEach((ch) => {
      for (const p of ch.points) {
        const id = p.stamp.eventId;
        if (!id || p.stamp.endOf) continue;
        if (!map.has(id)) map.set(id, []);
        map.get(id)!.push(p);
      }
    });
    return map;
  }, [props.timeChapters]);
  const [minor, setMinor] = useState(false);
  const checkingTimes = layout === "library" && panel === "browse" &&
    filters.range === "conflict" && filters.progress !== "discarded";
  const allRows = useMemo(
    () =>
      timelineRows(
        data ? viewEvents(data, layout, filters) : [],
        filters,
        layout,
        docs,
        collapsed,
        timeLinks,
        data,
      ),
    [data, filters, layout, docs, collapsed, timeLinks],
  );
  const collapsedMinor = layout === "story" && !minor && !filters.query && !filters.coPerson && filters.range !== "minor";
  const rows = useMemo(
    () => (collapsedMinor ? allRows.filter((r) => !r.event.minor || r.event.id === selected) : allRows),
    [allRows, collapsedMinor, selected],
  );
  // A refresh can remove a pair match without deleting the underlying event.
  // Only dismiss a previously listed row. Explicit links to related events
  // outside the filter and an open editing draft remain usable.
  const previousRows = useRef(rows);
  useLayoutEffect(() => {
    if (route.waiting) return;
    const before = previousRows.current;
    previousRows.current = rows;
    if (before === rows || !filters.coPerson || !selected || panel !== "browse") return;
    if (before.some(r => r.event.id === selected) && !rows.some(r => r.event.id === selected)) {
      pick("");
      setFocusLine("");
      setAnchor(undefined);
      ask("");
    }
  }, [rows, route.waiting, filters.coPerson, selected, panel]);
  const libraryScope = useMemo(() => {
    if (layout !== "library" || !data) return [];
    const events = viewEvents(data, layout, filters);
    return ["", "discarded"].flatMap((progress) =>
      timelineRows(events, { ...filters, progress, range: "" }, layout, docs, collapsed, timeLinks, data).map(
        (r) => r.event,
      ),
    );
  }, [data, filters, layout, docs, collapsed, timeLinks]);
  // Deep links and edits may point beyond the first rendered page.
  useEffect(() => {
    if (!reveal.current || !selected || panel !== "browse" || draft || layout === "tracks") return;
    const onClock =
      layout === "story" &&
      focusLine &&
      rows.some((r) => r.event.id === selected && r.event.timelineId === focusLine);
    const index = rows.findIndex(
      (r) =>
        r.event.id === selected &&
        (!onClock || r.event.timelineId === focusLine) &&
        (!anchor || r.source === anchor),
    );
    if (index >= page) {
      setPage(Math.ceil((index + 1) / 100) * 100);
      return;
    }
    if (index >= 0) {
      const card = scroll.current?.querySelectorAll(".tl-card")[index];
      const node = ["story", "library"].includes(layout)
        ? Array.from(scroll.current?.querySelectorAll<HTMLElement>("[data-event]") ?? []).find(
            (el) => el.dataset.event === selected && (!onClock || el.dataset.line === focusLine),
          )
        : card;
      node?.scrollIntoView?.({ block: "nearest" });
      reveal.current = false;
    }
  }, [selected, focusLine, panel, draft, layout, rows, page, anchor, more]);
  const candidate = data?.pending.find((p) => p.id === proposal) ?? data?.pending[0];
  const current = panel === "pending" ? candidate?.event : data?.events.find((e) => e.id === selected);
  const slots = current ? schedules(current) : [];
  // Library cards represent the whole event. Use its first listed schedule
  // when neither a clock filter nor a specific occurrence was selected.
  const selectedLine = filters.timelineId || slots.find(s => s.timelineId === focusLine)?.timelineId || slots[0]?.timelineId;
  const pickEvent = (id: string, source?: Occurrence["source"], line = "") => {
    setFocusLine(line);
    reveal.current = !!id && layout !== "tracks";
    show("browse");
    pick(id);
    setAnchor(source);
    ask("");
    pane.current?.scrollTo?.(0, 0);
  };
  const filter = (f: Partial<Filters>) => {
    setFilters((prev) => ({ ...prev, ...f }));
    pickEvent("");
    setPage(100);
    scroll.current?.scrollTo?.(0, 0);
  };
  const reset = () => {
    filter(cleanFilter);
    fold(new Set());
  };
  const openClock = (timelineId: string) => {
    setLayout("story");
    setMore(false);
    filter({ ...cleanFilter, timelineId });
  };
  const startClock = () => {
    setCreating({ id: "", name: "", mode: "free" });
    ask("");
    discard(false);
    setFault("");
  };
  const cancelClock = () => {
    if (creating) setCreating(undefined);
    else setEditing(undefined);
    discard(false);
    setFault("");
  };
  const clearEventDraft = () => {
    setImpactConflict(false);
    edit(undefined);
    discard(false);
    setSeed(undefined);
    setFault("");
  };
  function start(item?: StoryEvent) {
    setImpactConflict(false);
    if (route.id) {
      if (item) item = canonical?.events.find((e) => e.id === item?.id);
      route.set("");
      setNote("已切回全部路线，正在编辑共享事件。");
    }
    setCreatedForEvent(undefined);
    setSeed(undefined);
    edit(
      item ?? {
        ...blank(filters.timelineId),
        ...(layout === "library" && !filters.timelineId ? useSlots([]) : {}),
        plotIds: plotIds(filters),
        people: pair ? [first.title, second.title] : filters.person && !filters.coPerson
          ? [people.get(filters.person)?.label ?? filters.person] : [],
        participantIds: pair ? [first.id, second.id] : !filters.coPerson && people.get(filters.person)?.id
          ? [people.get(filters.person)!.id] : [],
        tags: filters.tag ? [filters.tag] : [],
      },
    );
    ask("");
    setFault("");
  }
  const rememberPosition = () => {
    reveal.current = false;
    // A closed dialog can lose nested scroll offsets, in particular on the review fieldset.
    const containers = modal.current!.querySelectorAll<HTMLElement>(
      ".tl-main, .tl-sub, .tl-scroll, .tl-table, .tl-panel, .tl-fixed-panel > fieldset, .tl-source blockquote",
    );
    returnPoint.current = {
      positions: Array.from(containers, (element) => ({
        element,
        top: element.scrollTop,
        left: element.scrollLeft,
      })).filter(({ top, left }) => top || left),
      revisions: new Map(docs.map((d) => [d.id, d.revision ?? d.updatedAt])),
    };
    ask("");
  };
  const pause = () => {
    rememberPosition();
    close();
  };
  const locate: Props["locate"] = (id, excerpt) => {
    pause();
    props.locate(id, excerpt);
  };
  const requestClose = () => {
    if (busy || switching) return;
    if (clock) {
      if (dirtyClock) discard(true);
      else cancelClock();
    } else if (draft) discard(true);
    else pause();
  };
  function refreshView(board: Board) {
    setData(board);
    if (anchor) {
      const sources = board.events.find(e => e.id === selected)?.sources;
      setAnchor(sources?.find(s => s.documentId === anchor.documentId && s.role === anchor.role && s.excerpt === anchor.excerpt));
    }
  }
  // A successful relation edit returns the full board. Apply it once, without
  // selecting the edited event or replaying it on later dialog openings.
  useLayoutEffect(() => {
    if (!props.relationBoard) return;
    refreshView(props.relationBoard);
    setNote(note => note === updateNotice ? "" : note);
  }, [props.relationBoard]);
  // Close only the native dialog. Both dismissing it and following a link keep the view mounted.
  useLayoutEffect(() => {
    if (props.paused) return;
    const node = modal.current!;
    node.showModal();
    const point = returnPoint.current;
    if (point) {
      returnPoint.current = null;
      for (const { element, top, left } of point.positions) {
        element.scrollTop = top;
        element.scrollLeft = left;
      }
      if (
        point.revisions.size !== docs.length ||
        docs.some((d) => point.revisions.get(d.id) !== (d.revision ?? d.updatedAt))
      ) {
        setNote("文档已有改动。已保留上次的查看位置，可点「刷新」重新核对来源。");
      }
    }
    return () => node.close();
  }, [props.paused]);
  // The relation center can switch both the clock and the named route while
  // this dialog is paused. Consume each explicit jump once, before repaint.
  const pairTarget = request.returnToPair && request.eventId ? request : undefined;
  useLayoutEffect(() => {
    if (!pairTarget?.eventId) return;
    previousRows.current = [];
    setData(undefined);
    route.set(pairTarget.routeId ?? "");
    setFilters(prev => ({ ...prev, timelineId: pairTarget.timelineId ?? "" }));
    pickEvent(pairTarget.eventId, undefined, pairTarget.timelineId);
    setFault("");
    setNote("");
  }, [pairTarget]);
  useEffect(() => {
    let active = true;
    timelineApi.load(projectId).then(
      (b) => {
        if (active) setData(b);
      },
      (e) => {
        if (active) setFault(String(e));
      },
    );
    const change = (e: Event) => {
      if ((e as CustomEvent).detail === projectId)
        setNote(updateNotice);
    };
    window.addEventListener("loreweave-timeline-changed", change);
    return () => {
      active = false;
      window.removeEventListener("loreweave-timeline-changed", change);
    };
  }, [projectId, pairTarget]);
  async function save(action?: Record<string, unknown>) {
    if (busy || switching) return;
    if (route.id && action) {
      setFault("路线预演为只读，请切回全部路线后修改");
      return;
    }
    // Reflect the requested check immediately without dimming the rest of the workspace.
    if (action?.type === "direct") setPendingDirect(!!action.enabled);
    else if (action?.type === "directAnchors") setPendingAnchors(!!action.enabled);
    else setBusy(true);
    setFault("");
    setNote("");
    try {
      if (action && !props.ready()) throw Error("请先处理未保存的正文或等待同步完成");
      if (!action && draft) await props.refreshDocuments?.();
      const b = action
        ? await timelineApi.save(projectId, data!.revision, action)
        : await timelineApi.load(projectId);
      if (!action) {
        refreshView(b);
        setImpactConflict(false);
        return;
      }
      setData(b);
      if (action.type === "direct" || action.type === "directAnchors") {
        props.onSaved(false, { previousRevision: data!.revision, board: b });
      } else props.onSaved(action.type === "acceptAnchors");
      ask("");
      if (action.type === "save") clearEventDraft();
      if (action.type === "detachSame") setNote("已解除此事件的同时关系。");
      const editedId = action.type === "save" ? b.selected
        : action.type === "detachSame" || action.type === "delete" ? action.id : undefined;
      const reviewIndex = (checkingTimes || filters.coPerson) && editedId ? rows.findIndex(r => r.event.id === editedId) : -1;
      const updatedRows = action.type === "save" || reviewIndex >= 0
        ? timelineRows(viewEvents(b, layout, filters), filters, layout, docs, collapsed, timeLinks, b)
        : [];
      if (reviewIndex >= 0) {
        // One repair may clear several rows. Follow surviving IDs in the original reading order.
        const remaining = new Set(updatedRows.map(r => r.event.id));
        const next = rows.find((r, i) => i >= reviewIndex && remaining.has(r.event.id));
        const id = next?.event.id ?? updatedRows[0]?.event.id ?? "";
        pickEvent(id, undefined, id === selected ? focusLine : "");
        return;
      }
      if (action.type === "save") {
        if (panel === "pending" || !updatedRows.some(r => r.event.id === b.selected)) {
          reset();
          setLayout("story");
          if (b.events.find((e) => e.id === b.selected)?.progress === "discarded")
            filter({ progress: "discarded" });
        }
        const changed = action.event as { schedules?: { timelineId: string; position?: string }[] };
        pickEvent(
          b.selected,
          undefined,
          changed.schedules?.find((s) => s.position)?.timelineId ?? focusLine,
        );
      }
      if (action.type === "plot" || action.type === "removePlot") {
        resetPlotForm((n) => n + 1);
        setNote(
          action.type === "plot" ? "已保存剧情线「" + action.name + "」。" : "已删除剧情线，保留所有事件。",
        );
        if (action.type === "removePlot")
          setFilters((f) => ({
            ...f,
            plots: plotIds(f)
              .filter((id) => id !== action.id)
              .join(","),
          }));
      }
      if (action.type === "batch") setNote("已更新所选事件，原有归属和时间安排均保留。");
      if (action.type === "delete") pickEvent("");
      if (action.type === "clock") {
        discard(false);
        if (action.id) {
          setEditing(undefined);
        } else {
          setCreating(undefined);
          if (draft) {
            setCreatedForEvent(b.selected);
          } else if (dirtyEdit) {
            setNote("已创建时间线「" + action.name + "」。");
          } else {
            setEditing(undefined);
            openClock(b.selected);
          }
        }
      }
      if (action.type === "removeClock") {
        if (filters.timelineId === action.id) reset();
      }
      if (action.type === "view") {
        setViewName("");
        show("browse");
      }
      if (action.type === "accept" || action.type === "reject") {
        const index = data?.pending.findIndex((p) => p.id === action.id) ?? 0;
        choose(b.pending[Math.min(Math.max(index, 0), b.pending.length - 1)]?.id ?? "");
        pane.current?.scrollTo?.(0, 0);
        if (!b.pending.length && !b.anchorProposals?.length) {
          reset();
          pickEvent(b.selected);
        }
      }
    } catch (e) {
      if (action?.expectedImpactDocuments && String(e).includes("VERSION_CONFLICT")) setImpactConflict(true);
      setFault(String(e));
    } finally {
      setPendingDirect(undefined);
      setPendingAnchors(undefined);
      setBusy(false);
    }
  }
  const board = data;
  const narrativeLabel: Record<string, string> = {
    novel: "按章节顺序",
    animation: "按场景文档顺序",
    screen: "按场景文档顺序",
    game: "按剧本文档顺序",
    comic: "按漫画章节顺序",
  };
  const examples: Record<string, string> = {
    novel: "如 第一卷 · 少年时代",
    game: "如 支线 · 旅店往事",
    animation: "如 第一集 · 回忆",
    screen: "如 序幕 · 夜景",
    comic: "如 第一话 · 故乡",
  };
  const docIndex = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);
  const first = selectedCharacter(filters.person, docIndex);
  const second = selectedCharacter(filters.coPerson, docIndex);
  const pair = first && second && first.id !== second.id;
  const { people, participantOptions, partners } = useMemo(() => {
    const characters = docs.filter(d => d.kind === "setting" && d.setting?.base === "character");
    const titles = new Set<string>(), duplicate = new Set<string>();
    for (const d of characters) {
      if (titles.has(d.title)) duplicate.add(d.title);
      titles.add(d.title);
    }
    function option(d: ProjectDocument) {
      const choice = documentChoice(d);
      if (duplicate.has(d.title)) choice.detail += " · " + d.id;
      return { ...choice, id: "id:" + d.id };
    }
    const people = new Map(board?.events.flatMap(e => actors(e, docIndex)).map(a => [a.key, a] as const));
    const participantOptions = [...people.values()].map(a => {
      const d = docIndex.get(a.id);
      return d ? option(d) : { id: a.key, label: a.label, detail: a.id ? "设定已删除" : "未关联" };
    });
    // A named route can remove every event of the selected person.
    if (first && !people.has("id:" + first.id)) participantOptions.push(option(first));
    return { people, participantOptions, partners: first ? characters.filter(d => d.id !== first.id).map(option) : [] };
  }, [board, docIndex, docs, first]);
  const tags = useMemo(() => unique(board?.events.flatMap((e) => e.tags) ?? []), [board]);
  const filterOptions = (key: keyof Filters, label: string, options: React.ReactNode) => (
    <select aria-label={label} value={filters[key]} onChange={(e) => filter({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {options}
    </select>
  );
  const clockName = (id: string) => board?.clocks.find((c) => c.id === id);
  const emptyClock =
    filters.timelineId &&
    !board?.events.some((e) => schedules(e).some((s) => s.timelineId === filters.timelineId))
      ? clockName(filters.timelineId)
      : undefined;
  function renderCard(e: StoryEvent, source?: Occurrence["source"]) {
    const date = dateLabel(e, clockName(e.timelineId));
    const chapter = source && docIndex.get(source.documentId)?.title;
    return (
      <button
        className="tl-card"
        aria-pressed={selected === e.id && (!anchor || source === anchor) && (layout !== "story" || selectedLine === e.timelineId || !selectedLine)}
        onClick={() => pickEvent(e.id, source, e.timelineId)}
      >
        <span className="tl-title">
          <b>{e.title}</b>
          <small>{stages[e.progress]}</small>
        </span>
        {source && (
          <strong>
            <BookOpen size={13} /> {chapter ?? "来源已删除"} · {date}
          </strong>
        )}
        <span className="tl-meta">
          <PlotTags plots={board?.plots} ids={e.plotIds} />
          {schedules(e).length > 1 && (
            <span>
              <Clock3 size={13} />
              {schedules(e).length} 条时间线
            </span>
          )}
          {e.importance !== "normal" && <em>{levels[e.importance]}</em>}
          {!!e.people.length && (
            <span>
              <Users size={13} /> {e.people.join("、")}
            </span>
          )}
          {e.place && (
            <span>
              <MapPin size={13} /> {e.place}
            </span>
          )}
          {!source && timeLinks.has(e.id) && (
            <span>
              <Clock3 size={13} />
              {timeLinks.get(e.id)!.length} 处时间节点
            </span>
          )}
          {!source && !!e.sources.length && (
            <span>
              <BookOpen size={13} /> {e.sources.length} 处原文
            </span>
          )}
          {e.timeConflict && <em className="tl-alert">时间待核对</em>}
          {(source ? source.state !== "current" : needsReview(e)) && <em className="tl-alert">来源待复核</em>}
        </span>
        {(source?.excerpt || e.description) && (
          <span className="tl-preview">{source?.excerpt || e.description}</span>
        )}
      </button>
    );
  }
  function managePlots() {
    show(panel === "plots" ? "browse" : "plots");
    pick("");
    ask("");
  }
  const previous = board?.events.find((e) => e.id === candidate?.event.id);
  return (
    <dialog
      className="memory-center timeline"
      aria-busy={switching || busy}
      ref={modal}
      onCancel={(e) => {
        e.preventDefault();
        if (leaving) discard(false);
        else requestClose();
      }}
      aria-label="事件与时间线"
    >
      <header inert={switching}>
        <GitCommitVertical size={21} />
        <strong>时间线</strong>
        <span title={projectName}>{projectName}</span>
        <RouteSelector
          board={canonical}
          id={route.id}
          set={(id) => {
            route.set(id);
            pickEvent("");
          }}
          disabled={!!draft || !!clock || busy}
        />
        {board && (
          <>
            <button
              disabled={!!draft || !!clock || busy || route.missing}
              aria-pressed={panel === "pending"}
              onClick={() => {
                show(panel === "pending" ? "browse" : "pending");
                pick("");
                ask("");
              }}
            >
              <Inbox size={15} />
              待确认 {board.pending.length + (board.anchorProposals?.length ?? 0)}
            </button>
            <button
              disabled={!!draft || !!clock || busy || route.missing}
              title="管理时间线与 AI 设置"
              aria-pressed={panel === "settings"}
              onClick={() => {
                show(panel === "settings" ? "browse" : "settings");
                pick("");
                ask("");
              }}
            >
              <Settings2 size={16} />
              管理
            </button>
            <button disabled={busy} title="刷新" onClick={() => save()}>
              <RefreshCw size={15} />
            </button>
            <button disabled={!!creating || busy || route.missing} className="tl-new-clock" onClick={startClock}>
              <ClockPlus size={16} />
              新建时间线
            </button>
            <button disabled={!!draft || !!clock || busy || route.missing} className="memory-primary" onClick={() => start()}>
              <Plus size={15} />
              新建事件
            </button>
          </>
        )}
        <button
          aria-label={clock ? "关闭时间线表单" : "关闭时间线"}
          title={clock ? "关闭时间线表单" : "收起时间线，保留查看位置（Esc）"}
          disabled={busy}
          onClick={requestClose}
        >
          <X size={19} />
        </button>
      </header>
      {leaving && (
        <div className="tl-notice" role="alert">
          {clock ? "放弃尚未保存的时间线修改？" : "放弃未保存的事件并关闭？"}
          <button disabled={busy} onClick={() => discard(false)}>
            继续编辑
          </button>
          <button
            disabled={busy}
            onClick={
              clock
                ? cancelClock
                : () => {
                    clearEventDraft();
                    pause();
                  }
            }
          >
            {clock ? "放弃修改" : "放弃并关闭"}
          </button>
        </div>
      )}
      {(note || fault) && (
        <div className="tl-notice" role={fault ? "alert" : "status"}>
          {fault || note}
          <button
            onClick={() => {
              if (!board) return void save();
              setFault("");
              setNote("");
            }}
            disabled={busy}
          >
            {board ? "知道了" : "重新加载"}
          </button>
        </div>
      )}
      {route.id && (
        <div className="br-info" role={route.missing ? "alert" : undefined}>
          {route.error || (route.result ? "仅显示本路线的事件 · 编辑时返回共享资料" : "正在计算路线…")}
        </div>
      )}
      {board?.orderWarning && (
        <div className="tl-notice" role="alert">
          原有事件关系冲突，顺序待核对。{board.orderWarning}
        </div>
      )}
      {!board && !fault && <p>正在读取事件…</p>}
      {board && !route.missing && (
        <div
          className="tl-work"
          inert={switching || route.waiting}
          style={route.waiting ? { visibility: "hidden" } : undefined}
        >
          <div className="tl-main" inert={!!draft || !!clock || busy}>
            <div className="tl-bar">
              <div className="tl-tabs">
                {layouts.map(([key, name, Icon]) => (
                  <button
                    key={key}
                    aria-pressed={layout === key && panel !== "pending"}
                    onClick={() => {
                      setLayout(key);
                      pickEvent("");
                      setPage(100);
                      scroll.current?.scrollTo?.(0, 0);
                    }}
                  >
                    <Icon size={15} />
                    {name}
                  </button>
                ))}
              </div>
            </div>
            {panel !== "pending" && (
              <>
                <div className="tl-bar tl-filters">
                  <SearchSelect
                    label="全部时间线"
                    empty="全部时间线"
                    value={filters.timelineId}
                    options={board.clocks.map((c) => ({ id: c.id, label: c.name }))}
                    change={(timelineId) => filter({ timelineId })}
                  />
                  <label className="tl-search">
                    <Search size={15} />
                    <input
                      type="search"
                      placeholder="搜索事件、人物、地点、剧情线或时间"
                      value={filters.query}
                      onChange={(e) => filter({ query: e.target.value })}
                    />
                  </label>
                  <button aria-pressed={more} onClick={() => setMore(!more)}>
                    <SlidersHorizontal size={14} />
                    筛选
                  </button>
                </div>
                <PlotBar board={board} filters={filters} filter={filter} manage={managePlots} />
                {more && (
                  <div className="tl-more">
                    <SearchSelect
                      label="全部参与者"
                      empty="全部参与者"
                      value={filters.person}
                      options={participantOptions}
                      change={(person) => filter({ person, coPerson: "" })}
                    />
                    {(first || filters.coPerson) && (
                      <SearchSelect
                        label="共同参与者"
                        empty="不限共同参与者"
                        value={filters.coPerson}
                        options={partners}
                        change={coPerson => filter({ coPerson })}
                      />
                    )}
                    <SearchSelect
                      label="全部标签"
                      empty="全部标签"
                      value={filters.tag}
                      options={tags.map((tag) => ({ id: tag, label: tag }))}
                      change={(tag) => filter({ tag })}
                    />
                    {filterOptions("progress", "未废弃", choices(stages))}
                    {filterOptions("importance", "全部级别", choices(levels))}
                    <SearchSelect
                      label="全部文档"
                      empty="全部文档"
                      value={filters.documentId}
                      options={docs.map(documentChoice)}
                      change={(documentId) => filter({ documentId })}
                    />
                    {filterOptions(
                      "range",
                      "全部范围",
                      choices({
                        minor: "轻量事件",
                        unplanned: "待安排",
                        noPlot: "未分配剧情线",
                        stale: "来源待复核",
                        conflict: "时间待核对",
                      }),
                    )}
                  </div>
                )}
                <div className="tl-bar tl-sub">
                  <small>
                    {layout === "narrative"
                      ? rows.length + " 处原文 · " + (narrativeLabel[board.projectType ?? ""] ?? "按阅读顺序")
                      : new Set(rows.map((r) => r.event.id)).size + " 个事件"}
                  </small>
                  {!!filters.coPerson && (
                    <>
                      <button title="取消共同参与者筛选" onClick={() => filter({ coPerson: "" })}>
                        {pair ? first.title + "、" + second.title + " 共同参与" : "共同参与者需重选"} ×
                      </button>
                      {pair && props.pairHistory && (
                        <button disabled={!!draft || busy} onClick={() => {
                          rememberPosition();
                          props.pairHistory?.({
                            focus: first.id, counterpart: second.id, tab: "history",
                            routeId: route.id, line: selectedLine,
                          });
                        }}>两人关系变化 ↗</button>
                      )}
                      {!route.id && !!board.branches?.routes.length && <small>全稿 · 未限定路线</small>}
                    </>
                  )}
                  {layout === "story" && !filters.coPerson && allRows.some((r) => r.event.minor) && (
                    <button aria-pressed={minor} onClick={() => setMinor(!minor)}>
                      {minor ? "收起" : "显示"}轻量事件 ·{" "}
                      {new Set(allRows.filter((r) => r.event.minor).map((r) => r.event.id)).size}
                    </button>
                  )}
                  {board.views.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => {
                        filter({ ...cleanFilter, ...v.filters });
                        setMore(true);
                      }}
                    >
                      {v.name}
                    </button>
                  ))}
                  {Object.values(filters).some(Boolean) && <button onClick={reset}>清除筛选</button>}
                  <button
                    className="pl-save-view"
                    onClick={() => {
                      show("view");
                      pick("");
                    }}
                  >
                    保存视图
                  </button>
                </div>
              </>
            )}
            {layout === "library" && panel !== "pending" && (
              <LibraryTabs events={libraryScope} filters={filters} change={filter} />
            )}
            <div className="tl-scroll" ref={scroll}>
              {panel === "pending" ? (
                <div className="tl-queue">
                  {board.anchorProposals?.map((p) => (
                    <div className="story-proposal" key={p.id}>
                      <b>时间节点 · {docs.find((d) => d.id === p.documentId)?.title ?? "正文已删除"}</b>
                      {p.items.map(({ stamp: s, blockIndex, offset, endBlockIndex, endOffset, excerpt }) => (
                        <div key={s.id}>
                          <strong>
                            {s.name} ·{" "}
                            {s.endOf
                              ? "结束范围"
                              : s.eventId
                                ? s.value
                                : s.mode === "day"
                                  ? "第 " + s.value + " 天"
                                  : s.value}{" "}
                            {s.detail}
                          </strong>
                          <small>
                            第 {blockIndex + 1} 块 · 字符 {offset}
                            {endBlockIndex != null &&
                              " 至第 " + (endBlockIndex + 1) + " 块 · 字符 " + endOffset}
                          </small>
                          <div>{excerpt}</div>
                        </div>
                      ))}
                      <button disabled={busy} onClick={() => save({ type: "rejectAnchors", id: p.id })}>
                        拒绝
                      </button>
                      <button
                        disabled={busy}
                        className="memory-primary"
                        onClick={() => save({ type: "acceptAnchors", id: p.id })}
                      >
                        确认插入 {p.items.length} 项
                      </button>
                    </div>
                  ))}
                  {!candidate ? (
                    board.anchorProposals?.length ? null : (
                      <div className="tl-empty">
                        <Inbox />
                        <h2>没有待确认的事件</h2>
                        <small>外部 AI 提交的候选会在这里集中显示。</small>
                      </div>
                    )
                  ) : (
                    board.pending.map((p) => (
                      <button
                        key={p.id}
                        aria-pressed={candidate.id === p.id}
                        onClick={() => {
                          choose(p.id);
                          pane.current?.scrollTo?.(0, 0);
                        }}
                      >
                        <small>
                          {clockName(p.event.timelineId)?.name} ·{" "}
                          {dateLabel(p.event, clockName(p.event.timelineId))} · {p.base ? "修改" : "新增"} ·{" "}
                          {stages[p.event.progress]}
                        </small>
                        <b>{p.event.title}</b>
                      </button>
                    ))
                  )}
                </div>
              ) : checkingTimes && !rows.length ? (
                <div className="tl-empty" role="status">
                  <Check size={34} />
                  <h2>当前筛选范围内没有时间冲突</h2>
                </div>
              ) : !rows.length ? (
                <div className="tl-empty">
                  <Clock3 size={34} />
                  <h2>
                    {filters.coPerson && layout !== "narrative"
                      ? pair ? "当前范围内未找到两人共同参与的事件" : "请重新选择两位已关联的人物"
                      : emptyClock
                      ? "「" + emptyClock.name + "」还没有事件"
                      : layout === "narrative"
                        ? "暂时没有匹配的原文"
                        : board.events.length
                          ? "没有符合条件的事件"
                          : "先记下一个故事节点"}
                  </h2>
                  <p>
                    {filters.coPerson && layout !== "narrative"
                      ? "只查明确列出两位人物的事件，不包括同名文字和文档引用。"
                      : emptyClock
                      ? modes[emptyClock.mode] + " · 新建事件会自动归入这条时间线。"
                      : layout === "narrative"
                        ? "选中正文后点「事」，将事件放进作品的叙述顺序。"
                        : board.events.length
                          ? "换个关键词，或清除筛选查看全部。"
                          : "只填名称就能保存。时间、人物和原文，写到时再补。"}
                  </p>
                  <button className="memory-primary" onClick={() => start()}>
                    <Plus size={16} />
                    新建事件
                  </button>
                  {board.events.length > 0 && (
                    <button
                      onClick={() => {
                        reset();
                        setLayout("story");
                      }}
                    >
                      查看全部事件
                    </button>
                  )}
                </div>
              ) : layout === "story" ? (
                <StoryBoard
                  board={board}
                  events={rows.slice(0, page).map((r) => r.event)}
                  selected={selected}
                  start={start}
                  plots={plotIds(filters)}
                  save={save}
                  card={renderCard}
                />
              ) : layout === "library" ? (
                <EventLibrary
                  key={board.revision + JSON.stringify(filters)}
                  board={board}
                  events={rows.slice(0, page).map((r) => r.event)}
                  selected={selected}
                  pick={pickEvent}
                  save={save}
                />
              ) : layout === "lanes" ? (
                <Swimlanes
                  board={board}
                  events={rows.slice(0, page).map((r) => r.event)}
                  selected={selected}
                  pick={(id, line) => pickEvent(id, undefined, line)}
                  plots={plotIds(filters)}
                  manage={managePlots}
                />
              ) : layout === "tracks" ? (
                <Tracks
                  docs={docs}
                  rows={rows.slice(0, page)}
                  clocks={board.clocks}
                  select={(id, line) => pickEvent(id, undefined, line)}
                  selected={selected}
                  selectedLine={selectedLine}
                />
              ) : (
                rows.slice(0, page).map(({ event: e, depth, source, children }, i) => {
                  const date = dateLabel(e, clockName(e.timelineId));
                  return (
                    <div key={e.id + "-" + i}>
                      <div
                        className={"tl-row is-" + e.importance}
                        style={{ paddingLeft: Math.min(depth, 6) * 17 }}
                      >
                        <time>{source ? roles[source.role] : date}</time>
                        <div className="tl-rail">
                          {children ? (
                            <button
                              title={collapsed.has(e.id) ? "展开子事件" : "收起子事件"}
                              onClick={() => {
                                const next = new Set(collapsed);
                                next.has(e.id) ? next.delete(e.id) : next.add(e.id);
                                fold(next);
                              }}
                            >
                              {collapsed.has(e.id) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            </button>
                          ) : (
                            <i />
                          )}
                        </div>
                        {renderCard(e, source)}
                      </div>
                    </div>
                  );
                })
              )}
              {panel !== "pending" && rows.length > page && (
                <button onClick={() => setPage(page + 100)}>加载更多 · 还有 {rows.length - page} 条</button>
              )}
            </div>
          </div>
          {clock && (
            <TimelineEditor
              key={clock.id || "create"}
              board={board}
              value={clock}
              original={creating ? undefined : editing?.original}
              change={(value) => {
                if (creating) setCreating(value);
                else if (editing) setEditing({ ...editing, value });
                discard(false);
                setFault("");
              }}
              busy={busy}
              returning={dirtyEdit}
              selecting={!!draft}
              cancel={cancelClock}
              submit={() =>
                save({
                  type: "clock",
                  ...(clock.id && { id: clock.id }),
                  name: clock.name.trim(),
                  mode: clock.mode,
                  ...(clock.color && { color: clock.color }),
                  ...(clock.periods && { periods: clock.periods.map((s) => s.trim()).filter(Boolean) }),
                })
              }
            />
          )}
          {panel === "plots" && !draft && !clock && (
            <PlotManager
              key={plotForm}
              board={board}
              save={save}
              busy={busy}
              close={() => show("browse")}
              select={(id) => {
                setLayout("story");
                filter({ ...cleanFilter, plots: id });
              }}
            />
          )}
          {(draft || panel === "settings" || panel === "view" || current) && (
            <div
              hidden={!!clock}
              className={!draft && panel === "pending" ? "tl-panel tl-fixed-panel" : "tl-panel"}
              ref={pane}
              key={draft ? "draft" : panel + (panel === "pending" ? candidate?.id : (current?.id ?? ""))}
            >
              {draft ? (
                <EventEditor
                  projectId={projectId}
                  impactConflict={impactConflict}
                  board={board}
                  docs={docs}
                  initial={draft}
                  createdTimelineId={createdForEvent}
                  createTimeline={startClock}
                  request={seed}
                  activeId={activeId}
                  busy={busy}
                  cancel={clearEventDraft}
                  save={save}
                />
              ) : (
                <>
                  <div className="tl-form-head">
                    <b>
                      {panel === "settings"
                        ? "管理时间线"
                        : panel === "view"
                          ? "保存筛选视图"
                          : panel === "pending"
                            ? "待确认事件"
                            : "事件详情"}
                    </b>
                    <span />
                    {current && panel === "browse" && (
                      <button disabled={busy} onClick={() => start(current)}>
                        <Pencil size={14} />
                        编辑
                      </button>
                    )}
                    <button aria-label="收起面板" onClick={() => pickEvent("")}>
                      <X size={16} />
                    </button>
                  </div>
                  <fieldset disabled={busy}>
                    {panel === "settings" ? (
                      <>
                        {board.clocks.map((c) => {
                          const count = board.events.filter((e) =>
                            schedules(e).some((s) => s.timelineId === c.id),
                          ).length;
                          const pending = board.pending.filter((p) =>
                            schedules(p.event).some((s) => s.timelineId === c.id),
                          ).length;
                          const removable = c.id !== "main" && !count && !pending;
                          return (
                            <div className="tl-clock-row" key={c.id}>
                              <div className="tl-line">
                                <button
                                  className="tl-clock-link"
                                  title={"查看「" + c.name + "」"}
                                  onClick={() => openClock(c.id)}
                                >
                                  <b>{c.name}</b>
                                  <small>
                                    {modes[c.mode]} · {count} 个事件{pending > 0 && " · 待确认 " + pending}
                                  </small>
                                </button>
                                <button
                                  aria-label={"编辑时间线「" + c.name + "」"}
                                  onClick={() => {
                                    ask("");
                                    setFault("");
                                    setEditing({ original: c, value: c });
                                  }}
                                >
                                  <Pencil size={13} />
                                  编辑
                                </button>
                                {removable && (
                                  <button className="tl-alert" onClick={() => ask(c.id)}>
                                    删除
                                  </button>
                                )}
                              </div>
                              {removable && deleting === c.id && (
                                <div className="tl-notice">
                                  删除空时间线「{c.name}」及其专属筛选视图？
                                  <button onClick={() => ask("")}>取消</button>
                                  <button
                                    className="tl-alert"
                                    onClick={() => save({ type: "removeClock", id: c.id })}
                                  >
                                    确认删除
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {!!board.views.length && <h4>自定义视图</h4>}
                        {layout === "story" && allRows.some((r) => r.event.minor) && (
                          <button aria-pressed={minor} onClick={() => setMinor(!minor)}>
                            {minor ? "收起" : "显示"}轻量事件 ·{" "}
                            {new Set(allRows.filter((r) => r.event.minor).map((r) => r.event.id)).size}
                          </button>
                        )}
                        {board.views.map((v) => (
                          <div className="tl-line" key={v.id}>
                            {v.name}
                            <button onClick={() => save({ type: "removeView", id: v.id })}>删除视图</button>
                          </div>
                        ))}
                        <h4>AI 协作</h4>
                        <label className="tl-check">
                          <input
                            type="checkbox"
                            checked={pendingAnchors ?? board.directAnchors ?? false}
                            onChange={(e) => save({ type: "directAnchors", enabled: e.target.checked })}
                          />
                          直接插入正文时间节点（仅完整读写）
                        </label>
                        <label className="tl-check">
                          <input
                            type="checkbox"
                            checked={pendingDirect ?? board.direct}
                            onChange={(e) => save({ type: "direct", enabled: e.target.checked })}
                          />
                          完整读写时允许直接写入正式事件
                        </label>
                        <small>取消勾选后，提交的对应内容需先确认。读写建议权限始终只生成候选。</small>
                      </>
                    ) : panel === "view" ? (
                      <>
                        <label>
                          视图名称
                          <input
                            autoFocus
                            value={viewName}
                            onChange={(e) => setViewName(e.target.value)}
                            placeholder={examples[board.projectType ?? ""] ?? "如 旅店经营史"}
                            maxLength={48}
                          />
                        </label>
                        <small>保留当前筛选条件。新事件符合条件时会自动显示，删除视图会保留事件。</small>
                        <button
                          className="memory-primary"
                          disabled={!viewName.trim()}
                          onClick={() => save({ type: "view", name: viewName, filters })}
                        >
                          保存当前筛选
                        </button>
                      </>
                    ) : (
                      current && (
                        <>
                          {panel === "pending" && previous && (
                            <details>
                              <summary>对照当前正式事件</summary>
                              <Details
                                board={board}
                                docs={docs}
                                item={previous}
                                select={pickEvent}
                                locate={locate}
                              />
                            </details>
                          )}
                          {!!current.changes?.length && (
                            <section className="rw-changes">
                              <b>设定变化 · {current.changes.length}</b>
                              <ChangeList board={board} docs={docs} items={current.changes} />
                            </section>
                          )}
                          {props.audit && panel === "browse" && (
                            <div className="memory-actions">
                              <button
                                className="review-outline"
                                onClick={() =>
                                  props.audit?.({ mode: "compare", eventId: current.id, focus: true })
                                }
                              >
                                综合对照
                              </button>
                              <button
                                className="review-outline"
                                onClick={() =>
                                  props.audit?.({ mode: "issues", eventId: current.id, focus: true })
                                }
                              >
                                寻找可达路线
                              </button>
                            </div>
                          )}
                          {current.requirement && <small>已设置发生前的状态要求 · 在综合对照中核对</small>}
                          <Details
                            board={board}
                            item={current}
                            jump={
                              panel === "browse"
                                ? (id) => {
                                    openClock(id);
                                    pickEvent(current.id, undefined, id);
                                  }
                                : undefined
                            }
                            docs={docs}
                            source={anchor}
                            inspectRecall={panel === "browse" && props.inspectRecall ? (docId, eventId, text) => {
                              pause();
                              props.inspectRecall?.(docId, eventId, text, board.revision);
                            } : undefined}
                            timeLinks={panel === "browse" ? timeLinks.get(current.id) : undefined}
                            locateTime={(point) => {
                              pause();
                              props.locateTime?.(point);
                            }}
                            select={pickEvent}
                            locate={locate}
                          />
                          {panel === "browse" &&
                            (current.relations.some((r) => r.kind === "same") ||
                              board.events.some((e) =>
                                e.relations.some((r) => r.kind === "same" && r.target === current.id),
                              )) && (
                              <button onClick={() => save({ type: "detachSame", id: current.id })}>
                                单独解除同时关系
                              </button>
                            )}
                          {panel === "browse" &&
                            (deleting === current.id ? (
                              <div className="tl-notice">
                                删除事件并解除关联？子事件、原文与原记忆都会保留。
                                {!!current.changes?.length && (
                                  <b>
                                    随此事件记录的 {current.changes.length}{" "}
                                    项设定变化也会移除，后续状态将重新计算。
                                  </b>
                                )}
                                <button onClick={() => save({ type: "delete", id: current.id })}>
                                  确认删除
                                </button>
                                <button onClick={() => ask("")}>取消</button>
                              </div>
                            ) : (
                              <div className="tl-line">
                                <button
                                  onClick={() =>
                                    start({
                                      ...blank(selectedLine || current.timelineId),
                                      ...(!schedules(current).length ? useSlots([]) : {}),
                                      parentId: current.id,
                                      plotIds: current.plotIds ?? plotIds(filters),
                                    })
                                  }
                                >
                                  ＋ 添加子事件
                                </button>
                                <button className="tl-alert" onClick={() => ask(current.id)}>
                                  删除事件
                                </button>
                              </div>
                            ))}
                        </>
                      )
                    )}
                  </fieldset>
                  {panel === "pending" && candidate && (
                    <div className="tl-decisions" role="group" aria-label="审核候选事件">
                      <button disabled={busy} onClick={() => save({ type: "reject", id: candidate.id })}>
                        拒绝
                      </button>
                      <button
                        disabled={busy}
                        className="memory-primary"
                        onClick={() => save({ type: "accept", id: candidate.id })}
                      >
                        <Check size={15} />
                        确认事件
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}

// While the author is working in a source document, editor updates must not redraw
// the hidden timeline. Resuming always receives the latest documents and callbacks.
export default memo(
  Timeline,
  (prev, next) => !!prev.paused && !!next.paused && prev.projectId === next.projectId &&
    prev.preferences === next.preferences && prev.relationBoard === next.relationBoard,
);
