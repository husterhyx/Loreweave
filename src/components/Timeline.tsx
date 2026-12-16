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
  Copy,
} from "lucide-react";
import {
  timelineApi,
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
  actors,
  type StoryEvent,
  type TimelineRequest,
  type Filters,
  type Clock,
  type Occurrence,
} from "../lib/timeline";
import type { ProjectDocument } from "../lib/project-api";
import EventEditor, { choices } from "./EventEditor";
import TimelineEditor from "./TimelineEditor";
import "../styles/memory.css";
import "../styles/timeline.css";

type Props = {
  projectId: string;
  projectName: string;
  docs: ProjectDocument[];
  activeId: string | null;
  request: TimelineRequest;
  paused?: boolean;
  close: () => void;
  ready: () => boolean;
  onSaved: () => void;
  locate: (id: string, q?: string) => void;
};
const layouts = [
  ["story", "故事顺序", GitCommitVertical],
  ["narrative", "叙述顺序", ListOrdered],
  ["tree", "事件层级", ListTree],
  ["tracks", "参与者对照", Columns3],
] as const;
const unique = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, "zh-CN"));
const opts = (values: string[]) =>
  values.map((v) => (
    <option key={v} value={v}>
      {v}
    </option>
  ));
function Tracks({
  docs,
  rows,
  clocks,
  select,
  selected,
}: {
  docs: ProjectDocument[];
  rows: Occurrence[];
  clocks: Clock[];
  select: (id: string) => void;
  selected: string;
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
                          aria-pressed={selected === e.id}
                          onClick={() => select(e.id)}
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
                          <td key={e.id} className={selected === e.id ? "is-current" : undefined}>
                            {participating[i] ? (
                              <button
                                className="tl-participation"
                                aria-pressed={selected === e.id}
                                aria-label={
                                  p === null ? "未标注参与者 · " + e.title : name + "参与《" + e.title + "》"
                                }
                                title={name + " · " + e.title}
                                onClick={() => select(e.id)}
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
}: {
  item: StoryEvent;
  board: Board;
  docs: ProjectDocument[];
  select: (id: string) => void;
  locate: Props["locate"];
  source?: Occurrence["source"];
}) {
  const clock = board.clocks.find((c) => c.id === item.timelineId);
  const find = (id: string) => board.events.find((e) => e.id === id);
  return (
    <div className="tl-detail">
      <small>
        {clock?.name}　/　{dateLabel(item, clock)} {item.duration && " · " + item.duration}
      </small>
      <h2>{item.title}</h2>
      {item.timeConflict && (
        <small className="tl-alert">日期与关联事件的先后或同时关系不一致，请核对时间。</small>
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
        </div>
      ))}
    </div>
  );
}

function Timeline(props: Props) {
  const { projectId, projectName, docs, request, activeId, close } = props;
  const modal = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Board>();
  const [fault, setFault] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDirect, setPendingDirect] = useState<boolean>();
  const switching = pendingDirect !== undefined;
  const [layout, setLayout] = useState("story");
  const [filters, setFilters] = useState({ ...cleanFilter, documentId: request.documentId ?? "" });
  const [more, setMore] = useState(!!request.documentId);
  const [collapsed, fold] = useState(new Set<string>());
  const [selected, pick] = useState(request.eventId ?? "");
  const [anchor, setAnchor] = useState<Occurrence["source"]>();
  const [panel, show] = useState<"browse" | "settings" | "pending" | "view">("browse");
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
  const dirtyEdit =
    !!editing &&
    (editing.value.name !== editing.original.name || editing.value.mode !== editing.original.mode);
  const dirtyClock = creating ? !!creating.name.trim() || creating.mode !== "free" : dirtyEdit;
  const [viewName, setViewName] = useState("");
  const [proposal, choose] = useState("");
  const [page, setPage] = useState(100);
  const pane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const reveal = useRef(!!request.eventId);
  const returnPoint = useRef<{
    positions: { element: HTMLElement; top: number; left: number }[];
    revisions: Map<string, string>;
  } | null>(null);
  const rows = useMemo(
    () => timelineRows(data?.events ?? [], filters, layout, docs, collapsed),
    [data, filters, layout, docs, collapsed],
  );
  // Deep links and edits may point beyond the first rendered page.
  useEffect(() => {
    if (!reveal.current || !selected || panel !== "browse" || draft || layout === "tracks") return;
    const index = rows.findIndex((r) => r.event.id === selected && (!anchor || r.source === anchor));
    if (index >= page) {
      setPage(Math.ceil((index + 1) / 100) * 100);
      return;
    }
    if (index >= 0) {
      scroll.current?.querySelectorAll(".tl-card")[index]?.scrollIntoView?.({ block: "nearest" });
      reveal.current = false;
    }
  }, [selected, panel, draft, layout, rows, page, anchor, more]);
  const candidate = data?.pending.find((p) => p.id === proposal) ?? data?.pending[0];
  const current = panel === "pending" ? candidate?.event : data?.events.find((e) => e.id === selected);
  const pickEvent = (id: string, source?: Occurrence["source"]) => {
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
  const cancelEvent = () => {
    edit(undefined);
    discard(false);
    setSeed(undefined);
    setFault("");
  };
  function start(item?: StoryEvent) {
    setCreatedForEvent(undefined);
    setSeed(undefined);
    edit(
      item ?? {
        ...blank(filters.timelineId),
        people: filters.person ? [people.get(filters.person)?.label ?? filters.person] : [],
        participantIds: people.get(filters.person)?.id ? [people.get(filters.person)!.id] : [],
        tags: filters.tag ? [filters.tag] : [],
      },
    );
    ask("");
    setFault("");
  }
  const pause = () => {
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
      if ((e as CustomEvent).detail === projectId) setNote("AI 已提交事件，请刷新查看。刷新会保留当前表单。");
    };
    window.addEventListener("loreweave-timeline-changed", change);
    return () => {
      active = false;
      window.removeEventListener("loreweave-timeline-changed", change);
    };
  }, [projectId]);
  async function save(action?: Record<string, unknown>) {
    if (busy || switching) return;
    // Reflect the requested check immediately without dimming the rest of the workspace.
    if (action?.type === "direct") setPendingDirect(!!action.enabled);
    else setBusy(true);
    setFault("");
    setNote("");
    try {
      if (action && !props.ready()) throw Error("请先处理未保存的正文或等待同步完成");
      const b = action
        ? await timelineApi.save(projectId, data!.revision, action)
        : await timelineApi.load(projectId);
      setData(b);
      if (!action) {
        if (anchor) {
          const sources = b.events.find((e) => e.id === selected)?.sources;
          setAnchor(
            sources?.find(
              (s) =>
                s.documentId === anchor.documentId && s.role === anchor.role && s.excerpt === anchor.excerpt,
            ),
          );
        }
        return;
      }
      props.onSaved();
      ask("");
      if (action.type === "save") {
        edit(undefined);
        discard(false);
        setSeed(undefined);
        if (
          panel === "pending" ||
          !timelineRows(b.events, filters, layout, docs, collapsed).some((r) => r.event.id === b.selected)
        ) {
          reset();
          setLayout("story");
          if (b.events.find((e) => e.id === b.selected)?.progress === "discarded")
            filter({ progress: "discarded" });
        }
        pickEvent(b.selected);
      }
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
        if (!b.pending.length) {
          reset();
          pickEvent(b.selected);
        }
      }
    } catch (e) {
      setFault(String(e));
    } finally {
      setPendingDirect(undefined);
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
  const docIndex = new Map(docs.map((d) => [d.id, d]));
  const people = new Map(board?.events.flatMap((e) => actors(e, docIndex)).map((a) => [a.key, a] as const));
  const tags = unique(board?.events.flatMap((e) => e.tags) ?? []);
  const filterOptions = (key: keyof Filters, label: string, options: React.ReactNode) => (
    <select aria-label={label} value={filters[key]} onChange={(e) => filter({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {options}
    </select>
  );
  const clockName = (id: string) => board?.clocks.find((c) => c.id === id);
  const emptyClock =
    filters.timelineId && !board?.events.some((e) => e.timelineId === filters.timelineId)
      ? clockName(filters.timelineId)
      : undefined;
  const previous = board?.events.find((e) => e.id === candidate?.event.id);
  const active = docs.find((d) => d.id === activeId);
  const [copyText, setCopy] = useState("");
  const copy = async () => {
    const text =
      "请用 Loreweave MCP 整理项目 " +
      projectId +
      (active ? " 的文档 " + active.id + "《" + active.title + "》" : " 的近期正文") +
      "。先用 list_events 和 get_timeline 查重，按需读取来源。只提取重要事件，区分回忆与实际发生时间，保留不确定信息。用 propose_events 批量提交，引用原文和版本，不修改正文。";
    try {
      await navigator.clipboard.writeText(text);
      setNote("已复制请求，请发送给已连接的 AI 客户端。");
    } catch {
      setCopy(text);
    }
  };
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
        {board && (
          <>
            <button
              disabled={!!draft || !!clock || busy}
              aria-pressed={panel === "pending"}
              onClick={() => {
                show(panel === "pending" ? "browse" : "pending");
                pick("");
                ask("");
              }}
            >
              <Inbox size={15} />
              待确认 {board.pending.length}
            </button>
            <button
              disabled={!!draft || !!clock || busy}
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
            <button disabled={!!creating || busy} className="tl-new-clock" onClick={startClock}>
              <ClockPlus size={16} />
              新建时间线
            </button>
            <button disabled={!!draft || !!clock || busy} className="memory-primary" onClick={() => start()}>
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
                    cancelEvent();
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
      {!board && !fault && <p>正在读取事件…</p>}
      {board && (
        <div className="tl-work" inert={switching}>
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
              {panel !== "pending" && (
                <button
                  onClick={() => {
                    show("view");
                    pick("");
                  }}
                >
                  保存视图
                </button>
              )}
            </div>
            {panel !== "pending" && (
              <>
                <div className="tl-bar tl-filters">
                  {filterOptions(
                    "timelineId",
                    "全部时间线",
                    board.clocks.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    )),
                  )}
                  <label className="tl-search">
                    <Search size={15} />
                    <input
                      type="search"
                      placeholder="搜索事件、人物或地点"
                      value={filters.query}
                      onChange={(e) => filter({ query: e.target.value })}
                    />
                  </label>
                  <button aria-pressed={more} onClick={() => setMore(!more)}>
                    <SlidersHorizontal size={14} />
                    筛选
                  </button>
                </div>
                {more && (
                  <div className="tl-more">
                    {filterOptions(
                      "person",
                      "全部参与者",
                      [...people.values()].map((a) => (
                        <option key={a.key} value={a.key}>
                          {a.label}
                          {a.group ? " · 群体" : !a.id ? " · 未关联" : ""}
                        </option>
                      )),
                    )}
                    {filterOptions("tag", "全部标签", opts(tags))}
                    {filterOptions("progress", "未废弃", choices(stages))}
                    {filterOptions("importance", "全部级别", choices(levels))}
                    {filterOptions(
                      "documentId",
                      "全部文档",
                      docs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title}
                        </option>
                      )),
                    )}
                    {filterOptions(
                      "range",
                      "全部范围",
                      choices({ unplanned: "未排期", stale: "来源待复核", conflict: "时间待核对" }),
                    )}
                  </div>
                )}
                <div className="tl-bar tl-sub">
                  <small>
                    {layout === "narrative"
                      ? rows.length + " 处原文 · " + (narrativeLabel[board.projectType ?? ""] ?? "按阅读顺序")
                      : rows.length + " 个事件"}
                  </small>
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
                </div>
              </>
            )}
            <div className="tl-scroll" ref={scroll}>
              {panel === "pending" ? (
                <div className="tl-queue">
                  {!candidate ? (
                    <div className="tl-empty">
                      <Inbox />
                      <h2>没有待确认的事件</h2>
                      <small>外部 AI 提交的候选会在这里集中显示。</small>
                    </div>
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
              ) : !rows.length ? (
                <div className="tl-empty">
                  <Clock3 size={34} />
                  <h2>
                    {emptyClock
                      ? "「" + emptyClock.name + "」还没有事件"
                      : layout === "narrative"
                        ? "暂时没有匹配的原文"
                        : board.events.length
                          ? "没有符合条件的事件"
                          : "先记下一个故事节点"}
                  </h2>
                  <p>
                    {emptyClock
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
              ) : layout === "tracks" ? (
                <Tracks
                  docs={docs}
                  rows={rows.slice(0, page)}
                  clocks={board.clocks}
                  select={pickEvent}
                  selected={selected}
                />
              ) : (
                rows.slice(0, page).map(({ event: e, depth, source, children }, i) => {
                  const date = dateLabel(e, clockName(e.timelineId));
                  const group = layout === "story" && rows[i - 1]?.event.timelineId !== e.timelineId;
                  const chapter = source && docs.find((d) => d.id === source.documentId)?.title;
                  return (
                    <div key={e.id + "-" + i}>
                      {group && (
                        <div className="tl-group">
                          {clockName(e.timelineId)?.name}
                          <small>{modes[clockName(e.timelineId)!.mode]}</small>
                        </div>
                      )}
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
                        <button
                          className="tl-card"
                          aria-pressed={selected === e.id && (!anchor || source === anchor)}
                          onClick={() => pickEvent(e.id, source)}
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
                            {!source && !!e.sources.length && (
                              <span>
                                <BookOpen size={13} /> {e.sources.length} 处原文
                              </span>
                            )}
                            {e.timeConflict && <em className="tl-alert">时间待核对</em>}
                            {(source ? source.state !== "current" : needsReview(e)) && (
                              <em className="tl-alert">来源待复核</em>
                            )}
                          </span>
                          {(source?.excerpt || e.description) && (
                            <span className="tl-preview">{source?.excerpt || e.description}</span>
                          )}
                        </button>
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
                })
              }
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
                  board={board}
                  docs={docs}
                  initial={draft}
                  createdTimelineId={createdForEvent}
                  createTimeline={startClock}
                  request={seed}
                  activeId={activeId}
                  busy={busy}
                  cancel={cancelEvent}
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
                          const count = board.events.filter((e) => e.timelineId === c.id).length;
                          const pending = board.pending.filter((p) => p.event.timelineId === c.id).length;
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
                            checked={pendingDirect ?? board.direct}
                            onChange={(e) => save({ type: "direct", enabled: e.target.checked })}
                          />
                          完整读写时允许直接写入正式事件
                        </label>
                        <small>默认先审核。读写建议权限始终只生成候选。仅复制请求，不会自动调用模型。</small>
                        <button onClick={copy}>
                          <Copy size={14} />
                          复制{active ? "本文" : ""}事件提取请求
                        </button>
                        {copyText && (
                          <textarea readOnly value={copyText} onFocus={(e) => e.target.select()} />
                        )}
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
                          <Details
                            board={board}
                            item={current}
                            docs={docs}
                            source={anchor}
                            select={pickEvent}
                            locate={locate}
                          />
                          {panel === "browse" &&
                            (deleting === current.id ? (
                              <div className="tl-notice">
                                删除事件并解除关联？子事件、原文与原记忆都会保留。
                                <button onClick={() => save({ type: "delete", id: current.id })}>
                                  确认删除
                                </button>
                                <button onClick={() => ask("")}>取消</button>
                              </div>
                            ) : (
                              <div className="tl-line">
                                <button
                                  onClick={() =>
                                    start({ ...blank(current.timelineId), parentId: current.id })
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
  (prev, next) => !!prev.paused && !!next.paused && prev.projectId === next.projectId,
);
