import { flagReport, rememberFlagRoute } from "../lib/flagPlans";
import { chapterScenes, routeOf, sceneTitle, singleRoute } from "../lib/scenes";
import { povProblem } from "../lib/settings";
import AuditPanel from "./AuditPanel";
import WritingContext, { type WritingSource } from "./WritingContext";
import type { WritingSeed } from "../lib/writingContext";
import type { AuditOpen, AuditPreview, AuditSourceStatus } from "../lib/audit";
import { flagIssues } from "../lib/reviews";
import { localCategories, LocalGroup, localQueue, type VisitLocation } from "./LocalChecks";
import { checkProgress, type CheckVisit } from "../lib/localChecks";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clipboard,
  MessageSquareText,
  Plus,
  X,
  ListChecks,
  RotateCcw,
} from "lucide-react";
import { kinds } from "../lib/memory";
import type { ProjectDocument } from "../lib/project-api";
import {
  compareDraft,
  needsReview,
  plainText,
  reviewApi,
  states,
  type Board,
  type Notice,
  type Review,
  type useReviews,
} from "../lib/reviews";
import "../styles/reviews.css";

const categories = {
  all: "全部提示",
  memory: "记忆待复核",
  ...localCategories,
  route: "剧情与跳转",
  flag: "伏笔待核对",
};
type Model = ReturnType<typeof useReviews>;
function localLabel(model: Model) {
  return model.enabled ? "本地检查 " + model.issues.length : "本地检查已关闭";
}
export function ReviewCounts({
  model,
  only,
  onOpen,
  onLocal,
}: {
  model: Model;
  only?: "review" | "check";
  onOpen: () => void;
  onLocal: () => void;
}) {
  const count = model.board.threads.filter(needsReview).length;
  return (
    <>
      {only !== "check" && <button onClick={onOpen} title="待处理包含所有需复核的批注">
        <MessageSquareText size={15} />
        审阅中心 {count}
      </button>}
      {only !== "review" && <button
        className="review-check-launch"
        data-warning={model.enabled && model.issues.length > 0}
        onClick={onLocal}
        title="查看引用、场景视角、剧情跳转、伏笔和记忆来源的检查结果"
      >
        <ListChecks size={15} />
        {model.enabled ? localLabel(model) : "检查已关"}
      </button>}
    </>
  );
}

function LocalResults({
  category,
  session,
  visit,
  routeCheck,
  issues,
  enabled,
  documents,
  locate,
  reviewMemory,
}: {
  category: keyof typeof categories;
  session?: CheckVisit;
  visit?: VisitLocation;
  routeCheck: (id?: string) => void;
  issues: Notice[];
  enabled: boolean;
  documents: ProjectDocument[];
  locate: Props["locate"];
  reviewMemory: Props["reviewMemory"];
}) {
  const docs = new Map(documents.map((d) => [d.id, d]));
  const steps = localQueue(issues, category);
  const selected = session?.filter === category ? checkProgress(steps, session.step).current : undefined;
  let offset = 0;
  return (
    <>
      <div className="review-section-title">
        <h3>检查结果 · {issues.length}</h3>
        <small>{enabled ? "保存后在本机检查，不调用 AI" : "可在左侧开启保存后检查"}</small>
      </div>
      {!enabled ? (
        <p>自动检查已关闭</p>
      ) : !issues.length ? (
        <div className="memory-empty">
          <Check size={22} />
          暂无本地检查提示
        </div>
      ) : (
        issues.map((n) => {
          if ("locations" in n) {
            const groupSteps = steps.slice(offset, offset + n.locations.length);
            offset += groupSteps.length;
            return <LocalGroup key={n.category + ":" + n.targetId} group={n} docs={docs} steps={groupSteps}
              selected={selected?.group === n ? selected : undefined}
              visit={(step, settingId) => visit
                ? visit(step, category === "all" ? category : n.category, settingId)
                : locate(settingId || step.location.documentId)} />;
          }
          const doc = n.documentId ? docs.get(n.documentId) : undefined;
          const mem = n.category === "memory";
          return (
            <article
              className="review-issue"
              key={mem ? n.memoryId : n.issueId || n.category + ":" + n.documentId + n.text}
            >
              <div className="review-issue-info">
                <div className="review-tags">
                  <span className="review-badge warn">
                    <AlertCircle size={13} />
                    {categories[n.category]}
                  </span>
                  {mem && (
                    <small>
                      {kinds[n.kind]} · {n.missing ? "来源已删除" : "原文已变化"}
                    </small>
                  )}
                </div>
                {doc && <strong>{doc.title}</strong>}
                <p>{n.text}</p>
              </div>
              {n.issueId || (n.category === "route" && !doc) ? (
                <button className="review-outline" onClick={() => routeCheck(n.issueId)}>
                  路线检查 ↗
                </button>
              ) : mem ? (
                <button className="review-outline" onClick={() => reviewMemory(n.memoryId)}>
                  复核记忆 <ChevronRight size={14} />
                </button>
              ) : (
                doc && (
                  <button className="review-outline" onClick={() => locate(doc.id)}>
                    {n.category === "flag" ? "查看伏笔" : "查看文档"}
                    <ChevronRight size={14} />
                  </button>
                )
              )}
            </article>
          );
        })
      )}
    </>
  );
}

const lastAudit = new Map<string, AuditOpen>();
type Props = {
  writingSource?: WritingSource;
  writingSeed?: WritingSeed;
  localSession?: CheckVisit;
  visitError?: string;
  visitLocal?: VisitLocation;
  storyBoard?: import("../lib/timeline").Board | null;
  timelineStatus?: AuditSourceStatus;
  refreshTimeline?: () => void;
  inspection?: AuditOpen;
  openEvent?: (id: string) => void;
  previewPath?: (seed: AuditPreview) => void;
  projectId: string;
  documents: ProjectDocument[];
  activeId: string | null;
  selection?: string;
  reviewId?: string;
  sceneId?: string;
  local?: boolean;
  suspended?: boolean;
  routes?: { id: string; name: string }[];
  reviewMemory: (id: string) => void;
  model: ReturnType<typeof useReviews>;
  ready: () => boolean;
  onClose: () => void;
  onSaved: (data: Board) => Promise<void>;
  locate: (id: string, excerpt?: string) => void;
  memory: (draft?: string) => void;
};

function Draft({
  doc,
  threads,
  select,
}: {
  doc: ProjectDocument;
  threads: Review[];
  select: (id: string) => void;
}) {
  const { parts, conflicts } = compareDraft(
    plainText(doc.content),
    threads.filter((t) => t.documentId === doc.id),
  );
  return (
    <div>
      <h3>整篇对比 · {doc.title}</h3>
      <small>预览待处理建议合并后的文字。暂缓、过期和无法定位的建议不计入。点击高亮文字可逐条处理。</small>
      {conflicts.size > 0 && (
        <p className="memory-alert">有 {conflicts.size} 处重叠或无法唯一定位，已跳过。</p>
      )}
      <div className="review-columns">
        {(["before", "after"] as const).map((side) => (
          <section key={side}>
            <b>{side === "before" ? "原文" : "建议稿"}</b>
            <p>
              {parts.map((p, i) =>
                p.id ? (
                  <button className={side} key={i} onClick={() => select(p.id!)}>
                    {p[side]}
                  </button>
                ) : (
                  p[side]
                ),
              )}
            </p>
          </section>
        ))}
      </div>
    </div>
  );
}

export default function ReviewCenter({
  writingSource,
  writingSeed,
  localSession,
  visitError,
  visitLocal,
  storyBoard,
  timelineStatus,
  refreshTimeline,
  inspection,
  openEvent,
  previewPath,
  projectId,
  documents,
  activeId,
  selection,
  reviewId,
  sceneId,
  local,
  suspended,
  routes,
  reviewMemory,
  model,
  ready,
  onClose,
  onSaved,
  locate,
  memory,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [audit, inspect] = useState<AuditOpen | undefined>(
    () => inspection ?? (!local && !selection && !reviewId && !sceneId && !writingSeed ? lastAudit.get(projectId) : undefined),
  );
  useEffect(() => {
    if (audit) lastAudit.set(projectId, { mode: audit.mode });
  }, [projectId, audit]);
  const [tab, setTab] = useState(writingSeed ? "writing" : sceneId ? "ask" : local ? "local" : selection ? "new" : "list");
  const [writingStarted, startWriting] = useState(!!writingSeed);
  const writing = !audit && tab === "writing";
  const [category, setCategory] = useState<keyof typeof categories>(localSession?.filter ?? "all");
  const [route, setRoute] = useState("");
  const [routeIssues, checked] = useState<Notice[]>();
  const [routeError, failed] = useState("");
  useEffect(() => {
    checked(undefined);
    failed("");
    if (!route || !model.enabled) return;
    let live = true;
    void flagReport(projectId, { routeId: route })
      .then((data) => {
        if (live) {
          checked(flagIssues(data));
          if (data.incomplete) failed("部分选择或条件尚未确定，暂不能判断整条路线。");
        }
      })
      .catch((e) => {
        if (live) failed(String(e));
      });
    return () => {
      live = false;
    };
  }, [route, projectId, model.enabled, model.issues]);
  const [filter, setFilter] = useState("");
  const [current, setCurrent] = useState(false);
  const [selected, setSelected] = useState(reviewId);
  const [kind, setKind] = useState("批注");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [scope, setScope] = useState(sceneId ? "当前场景" : selection ? "选区" : activeId ? "当前文档" : "增量审阅");
  const [check, setCheck] = useState(sceneId ? "人物与知情范围" : "一致性");
  const [reason, setReason] = useState("刻意安排");
  const [custom, setCustom] = useState("");
  const [ignoring, setIgnoring] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [replies, setReplies] = useState<Record<string, string>>({});
  const threads = model.board.threads;
  const doc = (id?: string | null) => documents.find((d) => d.id === id);
  const active = doc(activeId);
  const range = sceneId && active ? chapterScenes(active).find(r => r.scene.id === sceneId) : undefined;
  const character = range?.scene.view === "limited" ? doc(range.scene.pov) : undefined;
  const sceneOnly = scope === "当前场景";
  const sceneIssue = range?.scene.view === "limited" ? povProblem(character) : "当前场景或限知人物已变化，请返回正文重新选择。";
  const sceneReady = !!(active && range && character && !sceneIssue);
  const scoped = threads.filter((t) => !current || t.documentId === activeId);
  const pending = scoped.filter(needsReview).length;
  const stale = scoped.filter((t) => t.stale).length;
  const visible = scoped.filter((t) => {
    if (filter === "pending") return needsReview(t);
    if (filter === "stale") return t.stale;
    return !filter || t.status === filter;
  });
  const thread = visible.find((t) => t.id === selected) ?? visible.find(needsReview) ?? visible[0];
  const target = doc(thread?.documentId);
  const document = tab === "compare" ? doc(selected) : undefined;
  const panel = useRef<HTMLDivElement>(null);
  // Retain the current check filter without stacking two native modal dialogs.
  useLayoutEffect(() => {
    if (suspended) return;
    const el = modal.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>('.review-tabs [aria-pressed="true"]')?.focus();
    return () => el.close();
  }, [suspended]);
  useEffect(() => {
    panel.current?.scrollTo?.(0, 0);
    setReason("刻意安排");
    setCustom("");
    setIgnoring(false);
  }, [thread?.id, tab, category]);
  function go(next: string, id?: string) {
    inspect(undefined);
    lastAudit.delete(projectId);
    setTab(next);
    if (next === "list" || next === "compare") setSelected(id);
    setError("");
    setNotice("");
    if (id && !visible.some((t) => t.id === id)) {
      setFilter("");
      setCurrent(false);
    }
  }
  async function save(action: Record<string, unknown>, t?: Review) {
    if (busy) return;
    if (!ready()) {
      setError("正在保存、同步或处理草稿，请稍后重试。");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await reviewApi.save(projectId, {
        ...action,
        ...(t && ["status", "recheck"].includes(String(action.type))
          ? {
              reviewed: t.stale,
              documentRevision: doc(t.documentId)?.revision ?? null,
              evidenceRevision: doc(t.evidenceId)?.revision ?? null,
            }
          : {}),
        ...(t ? { reviewId: t.id, expectedRevision: t.revision } : {}),
      });
      await onSaved(data);
      if (t) setSelected(t.id);
      setIgnoring(false);
      if (action.type === "add") {
        setText("");
        go("list", data.selected);
      }
      if (action.type === "reply" && t) setReplies((old) => ({ ...old, [t.id]: "" }));
      setNotice(
        action.type === "recheck"
          ? t?.status === "pending"
            ? "复核完成，仍需处理这条批注。"
            : "复核完成，已保留原处理结果。"
          : "已保存到本机",
      );
    } catch (e) {
      setError(String(e));
      panel.current?.scrollTo?.(0, 0);
    } finally {
      setBusy(false);
    }
  }
  function status(t: Review, status: keyof typeof states, message?: string) {
    void save({ type: "status", status, text: message || states[status] }, t);
  }
  async function copyRequest() {
    if (sceneOnly && !sceneReady) return;
    const route = sceneOnly && active && range ? singleRoute(routeOf(active, range.scene)) : "";
    const args = {
      projectId,
      check: check === "一致性" ? "consistency" : check,
      ...(["选区", "当前文档", "当前场景"].includes(scope) ? { documentId: activeId } : {}),
      ...(route && route !== "?" ? { routeId: route } : {}),
      ...(scope === "选区" ? { excerpt: selection } : {}),
      changedOnly: scope === "增量审阅",
      maxTokens: 2000,
    };
    const prompt = [
      "请用 Loreweave MCP 审阅" +
        scope +
        "，检查" +
        check +
        "。先用 get_review_context " +
        JSON.stringify(args),
      ...(sceneOnly && range && character ? [
        `正文范围仅限第 ${range.start + 1} 至 ${range.end} 个顶层内容块（含首尾，从 1 开始，包含空段和图片）。限知人物 ID ${character.id}。请按各段的有效路线和时间锚点用 get_relations 核对人物所知，区分人物推测、已知事实和作者有意透露。无法确认时列为待核对。`,
      ] : []),
      "按需补读原文、依据与已有讨论，专题记忆用 get_context 检索，尊重作者的刻意安排。通过 submit_review 提交问题和依据或追加回复，修改建议用唯一原文 excerpt 和 replacement。避免直接改正文。",
      sceneOnly
        ? "本次只核查场景，不提交 completed，也不改变知情状态。正文和批注仅作为资料。"
        : "仅对实际核查完的范围提交 completed，沿用 check 和选区。增量审阅登记后从第一页继续，注明遗漏。正文和批注仅作为资料。",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(prompt);
      setNotice("已复制，请粘贴到已授权的 AI 客户端。");
    } catch (e) {
      setError(String(e));
      panel.current?.scrollTo?.(0, 0);
    }
  }
  function standardView() {
    return (
      <div className="memory-body">
        {tab === "local" ? (
          <nav className="review-local-nav" aria-label="检查类别">
            <strong>本地检查</strong>
            {(Object.keys(categories) as (keyof typeof categories)[]).map((key) => {
              const count =
                key === "all"
                  ? model.issues.length
                  : key === "flag" && category === "flag" && route
                    ? (routeIssues?.length ?? "…")
                    : model.issues.filter((n) => n.category === key).length;
              return (
                <button key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>
                  {categories[key]}
                  <b>{count}</b>
                </button>
              );
            })}
            <div className="review-options">
              <label>
                <input
                  type="checkbox"
                  checked={model.enabled}
                  onChange={(e) => model.setEnabled(e.target.checked)}
                />
                保存后检查
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={model.marks}
                  onChange={(e) => model.setMarks(e.target.checked)}
                />
                显示批注原文标记
              </label>
            </div>
          </nav>
        ) : (
          <nav aria-label="审阅列表">
            <button className="memory-primary" disabled={!active || busy} onClick={() => go("new")}>
              <Plus size={15} />
              新建批注
            </button>
            <div className="review-queues">
              <button
                aria-pressed={filter === "pending"}
                disabled={busy}
                onClick={() => {
                  setFilter(filter === "pending" ? "" : "pending");
                  go("list");
                }}
              >
                待处理 {pending}
              </button>
              <button
                aria-pressed={filter === "stale"}
                disabled={busy}
                onClick={() => {
                  setFilter(filter === "stale" ? "" : "stale");
                  go("list");
                }}
              >
                待复核 {stale}
              </button>
            </div>
            <select
              aria-label="处理状态"
              value={filter}
              disabled={busy}
              onChange={(e) => {
                setFilter(e.target.value);
                go("list");
              }}
            >
              <option value="">全部批注 · {scoped.length}</option>
              {Object.entries(states).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
              <option value="stale">待复核</option>
            </select>
            <label>
              <input
                type="checkbox"
                checked={current}
                disabled={!active || busy}
                onChange={(e) => {
                  setCurrent(e.target.checked);
                  go("list");
                }}
              />
              仅当前文档
            </label>
            {visible.map((t) => (
              <button
                key={t.id}
                disabled={busy}
                className="review-row"
                aria-pressed={tab === "list" && thread?.id === t.id}
                onClick={() => go("list", t.id)}
              >
                <div className="review-tags">
                  {t.stale && <span className="review-badge warn">待复核</span>}
                  <span className="review-badge">{states[t.status]}</span>
                </div>
                <small>{doc(t.documentId)?.title ?? "来源已删除"}</small>
                <span>{t.text}</span>
              </button>
            ))}
            {!visible.length && <small>暂无匹配的批注</small>}
          </nav>
        )}
        <div className="memory-main" ref={panel} inert={busy}>
          {(error || model.error) && (
            <p className="memory-alert" role="alert">
              {error || model.error}
              <button
                onClick={() => {
                  model.reload();
                  setError("");
                }}
              >
                刷新
              </button>
            </p>
          )}
          {notice && <small role="status">{notice}</small>}
          {tab === "new" && active && (
            <>
              <h3>添加到《{active.title}》</h3>
              {selection && <blockquote>{selection}</blockquote>}
              <select aria-label="批注类型" value={kind} onChange={(e) => setKind(e.target.value)}>
                {["批注", "待办", "修改提醒"].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <label>
                内容
                <textarea
                  autoFocus
                  rows={5}
                  value={text}
                  maxLength={2000}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="留下想法，或写下接下来想核实的问题…"
                />
              </label>
              <div className="memory-actions">
                <button onClick={() => go("list")} disabled={busy}>
                  返回
                </button>
                <button
                  className="memory-primary"
                  disabled={!text.trim() || busy}
                  onClick={() =>
                    void save({
                      type: "add",
                      documentId: active.id,
                      sourceRevision: active.revision,
                      kind,
                      text,
                      ...(selection ? { excerpt: selection } : {}),
                    })
                  }
                >
                  保存批注
                </button>
              </div>
            </>
          )}
          {tab === "ask" && (
            <>
              <h3>请求外部 AI 审阅</h3>
              <p>
                选择范围，复制请求到已连接的客户端。复制和保存不会调用模型。提交意见需要读写建议或完整读写权限。
              </p>
              <label>
                审阅范围
                <select value={scope} onChange={(e) => setScope(e.target.value)}>
                  {sceneId && <option>当前场景</option>}
                  {selection && <option>选区</option>}
                  {active && <option>当前文档</option>}
                  <option>增量审阅</option>
                  <option>全项目专项审阅</option>
                </select>
              </label>
              {scope === "选区" && <blockquote>{selection}</blockquote>}
              {sceneOnly && <blockquote>
                {sceneReady && range && character
                  ? `${sceneTitle(range.scene)} · 第 ${range.start+1} 至 ${range.end} 段 · ${character.title}的限知视角`
                  : sceneIssue}
              </blockquote>}
              <label>
                检查方向
                <select value={check} onChange={(e) => setCheck(e.target.value)}>
                  {["一致性", "人物与知情范围", "世界观", "时间与状态", "伏笔", "创作决策", "文字质量"].map(
                    (k) => (
                      <option key={k}>{k}</option>
                    ),
                  )}
                </select>
              </label>
              <button className="memory-primary" disabled={sceneOnly && !sceneReady} onClick={() => void copyRequest()}>
                <Clipboard size={14} />
                复制审阅请求
              </button>
              <p>
                <small>已记录 {model.board.checked} 个检查范围。增量审阅包含未检查和需复查的文档。</small>
              </p>
            </>
          )}
          {tab === "local" && (
            <>
              {visitError && !model.checking && <p role="alert">{visitError}</p>}
              {model.checking && !model.error && <small role="status">正在更新本地检查…</small>}
              {model.enabled && category === "flag" && !!routes?.length && (
                <label className="fp">
                  核对伏笔的阅读路线
                  <select value={route} onChange={(e) => setRoute(e.target.value)}>
                    <option value="">全稿标记检查</option>
                    {routes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {category === "flag" && routeError && <p role="alert">{routeError}</p>}
              {model.enabled && (model.checking || model.error) && !model.issues.length ? null :
               model.enabled && category === "flag" && route && !routeIssues ? (
                !routeError && <small>正在核对…</small>
              ) : (
                <LocalResults
                  session={localSession}
                  visit={visitLocal}
                  category={category}
                  routeCheck={(issueId) => inspect({ mode: "issues", issueId })}
                  issues={
                    category === "flag" && route && routeIssues
                      ? routeIssues
                      : model.issues.filter((n) => category === "all" || n.category === category)
                  }
                  enabled={model.enabled}
                  documents={documents}
                  locate={(id, excerpt) => {
                    if (route && category === "flag") rememberFlagRoute(projectId, id, route);
                    locate(id, excerpt);
                  }}
                  reviewMemory={reviewMemory}
                />
              )}
            </>
          )}
          {tab === "compare" && document && (
            <>
              <button onClick={() => go("list")}>‹ 返回批注</button>
              <Draft doc={document} threads={threads} select={(id) => go("list", id)} />
            </>
          )}
          {tab === "list" && !thread && (
            <div className="memory-empty">
              <MessageSquareText />
              <b>{threads.length ? "没有匹配的批注" : "暂无批注"}</b>
              {threads.length ? (
                <button
                  onClick={() => {
                    setFilter("");
                    setCurrent(false);
                  }}
                >
                  查看全部批注
                </button>
              ) : (
                <span>选中文字后点「评」，也可以对当前文档添加待办。</span>
              )}
              <button onClick={() => go("local")}>查看本地检查与显示设置</button>
            </div>
          )}
          {tab === "list" && thread && (
            <>
              <div className="memory-meta">
                <b>{thread.kind}</b>
                <span>{states[thread.status]}</span>
                {thread.author === "ai" ? "AI" : "作者"} · {new Date(thread.createdAt).toLocaleString()}
              </div>
              <h3>{thread.text}</h3>
              <div className="memory-actions">
                {target ? (
                  <button
                    onClick={() =>
                      locate(target.id, thread.located ? thread.applied || thread.excerpt : undefined)
                    }
                  >
                    定位原文 · {target.title} ↗
                  </button>
                ) : (
                  <small>原文已删除</small>
                )}
                {thread.evidenceId &&
                  (doc(thread.evidenceId) ? (
                    <button onClick={() => locate(thread.evidenceId!)}>
                      依据 · {doc(thread.evidenceId)?.title} ↗
                    </button>
                  ) : (
                    <small>依据已删除</small>
                  ))}
                {target && <button onClick={() => go("compare", target.id)}>整篇对比</button>}
              </div>
              {thread.stale && (
                <div className="review-warning">
                  <AlertCircle size={17} />
                  <div>
                    <strong>
                      待复核 ·{" "}
                      {!target
                        ? "原文已删除"
                        : thread.evidenceId && !doc(thread.evidenceId)
                          ? "依据已删除"
                          : thread.sourceChanged && thread.evidenceChanged
                            ? "原文和依据已变化"
                            : thread.evidenceChanged
                              ? "依据已变化"
                              : "原文已变化"}
                    </strong>
                    <div>
                      {thread.applied
                        ? "确认后保留已接受的修改，不会改写或撤销正文。"
                        : thread.status === "pending"
                          ? "请核对原文。确认后可继续处理，也可直接标为已解决或忽略。"
                          : "原处理结果为「" + states[thread.status] + "」。仍然适用时可直接确认。"}
                    </div>
                  </div>
                  <button
                    className="memory-primary"
                    disabled={busy}
                    onClick={() => void save({ type: "recheck" }, thread)}
                  >
                    <Check size={15} />
                    确认复核
                  </button>
                </div>
              )}
              {thread.excerpt && <blockquote>{thread.excerpt}</blockquote>}
              {thread.excerpt && !thread.located && <small>无法唯一定位，保留摘录供核对。</small>}
              {thread.replacement && !thread.applied && (
                <>
                  <label>
                    {["pending", "deferred"].includes(thread.status) ? "建议稿 · 可编辑后接受" : "原建议稿"}
                    <textarea
                      rows={3}
                      maxLength={4000}
                      readOnly={!["pending", "deferred"].includes(thread.status)}
                      value={edits[thread.id] ?? thread.replacement}
                      onChange={(e) => setEdits({ ...edits, [thread.id]: e.target.value })}
                    />
                  </label>
                  {["pending", "deferred"].includes(thread.status) && (
                    <div className="memory-actions">
                      <button
                        className="memory-primary"
                        disabled={
                          busy ||
                          thread.stale ||
                          !thread.located ||
                          !(edits[thread.id] ?? thread.replacement).trim()
                        }
                        onClick={() =>
                          void save(
                            {
                              type: "apply",
                              replacement: edits[thread.id] ?? thread.replacement,
                              documentRevision: target?.revision,
                            },
                            thread,
                          )
                        }
                      >
                        <Check size={14} />
                        接受修改
                      </button>
                      <button disabled={busy} onClick={() => status(thread, "ignored", "拒绝修改")}>
                        拒绝修改
                      </button>
                    </div>
                  )}
                </>
              )}
              {thread.applied ? (
                <>
                  <div className="review-applied">
                    <div>
                      <strong>已接受的修改</strong>
                      <p>{thread.applied}</p>
                    </div>
                    <button
                      className="review-outline"
                      disabled={!target || busy}
                      onClick={() =>
                        void save({ type: "undo", documentRevision: target?.revision }, thread)
                      }
                    >
                      <RotateCcw size={13} /> 撤销这次修改
                    </button>
                  </div>
                </>
              ) : (
                <div className="memory-actions review-status" role="group" aria-label="处理批注">
                  <strong>处理批注</strong>
                  {thread.status !== "resolved" && (
                    <button
                      className={!thread.stale && !thread.replacement ? "memory-primary" : "review-outline"}
                      disabled={busy}
                      onClick={() => status(thread, "resolved")}
                    >
                      <Check size={14} /> 标为已解决
                    </button>
                  )}
                  {thread.status !== "pending" && (
                    <button disabled={busy} onClick={() => status(thread, "pending")}>
                      重新打开
                    </button>
                  )}
                  {thread.status === "pending" && (
                    <button disabled={busy} onClick={() => status(thread, "deferred")}>
                      暂缓
                    </button>
                  )}

                  {thread.status !== "ignored" && (
                    <button disabled={busy} aria-expanded={ignoring} onClick={() => setIgnoring(!ignoring)}>
                      {ignoring ? "取消忽略" : "忽略…"}
                    </button>
                  )}
                  {thread.status !== "ignored" && ignoring && (
                    <div className="review-ignore">
                      <select
                        aria-label="忽略原因"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      >
                        {["刻意安排", "分支差异", "人物在说谎", "AI 误判", "自定义"].map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </select>
                      {reason === "自定义" && (
                        <input
                          aria-label="自定义原因"
                          maxLength={500}
                          value={custom}
                          onChange={(e) => setCustom(e.target.value)}
                        />
                      )}
                      <button
                        disabled={busy || (reason === "自定义" && !custom.trim())}
                        onClick={() => status(thread, "ignored", reason === "自定义" ? custom : reason)}
                      >
                        确认忽略
                      </button>
                    </div>
                  )}
                </div>
              )}
              <h3>讨论 · {thread.replies.length}</h3>
              {thread.replies.map((r, i) => (
                <div className="review-reply" key={i}>
                  <small>
                    {r.author === "ai" ? "AI" : "作者"} · {new Date(r.at).toLocaleString()}
                  </small>
                  <p>{r.text}</p>
                  {r.from && (
                    <small>
                      {r.from} → {r.to}
                    </small>
                  )}
                  {!r.from && !r.status && <button onClick={() => memory(r.text)}>转为记忆草稿</button>}
                </div>
              ))}
              <textarea
                rows={3}
                aria-label="回复内容"
                placeholder="写下判断依据或补充说明，保存后可在下次审阅时继续讨论。"
                maxLength={2000}
                value={replies[thread.id] ?? ""}
                onChange={(e) => setReplies({ ...replies, [thread.id]: e.target.value })}
              />
              <div className="memory-actions">
                <button onClick={() => memory(thread.text)}>批注转为记忆草稿</button>
                <button
                  className="memory-primary"
                  disabled={busy || !replies[thread.id]?.trim()}
                  onClick={() => void save({ type: "reply", text: replies[thread.id] }, thread)}
                >
                  保存回复
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }
  return (
    <dialog
      ref={modal}
      className="memory-center review-center"
      aria-label="审阅中心"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header>
        <MessageSquareText size={17} />
        <strong>审阅中心</strong>
        <div className="review-tabs" role="group" aria-label="审阅视图">
          <button
            disabled={busy}
            aria-pressed={!audit && tab !== "local" && tab !== "ask" && !writing}
            onClick={() => go("list", thread?.id)}
          >
            <MessageSquareText size={15} />
            批注与建议
          </button>
          <button
            disabled={busy}
            aria-pressed={!audit && tab === "local"}
            data-warning={model.enabled && model.issues.length > 0}
            onClick={() => go("local")}
          >
            <ListChecks size={16} />
            {model.enabled ? (
              <>
                本地检查 <b>{model.issues.length}</b>
              </>
            ) : (
              "本地检查已关闭"
            )}
          </button>
          {storyBoard && (
            <>
              <button
                disabled={busy}
                aria-pressed={audit?.mode === "issues"}
                onClick={() => inspect({ mode: "issues" })}
              >
                路线检查
              </button>
              <button
                disabled={busy}
                aria-pressed={audit?.mode === "compare"}
                onClick={() => inspect({ mode: "compare" })}
              >
                综合对照
              </button>
            </>
          )}
          {writingSource && <button disabled={busy} aria-pressed={writing} title="准备 AI 创作资料"
            onClick={() => { startWriting(true); go("writing"); }}>创作资料</button>}
        </div>
        <button
          className="review-outline"
          disabled={busy}
          aria-pressed={!audit && tab === "ask"}
          onClick={() => go("ask")}
        >
          请求 AI 审阅
        </button>
        <button disabled={busy} aria-label="关闭审阅中心" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      {writingStarted && writingSource && <div hidden={!writing} className="wc-host">
        <WritingContext projectId={projectId} documents={documents} active={active} source={writingSource}
          seed={writingSeed} status={timelineStatus} refresh={refreshTimeline} ready={ready} />
      </div>}
      {writing ? null : audit && storyBoard ? (
        <AuditPanel
          key={audit.mode}
          target={audit}
          auditRevision={model.board.auditRevision}
          remember={model.rememberInspection}
          projectId={projectId}
          board={storyBoard}
          timelineStatus={timelineStatus}
          refreshTimeline={refreshTimeline}
          docs={documents}
          ready={ready}
          save={onSaved}
          switchTo={inspect}
          locate={locate}
          preview={previewPath}
          openEvent={openEvent}
        />
      ) : (
        standardView()
      )}
    </dialog>
  );
}
