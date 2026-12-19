import { flagReport, occurrences, type Reports } from "../lib/flagPlans";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Eye,
  GitBranch,
  Info,
  List,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Search,
  Undo2,
  X,
} from "lucide-react";
import { readingExtensions } from "./RichEditor";
import SearchSelect from "./SearchSelect";
import {
  readRoute,
  resume,
  saveProgress,
  positionAfterRead,
  type ReadingResult,
  type Page,
  type Progress,
} from "../lib/reading";
import { bodyTime, storyTime } from "../lib/storyTime";
import { snapshot, timeMoments, labels, describe } from "../lib/relations";
import { emptyStory, uid } from "../lib/branches";
import { timelineApi, type Board } from "../lib/timeline";
import type { ProjectDocument } from "../lib/project-api";

type Props = {
  projectId: string;
  board: Board;
  docs: ProjectDocument[];
  bodies: ProjectDocument[];
  activeId: string;
  sources: ReadonlyMap<string, string>;
  styleClass: string;
  autoPage: boolean;
  resumeTrial?: boolean;
  close: () => void;
  edit: (id: string, trial: boolean) => void;
  full: () => void;
  structure: () => void;
  saved: () => void;
};
type Mode = "preview" | "trial" | "start";
type Request = { route: string; progress: Progress; rewind?: boolean; answer?: boolean; trial: boolean };

function ReadPage({
  page,
  sources,
  styleClass,
  onSelect,
}: {
  page: Page;
  sources: Props["sources"];
  styleClass: string;
  onSelect: (pos: number) => void;
}) {
  const content = useMemo(() => {
    const tree: JSONContent = JSON.parse(page.content);
    function visit(n: JSONContent) {
      if (n.type === "image" && n.attrs?.assetId) n.attrs.src = sources.get(n.attrs.assetId) ?? n.attrs.src;
      n.content?.forEach(visit);
    }
    visit(tree);
    return tree;
  }, [page, sources]);
  // An independent, immutable editor. No autosave, history navigation or reference click handlers.
  const editor = useEditor(
    {
      extensions: readingExtensions(),
      content,
      editable: false,
      editorProps: {
        attributes: { class: "tiptap-prose" },
        handleClick: (_, pos) => {
          onSelect(pos);
          return false;
        },
      },
    },
    [content],
  );
  return (
    <div className={"rich-editor is-preview " + styleClass}>
      <EditorContent editor={editor} />
    </div>
  );
}

function ReadFlags({
  projectId,
  page,
  pos,
  result,
  docs,
}: {
  projectId: string;
  page: Page;
  pos?: number;
  result: ReadingResult;
  docs: ProjectDocument[];
}) {
  const [data, set] = useState<Reports>();
  const [error, fail] = useState("");
  useLayoutEffect(() => {
    let live = true;
    set(undefined);
    fail("");
    const prefix = [];
    for (const chapter of result.reading.pages) {
      if (chapter.prior) continue;
      const end = chapter.id === page.id;
      prefix.push(
        ...occurrences(chapter.id, chapter.content, end ? pos : undefined).map((h) => ({
          ...h,
          planId: h.planId ?? "",
          excerpt: "",
        })),
      );
      if (end) break;
    }
    if (!prefix.length) return;
    void flagReport(projectId, { prefix, routeId: result.board.projectedRoute || undefined })
      .then((data) => {
        if (live) set(data);
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [page, pos, result, projectId]);
  if (error) return <small role="alert">{error}</small>;
  if (!data) return null;
  return (
    <details>
      <summary>已读伏笔 · {Object.keys(data.reports).length}</summary>
      {Object.entries(data.reports).map(([id, r]) => (
        <p key={id}>
          <b>{docs.find((d) => d.id === id)?.title}</b>
          <br />
          {r.status === "review"
            ? "对应待核对"
            : "已回应 " + r.resolved + " · 仍有悬念 " + (r.pending + r.deferred)}
        </p>
      ))}
    </details>
  );
}

function Inspection({
  projectId,
  result,
  page,
  docs,
  pos,
  back,
  save,
}: {
  projectId: string;
  result: ReadingResult;
  page?: Page;
  docs: ProjectDocument[];
  pos?: number;
  back?: (n: number) => void;
  save: () => void;
}) {
  const { board, run, reading } = result;
  const nodes = board.branches?.nodes ?? [];
  const path = reading.trail.length
    ? reading.trail
    : run.order.filter((id) => run.choices[id]).map((id) => ({ nodeId: id, optionId: run.choices[id] }));
  const chapters = useMemo(() => storyTime(reading.pages, board), [reading.pages, board]);
  const chapter = page && chapters.get(page.id);
  const index = chapter?.points.filter((p) => pos === undefined || p.pos <= pos).length ?? 0;
  const times = chapter?.states[index - 1] ?? chapter?.initial;
  const moments = times ? timeMoments(times) : [];
  const state = snapshot(board, moments);
  const names = labels(board, docs);
  const events = new Map<string, string>();
  const uncertain = new Set<string>();
  const eventNames = new Map(board.events.map((e) => [e.id, e.title]));
  for (const p of reading.pages) {
    for (const pt of chapters.get(p.id)?.points ?? []) {
      if (p.id === page?.id && pos !== undefined && pt.pos > pos) break;
      const id = pt.stamp.eventId;
      if (!id || pt.stamp.phase === "before") continue;
      // A shared clock can be known before the choice that makes this event reachable.
      if (board.uncertainEvents?.includes(id)) {
        uncertain.add(id);
        continue;
      }
      if (pt.warning) continue;
      const title = eventNames.get(id);
      if (title) events.set(id, title);
    }
    if (p.id === page?.id) break;
  }
  const notices = [...reading.warnings, ...state.issues].map((w) => {
    const d = docs.find((d) => w.startsWith(d.id + " · "));
    return d ? w.replace(d.id, d.title) : w;
  });
  const unresolved =
    !moments.length ||
    moments.some((p) => p.uncertain || (p.eventId && board.uncertainEvents?.includes(p.eventId))) ||
    reading.matches.length > 1;
  return (
    <aside className="rr-inspect">
      <strong>试读信息</strong>
      {notices.map((w) => (
        <p className="rr-alert" key={w}>
          {w}
        </p>
      ))}
      <h4>故事时间 · {pos === undefined ? "本篇末尾" : "点击位置"}</h4>
      {times?.size ? (
        [...times.values()].map(({ point }) => (
          <p key={point.name}>
            {point.name} · {point.warning ?? point.label}
          </p>
        ))
      ) : (
        <small>此处未指定时间</small>
      )}
      {page && <ReadFlags projectId={projectId} page={page} pos={pos} result={result} docs={docs} />}
      <h4>已作选择 · {path.length}</h4>
      {path.map(({ nodeId, optionId }, i) => {
        const n = nodes.find((n) => n.id === nodeId);
        return (
          <div className="rr-decision" key={nodeId}>
            <div>
              <small>{n?.title}</small>
              <b>{n?.options?.find((o) => o.id === optionId)?.label}</b>
            </div>
            {back && (
              <button onClick={() => back(i)} aria-label={"重选" + n?.title}>
                重选
              </button>
            )}
          </div>
        );
      })}
      {back && path.length > 0 && (
        <button className="rr-border" onClick={save}>
          <Save size={14} />
          另存为命名路线
        </button>
      )}
      <details open>
        <summary>已读事件 · {events.size}</summary>
        {uncertain.size > 0 && <small>还有 {uncertain.size} 个事件需等路线确定后核对。</small>}
        {[...events].map(([id, title]) => (
          <p key={id}>{title}</p>
        ))}
      </details>
      <details>
        <summary>关系、属性与知情</summary>
        {unresolved ? (
          <small>时间或路线还未确定，暂不推断状态。</small>
        ) : state.rows.length ? (
          state.rows.map((r) => <p key={r.fact.id}>{describe(r.fact, names)}</p>)
        ) : (
          <small>此处没有生效的资料。</small>
        )}
      </details>
    </aside>
  );
}

export default function ReadingRoom({
  projectId,
  board,
  docs,
  bodies,
  activeId,
  sources,
  styleClass,
  autoPage,
  close,
  edit: editOriginal,
  full,
  structure,
  saved,
  resumeTrial,
}: Props) {
  const story = board.branches ?? emptyStory;
  const [savedProgress, remember] = useState(() => resume(projectId));
  const [route, pick] = useState(() => {
    const doc = bodies.find((d) => d.id === activeId);
    const bound = doc && bodyTime(doc).routeId;
    return story.routes.find((r) => r.id === bound)?.id ?? story.routes[0]?.id ?? "";
  });
  const restore = resumeTrial && savedProgress;
  const [mode, setMode] = useState<Mode>(restore ? "trial" : story.routes.length ? "preview" : "start");
  const [startId, startAt] = useState(activeId);
  const [seed, seedWith] = useState(true);
  const [request, load] = useState<Request>({
    route,
    progress: restore || { page: activeId, trail: [], scroll: 0 },
    trial: !!restore,
  });
  const [loaded, setLoaded] = useState<{ result: ReadingResult; request: Request }>();
  const [current, select] = useState(activeId);
  const [info, inspect] = useState(false);
  const [pos, focus] = useState<number>();
  const [query, search] = useState("");
  const [toc, toggle] = useState(() => window.innerWidth > 920);
  const [error, fail] = useState("");
  const [notice, tell] = useState("");
  const [naming, nameRoute] = useState(false);
  const [name, rename] = useState("");
  const [saving, busy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const offset = useRef(0);
  const progress = useRef<Progress | undefined>(undefined);
  const wheelAt = useRef(0);
  const lastRevision = useRef(board.revision);
  const result = loaded?.request === request ? loaded.result : undefined;
  const reading = result?.reading;
  const trial = mode === "trial";
  const edit = (id: string) => editOriginal(id, trial);
  const pages = useMemo(() => reading?.pages.filter((p) => !p.prior) ?? [], [reading]);
  const page = pages.find((p) => p.id === current);
  const index = page ? pages.indexOf(page) : -1;
  const end = index === pages.length - 1;
  const prompt = end ? reading?.prompt : null;
  const problem = end ? reading?.problem : null;
  const q = query.trim().toLocaleLowerCase();
  const matches = q ? pages.filter((p) => (p.title + " " + p.text).toLocaleLowerCase().includes(q)) : pages;
  const routes = story.routes;
  function store(p: Progress) {
    progress.current = p;
    if (!saveProgress(projectId, p)) tell("本地空间不足，本次试读进度未保存。");
  }
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  function preview(id: string) {
    setMode("preview");
    pick(id);
    search("");
    nameRoute(false);
    load({ route: id, trial: false, progress: { page: current, trail: [], scroll: 0 } });
  }
  function start(p: Progress, rewind = false, answer = false) {
    search("");
    nameRoute(false);
    setMode("trial");
    load({ route: "", trial: true, progress: p, rewind, answer });
  }
  function setup() {
    setMode("start");
    nameRoute(false);
    remember(progress.current ?? resume(projectId));
    fail("");
    tell("");
  }
  function back(n: number) {
    if (!progress.current) return;
    start({ ...progress.current, trail: progress.current.trail.slice(0, n), scroll: 0 }, true);
  }
  function answer(optionId: string) {
    if (!prompt || !progress.current) return;
    start(
      { ...progress.current, trail: [...progress.current.trail, { nodeId: prompt.nodeId, optionId }] },
      false,
      true,
    );
  }
  useEffect(() => {
    if (lastRevision.current === board.revision) return;
    lastRevision.current = board.revision;
    if (mode === "trial" && progress.current) start(progress.current);
    if (mode === "preview")
      preview(story.routes.some((r) => r.id === route) ? route : (story.routes[0]?.id ?? ""));
  }, [board.revision]);
  useEffect(() => {
    if (mode === "start") return;
    let live = true;
    fail("");
    tell("");
    focus(undefined);
    const missingStart = request.progress.startId && !bodies.some((d) => d.id === request.progress.startId);
    const p = missingStart ? { ...request.progress, startId: undefined, seed: undefined } : request.progress;
    readRoute(projectId, request.route, request.trial ? p : undefined)
      .then((next) => {
        if (!live) return;
        const state = positionAfterRead(next, p, !!request.rewind);
        const visible = next.reading.pages.filter((p) => !p.prior);
        if (!request.trial && p.page && !visible.some((v) => v.id === p.page)) {
          const from = bodies.findIndex((d) => d.id === p.page);
          state.page =
            bodies.slice(Math.max(0, from)).find((d) => visible.some((v) => v.id === d.id))?.id ??
            visible.at(-1)?.id ??
            state.page;
        }
        const old = loaded?.result.reading.pages.find((v) => v.id === p.page);
        const nextIndex = visible.findIndex((v) => v.id === p.page);
        if (
          request.answer &&
          nextIndex >= 0 &&
          old?.content === visible[nextIndex].content &&
          visible[nextIndex + 1]
        ) {
          state.page = visible[nextIndex + 1].id;
          state.scroll = 0;
        }
        if (state.reset) tell("正文或选择已经变化，已回到需要重新确认的位置。");
        else if (missingStart) tell("原起始正文已移除，已从现有目录恢复试读。");
        if (request.trial)
          store({ startId: p.startId, page: state.page, trail: next.reading.trail, scroll: state.scroll });
        offset.current = state.reset || request.rewind ? Infinity : state.scroll;
        select(state.page);
        setLoaded({ result: next, request });
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [request, projectId, mode]);
  useLayoutEffect(() => {
    const el = paper.current;
    if (!el || !result) return;
    const restore = () => {
      el.scrollTop = offset.current === Infinity ? el.scrollHeight : offset.current;
    };
    restore();
    const frame = requestAnimationFrame(restore);
    wheelAt.current = Date.now();
    return () => cancelAnimationFrame(frame);
  }, [result, current, mode]);
  function go(i: number, atEnd = false) {
    const target = pages[i];
    if (!target) return;
    select(target.id);
    focus(undefined);
    offset.current = atEnd ? Infinity : 0;
    if (trial && progress.current) store({ ...progress.current, page: target.id, scroll: 0 });
    if (window.innerWidth < 800) toggle(false);
    if (target.id === current && paper.current)
      paper.current.scrollTop = atEnd ? paper.current.scrollHeight : 0;
  }
  function turn(dir: number) {
    const el = paper.current;
    if (!el || !autoPage || !dir || !page || Date.now() - wheelAt.current < 420) return;
    if (dir > 0 ? el.scrollHeight - el.scrollTop - el.clientHeight < 2 : el.scrollTop < 2)
      go(index + Math.sign(dir), dir < 0);
  }
  async function saveRoute() {
    if (!result || !name.trim() || saving) return;
    if (story.routes.some((r) => r.name === name.trim())) return tell("路线名称已经存在，请换一个名字。");
    busy(true);
    try {
      const item = { id: uid(), name: name.trim(), choices: result.run.choices };
      await timelineApi.save(projectId, board.revision, {
        type: "branches",
        story: { ...story, routes: [...routes, item] },
      });
      tell("已保存路线「" + item.name + "」。");
      pick(item.id);
      nameRoute(false);
      rename("");
      saved();
    } catch (e) {
      tell(String(e));
    } finally {
      busy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="memory-center reading-room"
      aria-label="路线阅读与互动试读"
      onCancel={close}
    >
      <header>
        <BookOpen size={18} />
        <strong>路线阅读</strong>
        <div className="reading-tabs">
          <button aria-pressed={mode === "preview"} onClick={() => preview(route)}>
            <Eye size={15} />
            路线预览
          </button>
          <button aria-pressed={mode !== "preview"} onClick={setup}>
            <Play size={14} />
            互动试读
          </button>
        </div>
        {mode === "preview" && (
          <select
            aria-label="预览范围"
            value={route}
            onChange={(e) => (e.target.value === "@all" ? full() : preview(e.target.value))}
          >
            <option value="@all">全部正文</option>
            {!route && <option value="">通用内容</option>}
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <span />
        {mode !== "start" && (
          <>
            <button
              aria-pressed={toc}
              onClick={() => {
                if ((dialog.current?.clientWidth ?? 0) <= 860) inspect(false);
                toggle(!toc);
              }}
            >
              <List size={16} />
              目录
            </button>
            <button
              aria-pressed={info}
              onClick={() => {
                if ((dialog.current?.clientWidth ?? 0) <= 860) toggle(false);
                inspect(!info);
              }}
            >
              <Info size={15} />
              试读信息
            </button>
          </>
        )}
        <button aria-label="关闭路线阅读" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {mode === "start" ? (
        <section className="rr-start">
          <span className="rr-symbol">
            <GitBranch size={24} />
          </span>
          <h2>从哪里开始试读？</h2>
          <p>遇到选择时暂停，选定后继续阅读。每个项目自动保留一份进度。</p>
          {savedProgress && (
            <button className="memory-primary" onClick={() => start(savedProgress)}>
              <Play size={16} />
              继续试读 · {bodies.find((d) => d.id === savedProgress.page)?.title || "上次位置"}
            </button>
          )}
          <button
            className={savedProgress ? "rr-border" : "memory-primary"}
            onClick={() => start({ page: "", scroll: 0, trail: [] })}
          >
            <RotateCcw size={15} />
            从头试读
          </button>
          <div className="rr-start-at">
            <b>从指定正文开始</b>
            <SearchSelect
              label="起始正文"
              options={bodies.map((d) => ({ id: d.id, label: d.title }))}
              change={startAt}
              value={startId}
              empty="选择正文"
            />
            {routes.length > 0 && (
              <label>
                前置选择
                <select
                  aria-label="前置选择"
                  value={seed ? route : ""}
                  onChange={(e) => {
                    seedWith(!!e.target.value);
                    if (e.target.value) pick(e.target.value);
                  }}
                >
                  <option value="">遇到时询问</option>
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      沿用 · {r.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="rr-border"
              disabled={!startId}
              onClick={() =>
                start({ page: startId, startId, scroll: 0, trail: [], seed: seed ? route : undefined })
              }
            >
              从此处试读 <ArrowRight size={14} />
            </button>
          </div>
          {savedProgress && <small>重新开始将替换上次试读进度。正文和已保存的路线不受影响。</small>}
        </section>
      ) : (
        <>
          {notice && (
            <div className="rr-banner" role="status">
              {notice}
              <button onClick={() => tell("")}>知道了</button>
            </div>
          )}
          {naming && (
            <form
              className="rr-banner"
              onSubmit={(e) => {
                e.preventDefault();
                void saveRoute();
              }}
            >
              <input
                aria-label="新路线名称"
                autoFocus
                maxLength={80}
                placeholder="输入路线名称"
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
              <button type="button" onClick={() => nameRoute(false)}>
                取消
              </button>
              <button className="memory-primary" disabled={!name.trim() || saving}>
                保存路线
              </button>
            </form>
          )}
          {error ? (
            <div className="rr-empty" role="alert">
              {error}
              <button className="rr-border" onClick={() => load({ ...request })}>
                重试
              </button>
              <button onClick={setup}>选择起点</button>
            </div>
          ) : !result || !reading ? (
            <div className="rr-empty" role="status">
              正在整理正文…
            </div>
          ) : (
            <div className="rr-layout">
              {toc && (
                <nav aria-label="可读正文">
                  <div className="rr-search">
                    <Search size={14} />
                    <input
                      aria-label="搜索可读正文"
                      placeholder="查找标题或内容"
                      type="search"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                  </div>
                  <small>
                    {trial ? "试读目录" : "正文目录"} · {matches.length} 篇
                  </small>
                  {matches.map((p) => {
                    const i = p.text.toLocaleLowerCase().indexOf(q);
                    return (
                      <button
                        key={p.id}
                        aria-current={p.id === current ? "page" : undefined}
                        onClick={() => go(pages.indexOf(p))}
                      >
                        <span>{p.title}</span>
                        {q && i >= 0 && <small>{p.text.slice(Math.max(i - 8, 0), i + q.length + 18)}</small>}
                      </button>
                    );
                  })}
                  {q && !matches.length && <small>未找到相关正文</small>}
                </nav>
              )}
              <div className="rr-center">
                <div className="rr-subbar">
                  {trial ? (
                    <button disabled={!reading.trail.length} onClick={() => back(reading.trail.length - 1)}>
                      <Undo2 size={14} />
                      上一个选择
                    </button>
                  ) : (
                    <small>{pages.length ? "按正文顺序阅读" : "路线预览"}</small>
                  )}
                  <span>{page ? index + 1 + " / " + pages.length : ""}</span>
                  {page ? (
                    <button onClick={() => edit(page.id)}>
                      <Pencil size={13} />
                      编辑原文
                    </button>
                  ) : (
                    <button onClick={structure}>剧情结构 ↗</button>
                  )}
                </div>
                <div
                  className="rr-paper"
                  tabIndex={0}
                  ref={paper}
                  onScroll={(e) => {
                    if (!trial || !progress.current || progress.current.page !== current) return;
                    store({ ...progress.current, scroll: e.currentTarget.scrollTop });
                  }}
                  onWheel={(e) => {
                    if (!e.ctrlKey && !e.altKey && !e.metaKey) turn(e.deltaY);
                  }}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && ["PageDown", "PageUp"].includes(e.key))
                      turn(e.key === "PageDown" ? 1 : -1);
                  }}
                >
                  <section className="rr-leaf" key={current}>
                    {page && (
                      <>
                        <h1>{page.title}</h1>
                        <ReadPage page={page} sources={sources} styleClass={styleClass} onSelect={focus} />
                      </>
                    )}
                    {prompt && (
                      <section className="rr-prompt" aria-live="polite">
                        <small>
                          <GitBranch size={14} />
                          {pages.some((p) => p.id === prompt.documentId) || !request.progress.startId
                            ? "请选择"
                            : "补充前置选择"}
                        </small>
                        <h3>{prompt.title}</h3>
                        <div>
                          {prompt.options.map((o) => (
                            <button className="rr-border" key={o.id} onClick={() => answer(o.id)}>
                              {o.label}
                              <ChevronRight size={15} />
                            </button>
                          ))}
                        </div>
                      </section>
                    )}
                    {problem && (
                      <div className="rr-issue" role="status">
                        <b>这段剧情需要核对</b>
                        <p>{problem.message}</p>
                        <button className="rr-border" onClick={() => edit(problem.documentId)}>
                          编辑原文 <ArrowUpRight size={14} />
                        </button>
                        <button onClick={structure}>查看剧情结构</button>
                      </div>
                    )}
                    {!prompt && !problem && end && (
                      <div className="rr-issue">
                        {!page ? (
                          <>
                            <b>这条路线还没有可读正文</b>
                            <p>检查正文的适用范围，或先为事件补写内容。</p>
                          </>
                        ) : trial ? (
                          <>
                            <b>
                              {!result.run.unanswered &&
                              result.run.order.some((id) =>
                                story.nodes.some((n) => n.id === id && n.kind === "ending"),
                              )
                                ? "已抵达结局"
                                : "已读到当前正文末尾"}
                            </b>
                            <p>
                              {result.run.unanswered
                                ? "还有 " +
                                  result.run.unanswered +
                                  " 个选择未作答。请检查后文是否写完，或在原文中插入对应的选择。"
                                : reading.trail.length
                                  ? "可以回到上一个选择，核对另一条路线。"
                                  : "可以回到原文继续写作。"}
                            </p>
                          </>
                        ) : (
                          <b>已读至末篇</b>
                        )}
                        {trial && reading.trail.length > 0 && (
                          <button className="rr-border" onClick={() => nameRoute(true)}>
                            保存为命名路线
                          </button>
                        )}
                        <button onClick={structure}>查看剧情结构 ↗</button>
                        {(!page || (trial && !!result.run.unanswered)) && (
                          <button onClick={() => edit(page?.id ?? activeId)}>编辑正文</button>
                        )}
                      </div>
                    )}
                  </section>
                </div>
                <footer>
                  <button disabled={index <= 0} onClick={() => go(index - 1)}>
                    <ChevronLeft size={16} />
                    上一篇
                  </button>
                  {reading.warnings.length > 0 ? (
                    <button className="rr-alert" onClick={() => inspect(true)}>
                      有 {reading.warnings.length} 项待核对
                    </button>
                  ) : trial ? (
                    <small>已选择 {reading.trail.length} 次</small>
                  ) : (
                    <small>{routes.find((r) => r.id === route)?.name}</small>
                  )}
                  {end && prompt ? (
                    <button
                      className="memory-primary"
                      onClick={() => {
                        if (paper.current) paper.current.scrollTop = paper.current.scrollHeight;
                      }}
                    >
                      前往选择 <ChevronRight size={14} />
                    </button>
                  ) : (
                    <button
                      className={end ? "" : "memory-primary"}
                      disabled={end}
                      onClick={() => go(index + 1)}
                    >
                      下一篇
                      <ChevronRight size={16} />
                    </button>
                  )}
                </footer>
              </div>
              {info && (
                <Inspection
                  projectId={projectId}
                  result={result}
                  page={page}
                  docs={docs}
                  pos={pos}
                  back={trial ? back : undefined}
                  save={() => nameRoute(true)}
                />
              )}
            </div>
          )}
        </>
      )}
    </dialog>
  );
}
