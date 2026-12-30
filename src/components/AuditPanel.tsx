import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Filter, GitBranch, RefreshCw, Search, X } from "lucide-react";
import {
  auditKey,
  type AuditOpen,
  type AuditPreview,
  type AuditSourceStatus,
  type View,
  initialView,
  inspect,
  matrix,
  grouped,
  flagStatus,
  decisions,
  ruleText,
  kinds,
  type Search as PathResult,
  type Inspection,
  type Lane,
  type Issue,
  type Cell,
  mergeEvent,
} from "../lib/audit";
import { type Board, lineEvents } from "../lib/timeline";
import { emptyStory } from "../lib/branches";
import { labels, phaseText, type Phase } from "../lib/relations";
import { reviewApi, type Board as Reviews } from "../lib/reviews";
import type { ProjectDocument } from "../lib/project-api";
import { markers, readPlans, rememberFlagRoute } from "../lib/flagPlans";
import KeyStoryCheck from "./KeyStoryCheck";
import "../styles/audit.css";

type Props = {
  refreshTimeline?: () => void;
  timelineStatus?: AuditSourceStatus;
  auditRevision?: string;
  remember?: (data: { key: string; result: Inspection }) => void;
  projectId: string;
  board: Board;
  docs: ProjectDocument[];
  target: AuditOpen;
  ready: () => boolean;
  save: (data: Reviews) => Promise<void>;
  locate: (id: string, q?: string) => void;
  openEvent?: (id: string) => void;
  preview?: (seed: AuditPreview) => void;
  switchTo: (target: AuditOpen) => void;
};
const cache = new Map<string, Inspection>();
const memory = new Map<string, View>();
const trails = new Map<string, View[]>();
const issueMemory = new Map<string, { group: string; route: string; index: string; scroll: number }>();
const titles = {
  time: "时间锚点",
  jump: "试读跳转",
  condition: "剧情条件",
  choice: "剧情选择",
  flag: "伏笔",
  requirement: "事件要求",
  coverage: "覆盖情况",
};
const statuses = {
  found: "找到可达路线",
  unreachable: "确定不可达",
  unknown: "条件未定",
  limited: "尚未查完",
  uncovered: "尚未覆盖",
};
const blank = { group: "open", route: "", index: "", scroll: 0 };
const incompleteLabel = (lane: Lane) =>
  lane.endingUncertain && !lane.readingIncomplete ? "结局条件未定" : "未查完";
export default function AuditPanel({
  refreshTimeline,
  timelineStatus,
  auditRevision,
  remember,
  board: b,
  docs,
  projectId: pid,
  target,
  save,
  ready,
  locate,
  openEvent,
  preview,
  switchTo,
}: Props) {
  const s = b.branches ?? emptyStory;
  const comparing = target.mode === "compare";
  const names = useMemo(() => labels(b, docs), [b, docs]);
  const routes = s.routes.length ? s.routes : [{ id: "", name: "当前作品", choices: {} }];
  const routeName = (rid: string) => routes.find((r) => r.id === rid)?.name || "当前作品";
  const byId = (id?: string) => b.events.find((e) => e.id === id);
  const pivot = target.eventId || (target.nodeId ? mergeEvent(s, target.nodeId) : undefined);
  const [view, display] = useState<View>(() => {
    const v = { ...initialView, ...memory.get(pid) };
    v.routes = v.routes.filter((id) => s.routes.some((r) => r.id === id));
    if (target.focus) {
      v.event = pivot || "";
      v.line = byId(pivot)?.timelineId || "";
      v.phase = "before";
      v.row = "";
      v.kind = "";
      v.setting = "";
      v.plot = "";
      v.top = v.left = 0;
      v.filter = "diff";
      v.routes = [];
    }
    if (!byId(v.event)) v.event = "";
    if (!b.clocks.some((t) => t.id === v.line)) v.line = byId(v.event)?.timelineId || b.clocks[0]?.id || "";
    if (!docs.some((d) => d.id === v.setting)) v.setting = "";
    if (!b.plots?.some((p) => p.id === v.plot)) v.plot = "";
    return v;
  });
  const [queue, filter] = useState(() => {
    const old = issueMemory.get(pid);
    return target.issueId
      ? { ...blank, index: target.issueId }
      : !comparing && target.focus
        ? { ...blank, group: "coverage" }
        : old?.group === "keyStory" ? old
        : { ...blank, ...old, route: s.routes.some((r) => r.id === old?.route) ? old!.route : "" };
  });
  const key = useMemo(
    () => auditKey(pid, b.revision, auditRevision, docs),
    [pid, b.revision, auditRevision, docs],
  );
  const [report, setReport] = useState<Inspection>();
  const [loading, load] = useState(true);
  const [busy, wait] = useState(false);
  const [revision, refresh] = useState(0);
  const hasStories = queue.group === "keyStory" || !!s.routes.length || b.events.some(e => e.progress !== "discarded" && e.requirement);
  const keyStory = !comparing && queue.group === "keyStory" && hasStories;
  const [error, fail] = useState("");
  const [message, notify] = useState("");
  const [showRoutes, pick] = useState(false);
  const [drafts, writeDraft] = useState<Record<string, string>>({});
  const explain = () => writeDraft({});
  const [ending, checkEnding] = useState(false);
  const [back, history] = useState<View[]>(() => (target.focus ? [] : (trails.get(pid) ?? [])));
  useEffect(() => {
    if (comparing) trails.set(pid, back);
  }, [pid, back, comparing]);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [search, found] = useState<PathResult>();
  const [allNodes, showCovered] = useState(false);
  const flow = useRef<HTMLDivElement>(null);
  const [searching, seeking] = useState(false);
  const [limit, bound] = useState(512);
  const [goal, aim] = useState<{ nodeId?: string; eventId?: string }>({});
  const node = (id?: string) => s.nodes.find((n) => n.id === id);
  const title = (id?: string) => byId(node(id)?.eventId)?.title || node(id)?.title;
  const update = (patch: Partial<View>) => display((v) => ({ ...v, ...patch }));
  const restrict = (patch: Partial<typeof queue>) => filter((v) => ({ ...v, scroll: 0, ...patch }));
  const params = JSON.stringify(
    comparing
      ? {
          inspection: "compare",
          timelineId: view.line || undefined,
          eventId: view.event || undefined,
          phase: view.phase,
          compareRoutes: view.routes.length ? view.routes : undefined,
        }
      : { inspection: "issues", checkEnding: ending },
  );
  useEffect(() => {
    if (comparing) memory.set(pid, view);
    else issueMemory.set(pid, queue);
  }, [pid, view, queue, comparing]);
  useEffect(() => {
    if (keyStory) return;
    let active = true;
    load(true);
    fail("");
    const scope = key + params;
    const cached = cache.get(scope);
    const query = cached ? Promise.resolve(cached) : inspect(pid, JSON.parse(params));
    query
      .then((result) => {
        if (active) {
          if (cache.size >= 12) cache.delete(cache.keys().next().value!);
          cache.set(scope, result);
          setReport(result);
          if (!comparing && !ending) remember?.({ key, result });
        }
      })
      .catch((e) => {
        if (active) {
          fail(String(e));
          setReport(undefined);
        }
      })
      .finally(() => {
        if (active) load(false);
      });
    return () => {
      active = false;
    };
  }, [key, params, revision, remember, keyStory]);
  useEffect(() => {
    if (!loading && scroll.current) {
      scroll.current.scrollLeft = view.left;
      scroll.current.scrollTop = view.top;
    }
    if (!loading && list.current) list.current.scrollTop = queue.scroll;
  }, [report, loading]);
  async function explore(nodeId?: string, eventId?: string) {
    if (!ready() || searching) return;
    if (flow.current) flow.current.scrollTop = 0;
    fail("");
    found(undefined);
    aim({ nodeId, eventId });
    seeking(true);
    try {
      found(
        await inspect<PathResult>(pid, {
          inspection: "search",
          findNodeId: nodeId,
          findEventId: eventId,
          maxPaths: limit,
        }),
      );
    } catch (e) {
      fail(String(e));
    } finally {
      seeking(false);
    }
  }
  useEffect(() => {
    if (!comparing && target.focus && (target.nodeId || target.eventId))
      void explore(target.nodeId, target.eventId);
  }, [target]);
  async function record(action: Record<string, unknown>) {
    if (!ready()) {
      fail("请等待文档同步完成");
      return;
    }
    wait(true);
    fail("");
    notify("");
    try {
      await save(await reviewApi.save(pid, action));
      cache.clear();
      refresh((v) => v + 1);
      explain();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  const total = report?.items ?? [];
  const problems = grouped(
    total.filter((i) => i.level !== "info" && (!queue.route || i.routeId === queue.route)),
  ).sort((a, b) => Number(b[0].level === "error") - Number(a[0].level === "error"));
  const missing = total.filter((i) => i.level === "info");
  const uncoveredIds = new Set(missing.map((i) => i.nodeId));
  const groups = problems
    .map((group) =>
      group.filter((i) =>
        queue.group === "done" ? i.decision : queue.group === "open" ? !i.decision : true,
      ),
    )
    .filter((g) => g.length);
  const chosen = groups.find((g) => g[0].issueId === queue.index) ?? groups[0];
  const sourceLink = (documentId: string, tokenId?: string, eventId?: string) => {
    const doc = docs.find((d) => d.id === documentId);
    const text = tokenId && doc ? markers([doc]).find((m) => m.tokenId === tokenId)?.excerpt : undefined;
    const q =
      text
        ?.split("⚑")
        .map((v) => v.trim())
        .sort((a, b) => b.length - a.length)[0] ||
      byId(eventId)?.sources.find((v) => v.documentId === documentId && v.role === "primary")?.excerpt ||
      byId(eventId)?.sources.find((v) => v.documentId === documentId)?.excerpt;
    locate(documentId, q || undefined);
  };
  const routeLink = (id: string, flagId?: string) => {
    if (flagId) rememberFlagRoute(pid, flagId, id);
    if (flagId) locate(flagId);
  };
  function leave(rid: string, id?: string, key?: string) {
    const doc = docs.find((d) => d.id === id);
    if (!doc) return null;
    const plan = readPlans(doc.content).find((p) => p.phase === "setup" && p.id === key);
    if (!plan) return null;
    const saved = plan.leaves?.find((l) => l.routeId === (rid || "*"));

    const toggle = (routeId: string, remove: boolean) =>
      void record({
        type: "flagLeave",
        routeId,
        flagId: id,
        key,
        remove,
        documentRevision: doc.revision,
        reason: "作者有意留白",
      });
    const every = plan.leaves?.some((l) => l.routeId === "*");
    return (
      <>
        {!every && (
          <button className="au-outline" disabled={busy} onClick={() => toggle(rid || "*", !!saved)}>
            {saved ? "撤销留白" : rid ? "仅此路线留白" : "标记有意留白"}
          </button>
        )}
        {rid && (every || !plan.leaves?.length) && (
          <button disabled={busy} onClick={() => toggle("*", !!every)}>
            {every ? "撤销全部路线留白" : "全部路线留白"}
          </button>
        )}
      </>
    );
  }
  const actions = (i: Issue) => (
    <div className="au-actions">
      {i.actual?.map((v) => (
        <small key={v.id}>
          实际 · {v.needsReview ? "待核对" : v.value} {v.level}（{byId(v.eventId)?.title || "初始资料"}）
        </small>
      ))}
      {i.stale && <strong>依据已变化，请重新核对</strong>}
      {i.decision && (comparing || i.reason) && (
        <small>
          {comparing && decisions[i.decision]} {i.reason}
        </small>
      )}
      {i.documentId && names.has(i.documentId) && (
        <button className="au-outline" onClick={() => sourceLink(i.documentId!, i.tokenId, i.eventId)}>
          定位原文 ↗
        </button>
      )}
      {i.documentIds && i.documentIds.length > 1 && (
        <details>
          <summary>关联原文 · {i.documentIds.length}</summary>
          {i.documentIds
            .filter((id) => names.has(id))
            .map((id) => (
              <button key={id} onClick={() => sourceLink(id, undefined, i.eventId)}>
                {names.get(id)}
                {id === i.documentId ? "（主要定位）" : ""} ↗
              </button>
            ))}
        </details>
      )}
      {i.eventId && byId(i.eventId) && (
        <button className="au-outline" onClick={() => openEvent?.(i.eventId!)}>
          查看事件 ↗
        </button>
      )}
      {i.nodeId && (
        <button
          className="au-outline"
          onClick={() =>
            preview?.({ choices: routes.find((r) => r.id === i.routeId)?.choices ?? {}, nodeId: i.nodeId })
          }
        >
          路线预演 ↗
        </button>
      )}
      {i.flagId && <button onClick={() => routeLink(i.routeId, i.flagId)}>伏笔计划 ↗</button>}
      {i.flagId && !report?.incomplete.includes(i.routeId) && leave(i.routeId, i.flagId, i.key)}
      {!comparing && (i.flagId || i.eventId) && (
        <button
          className="au-outline"
          onClick={() => switchTo({ mode: "compare", eventId: i.eventId, focus: true })}
        >
          综合对照
        </button>
      )}
      {(!i.decision || i.decision === "deferred") && (
        <input
          aria-label="处理说明"
          placeholder="处理说明（可选）"
          value={drafts[i.issueId + i.routeId] || ""}
          maxLength={500}
          onChange={(e) => writeDraft({ ...drafts, [i.issueId + i.routeId]: e.target.value })}
        />
      )}
      {(i.decision ? ["reopen"] : ["deferred", "intentional", "ignored"]).map((d) => (
        <button
          className="au-outline"
          key={d}
          disabled={busy}
          onClick={() =>
            void record({
              type: "audit",
              routeId: i.routeId,
              issueId: i.issueId,
              fingerprint: i.fingerprint,
              decision: d,
              reason: drafts[i.issueId + i.routeId] || "",
            })
          }
        >
          {d === "reopen" ? "重新打开" : d === "deferred" ? "暂缓" : d === "ignored" ? "忽略" : "刻意安排"}
        </button>
      ))}
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(
              "请用 Loreweave MCP 的 get_review_context 核对问题 " +
                JSON.stringify({
                  projectId: pid,
                  inspection: "issues",
                  issueId: i.issueId,
                  routeId: i.routeId || undefined,
                  checkEnding: ending || undefined,
                }) +
                "，只读相关依据，区分有意差异与实际矛盾。需要时用 submit_review 关联同一问题和路线提交建议。",
            );
            notify("已复制审阅请求，未调用 AI");
          } catch (e) {
            fail(String(e));
          }
        }}
      >
        复制 AI 审阅请求
      </button>
    </div>
  );
  const pathPanel = (
    <>
      <div className="au-actions">
        <b>剧情可达性</b>
        <select aria-label="深入检查上限" value={limit} onChange={(e) => bound(Number(e.target.value))}>
          {[128, 512, 2048, 4096].map((n) => (
            <option key={n} value={n}>
              最多 {n} 条路径
            </option>
          ))}
        </select>
        {searching ? (
          <button
            className="au-outline"
            onClick={() => void inspect(pid, { inspection: "cancel" }).catch((e) => fail(String(e)))}
          >
            停止检查
          </button>
        ) : (
          <button className="memory-primary" onClick={() => void explore()}>
            <Search size={14} />
            深入检查
          </button>
        )}
      </div>
      {searching && <small>正在枚举可达的选择组合…</small>}
      {search && (
        <div className="au-box">
          <b>
            {title(goal.nodeId) || byId(goal.eventId)?.title}{" "}
            {search.cancelled
              ? "已取消"
              : search.status
                ? statuses[search.status]
                : search.truncated
                  ? "达到上限，尚未查完"
                  : "检查完成"}
          </b>
          <p>
            已检查 {search.paths} 条路径{" "}
            {search.reached != null ? " · 覆盖 " + search.reached + " / " + s.nodes.length + " 个节点" : ""}
          </p>
          {search.exhaustive && search.reached != null && (
            <small>深入检查包含临时路径，不改变已保存路线的覆盖数。</small>
          )}
          {search.items?.map((i) => (
            <p key={i.nodeId}>
              {title(i.nodeId)} · {statuses[i.status]}
            </p>
          ))}
          {search.choices && (
            <>
              <p>
                {Object.entries(search.choices)
                  .map(([k, v]) => title(k) + " → " + node(k)?.options?.find((o) => o.id === v)?.label)
                  .join("，") || "无需额外选择"}
              </p>
              <button
                className="memory-primary"
                onClick={() =>
                  preview?.({
                    choices: search.choices!,
                    nodeId: goal.nodeId || s.nodes.find((n) => n.eventId === goal.eventId)?.id,
                  })
                }
              >
                带入预演，可另存路线 ↗
              </button>
            </>
          )}
          {Object.entries(search.examples ?? {}).map(([nodeId, choices]) => (
            <button key={nodeId} className="au-outline" onClick={() => preview?.({ choices, nodeId })}>
              预演「{title(nodeId)}」↗
            </button>
          ))}
        </div>
      )}
      <p>已保存路线未经过的节点仍可能可达。深入检查仅按剧情条件推演，不修改正文。</p>
      <label>
        <input type="checkbox" checked={allNodes} onChange={(e) => showCovered(e.target.checked)} />
        显示已覆盖节点
      </label>
      {s.nodes
        .filter((n) => allNodes || uncoveredIds.has(n.id))
        .map((n) => (
          <div className="au-actions au-node" key={n.id}>
            <b>{title(n.id)}</b>
            <small>{missing.find((i) => i.nodeId === n.id)?.message || "已覆盖"}</small>
            <button className="au-outline" disabled={searching} onClick={() => void explore(n.id)}>
              寻找可达路线
            </button>
          </div>
        ))}
    </>
  );
  const counts = [
    ["open", "待核对", problems.filter((g) => g.some((i) => !i.decision)).length],
    ["done", "已处理", problems.filter((g) => g.some((i) => i.decision)).length],
    ["coverage", "未覆盖", missing.length],
    ["ending", "结尾与伏笔", ""],
  ] as const;
  const issuePanel = (
    <>
      <div className="au-actions">
        {counts.map(([k, t, n]) => (
          <button key={k} aria-pressed={queue.group === k} onClick={() => restrict({ group: k, index: "" })}>
            {t}{!keyStory && n !== "" && " " + n}
          </button>
        ))}
        {hasStories && <button aria-pressed={keyStory} onClick={() => restrict({ group:"keyStory", index:"" })}>
          关键剧情
        </button>}
        <span className="au-space" />
        {queue.group !== "coverage" && (
          <select
            aria-label="检查路线"
            value={queue.route}
            onChange={(e) => restrict({ route: e.target.value })}
          >
            <option value="">全部路线</option>
            {queue.route && !s.routes.some(r => r.id === queue.route) && <option value={queue.route} disabled>路线已失效</option>}
            {s.routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        {!keyStory && <label>
          <input type="checkbox" checked={ending} onChange={(e) => checkEnding(e.target.checked)} />
          按当前结尾检查
        </label>}
        <button
          aria-label="重新检查"
          disabled={keyStory && timelineStatus === "loading"}
          onClick={() => {
            cache.clear();
            if (keyStory) refreshTimeline?.();
            refresh((n) => n + 1);
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {keyStory ? (
        <KeyStoryCheck projectId={pid} board={b} route={queue.route} scope={key} refresh={revision}
          timelineStatus={timelineStatus}
          names={names} preview={preview} compare={eventId => switchTo({ mode:"compare", eventId, focus:true })} />
      ) : queue.group === "coverage" ? (
        <div className="au-flow" ref={flow}>
          {pathPanel}
        </div>
      ) : queue.group === "ending" ? (
        <div className="au-flow">
          <p>写作中只统计待交代的铺垫。标记完成后检查该路线的遗漏，未查完的路线暂不判断。</p>
          {report?.lanes
            .filter((l) => !queue.route || l.routeId === queue.route)
            .map((l) => (
              <div className="au-box" key={l.routeId}>
                <div className="au-actions">
                  <b>{routeName(l.routeId)}</b>
                  <small>
                    {l.finished ? "已完成" : "写作中"}
                    {l.incomplete ? " · " + incompleteLabel(l) : ""}
                  </small>
                  <span className="au-space" />
                  <button
                    className="au-outline"
                    disabled={busy}
                    onClick={() =>
                      void record({
                        type: "audit",
                        decision: l.finished ? "writing" : "finish",
                        routeId: l.routeId,
                      })
                    }
                  >
                    {l.finished ? "恢复写作中" : "标记完成"}
                  </button>
                </div>
                {Object.entries(l.flags ?? {}).map(([id, f]) => (
                  <div className="au-node" key={id}>
                    <button onClick={() => routeLink(l.routeId, id)}>{names.get(id)} ↗</button>{" "}
                    {flagStatus[f.status]} · 待交代 {f.pending} · 已回收 {f.resolved} · 留白 {f.deferred}
                    {f.items
                      .filter(
                        (i) =>
                          i.phase === "setup" &&
                          !i.repeat &&
                          ["open", "stage", "deferred"].includes(i.status || ""),
                      )
                      .map((i) => (
                        <div className="au-actions" key={i.tokenId}>
                          <button onClick={() => sourceLink(i.documentId, i.tokenId)}>
                            {names.get(i.documentId)} ↗
                          </button>
                          {!l.incomplete && leave(l.routeId, id, i.key)}
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            ))}
        </div>
      ) : (
        <div className="au-split">
          <div
            className="au-list"
            ref={list}
            onScroll={(e) => {
              queue.scroll = e.currentTarget.scrollTop;
            }}
          >
            <small>同一问题合并显示，逐条路线处理</small>
            {groups.map((g) => {
              const i = g[0];
              return (
                <button
                  key={i.issueId}
                  aria-pressed={chosen === g}
                  onClick={() => {
                    restrict({ index: i.issueId, scroll: queue.scroll });
                    explain();
                  }}
                >
                  <small>
                    {i.level === "error" ? "需修复 · " : ""}
                    {titles[i.kind]} · {g.length} 条路线
                  </small>
                  <b>{i.title || names.get(i.flagId || i.documentId || "") || i.message}</b>
                  {i.message}
                </button>
              );
            })}
            {!groups.length && <p>当前范围暂无{queue.group === "open" ? "待核对" : "已处理"}问题</p>}
          </div>
          <div className="au-flow">
            {chosen?.map((i) => (
              <div key={i.routeId} className="au-box">
                <b>
                  {i.decision ? decisions[i.decision] : i.level === "error" ? "需修复" : "待核对"} ·{" "}
                  {routeName(i.routeId)} · {i.message}
                </b>
                <p>
                  {i.title || names.get(i.flagId ?? "")} {names.get(i.documentId ?? "")}
                </p>
                {i.requirement && <p>要求 · {ruleText(i.requirement, b, names)}</p>}
                {actions(i)}
              </div>
            )) ?? (
              <>
                <h3>已检查 {report?.lanes.length} 条路线</h3>
                <p>路线之间的正常差异不会计为问题。可以查看尚未覆盖的节点，或核对结尾的伏笔。</p>
                <button className="au-outline" onClick={() => restrict({ group: "coverage" })}>
                  查看覆盖情况
                </button>
                <button className="au-outline" onClick={() => restrict({ group: "ending" })}>
                  查看结尾与伏笔
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
  const line = lineEvents(b, view.line);
  const point = line.findIndex((e) => e.id === view.event);
  const move = (event: string, via = false) => {
    if (via) history((a) => [...a.slice(-19), { ...view }]);
    else history([]);
    update({
      event,
      phase: via ? "after" : view.phase,
      row: via ? view.row : "",
      filter: via ? "all" : view.filter,
      top: 0,
    });
  };
  const rows = useMemo(
    () => (report && comparing ? matrix(report, b, names, view) : []),
    [report, comparing, b, names, view],
  );
  const visible = rows.filter((r) => view.filter === "all" || (view.filter === "check" ? r.check : r.diff));
  const picked = visible.find((r) => r.key === view.row);
  const lane = report?.lanes.findIndex((l) => l.routeId === view.route) ?? -1;
  const selected = picked?.cells[lane];
  function details(c: Cell) {
    const event = byId(c.eventId);
    const source = event?.sources.find((s) => s.role === "primary") ?? event?.sources[0];
    const doc = c.documentId || source?.documentId;
    const flag = c.flagId ? report?.lanes[lane].flags?.[c.flagId] : undefined;
    return (
      <div className="au-detail">
        <div className="au-actions">
          <b>{picked?.name}</b>
          <span>
            {routeName(view.route)} · {c.text}
          </span>
          <span className="au-space" />
          <button aria-label="收起依据" onClick={() => update({ row: "" })}>
            <X size={15} />
          </button>
        </div>
        {c.issue ? (
          <>
            <strong>{c.issue.message}</strong>{" "}
            {c.issue.requirement && ruleText(c.issue.requirement, b, names)}
            {actions(c.issue)}
          </>
        ) : (
          <>
            <div className="au-actions">
              <small>
                {event ? "依据 · " + event.title : c.hint || "此路线没有可用的变化记录"} {c.fact?.note}
              </small>
              {doc && (
                <button
                  className="au-outline"
                  onClick={() => locate(doc, doc === source?.documentId ? source.excerpt : undefined)}
                >
                  定位原文 ↗
                </button>
              )}
              {event && (
                <button className="au-outline" onClick={() => openEvent?.(event.id)}>
                  查看事件 ↗
                </button>
              )}
              {event && line.some((e) => e.id === event.id) && event.id !== view.event && (
                <button className="au-outline" onClick={() => move(event.id, true)}>
                  回看变化时点
                </button>
              )}
              {c.flagId && <button onClick={() => routeLink(view.route, c.flagId)}>伏笔计划 ↗</button>}
              {c.fact && !event && <button onClick={() => locate(c.fact!.subject)}>查看设定 ↗</button>}
            </div>
            {flag?.items.map((i) => (
              <div className="au-actions" key={i.tokenId}>
                <small>{i.phase === "setup" ? "铺垫" : i.stage ? "阶段回收" : "最终回收"}</small>
                <button onClick={() => sourceLink(i.documentId, i.tokenId)}>
                  {names.get(i.documentId)} ↗
                </button>
                {i.issue || i.reason}
                {i.phase === "setup" &&
                  !i.repeat &&
                  ["open", "deferred", "stage"].includes(i.status ?? "") &&
                  !report?.lanes[lane].incomplete &&
                  leave(view.route, c.flagId, i.key)}
              </div>
            ))}
          </>
        )}
      </div>
    );
  }
  const comparison = (
    <>
      <div className="au-bar">
        <select
          aria-label="对照时间线"
          value={view.line}
          onChange={(e) => {
            history([]);
            update({ line: e.target.value, event: "", row: "" });
          }}
        >
          {b.clocks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          aria-label="上一事件"
          disabled={!line.length || point === 0}
          onClick={() => move(line[point < 0 ? line.length - 1 : point - 1].id)}
        >
          <ChevronLeft size={17} />
        </button>
        <select aria-label="对照时点" value={view.event} onChange={(e) => move(e.target.value)}>
          <option value="">各路线结尾</option>
          {line.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </select>
        <button aria-label="下一事件" disabled={point < 0} onClick={() => move(line[point + 1]?.id || "")}>
          <ChevronRight size={17} />
        </button>
        <select
          aria-label="事件阶段"
          disabled={!view.event}
          value={view.event ? view.phase : "after"}
          onChange={(e) => update({ phase: e.target.value as Phase })}
        >
          {Object.entries(phaseText).map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
        <button
          className="au-outline"
          disabled={!s.routes.length}
          aria-expanded={showRoutes}
          onClick={() => pick(!showRoutes)}
        >
          <GitBranch size={15} />
          选择路线 · {view.routes.length || routes.length}
        </button>
      </div>
      {showRoutes && (
        <div className="au-chooser">
          <button onClick={() => update({ routes: [] })}>全部路线</button>
          {s.routes.map((r) => {
            const checked = !view.routes.length || view.routes.includes(r.id);
            const ids = view.routes.length ? view.routes : s.routes.map((t) => t.id);
            return (
              <label key={r.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={checked && ids.length === 1}
                  onChange={() =>
                    update({ routes: checked ? ids.filter((x) => x !== r.id) : [...ids, r.id] })
                  }
                />
                {r.name}
              </label>
            );
          })}
          <button onClick={() => pick(false)}>完成</button>
        </div>
      )}
      <div className="au-actions">
        {(["diff", "check", "all"] as const).map((key, i) => (
          <button
            key={key}
            aria-pressed={view.filter === key}
            onClick={() => update({ filter: key, top: 0 })}
          >
            {["仅差异", "需核对", "全部"][i]}{" "}
            {rows.filter((r) => key === "all" || (key === "diff" ? r.diff : r.check)).length}
          </button>
        ))}
        <button aria-expanded={view.advanced} onClick={() => update({ advanced: !view.advanced })}>
          <Filter size={14} />
          筛选{view.plot || view.kind || view.setting ? " · 已启用" : ""}
        </button>
        <span className="au-space" />
        {!!back.length && (
          <button
            className="au-outline"
            onClick={() => {
              display(back.at(-1)!);
              history(back.slice(0, -1));
            }}
          >
            返回原时点
          </button>
        )}
        <small>{loading ? "正在对照…" : "差异不一定是矛盾，点击单元格查看依据"}</small>
      </div>
      {view.advanced && (
        <div className="au-actions">
          <select
            aria-label="设定筛选"
            value={view.setting}
            onChange={(e) => update({ setting: e.target.value })}
          >
            <option value="">全部人物与地点</option>
            {docs
              .filter((d) => d.kind === "setting")
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
          </select>
          <select aria-label="资料类型" value={view.kind} onChange={(e) => update({ kind: e.target.value })}>
            <option value="">全部资料类型</option>
            {Object.entries(kinds).map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </select>
          <select
            aria-label="剧情线筛选"
            value={view.plot}
            onChange={(e) => update({ plot: e.target.value })}
          >
            <option value="">全部剧情线</option>
            {b.plots?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button onClick={() => update({ plot: "", kind: "", setting: "" })}>清空筛选</button>
        </div>
      )}
      {target.nodeId && !pivot && !view.event && (
        <small>此汇合点没有唯一的后续事件，当前展示各路线结尾。</small>
      )}
      {view.event &&
        report?.lanes.some((l) => l.status === "reached" && !l.flags) &&
        docs.some((d) => d.kind === "flag") && (
          <small>没有唯一同阶段正文锚点的路线无法定位伏笔进度。可切换至各路线结尾查看。</small>
        )}
      <div
        className="au-grid"
        ref={scroll}
        aria-busy={loading}
        onScroll={(e) => {
          if (!loading) {
            view.left = e.currentTarget.scrollLeft;
            view.top = e.currentTarget.scrollTop;
          }
        }}
      >
        {report && (
          <table>
            <thead>
              <tr>
                <th>对照项目</th>
                {report.lanes.map((l) => (
                  <th key={l.routeId}>
                    {routeName(l.routeId)}
                    <small>
                      {l.status === "skipped"
                        ? "未经过此事件"
                        : l.status === "unknown"
                          ? "时点未定"
                          : l.incomplete
                            ? incompleteLabel(l)
                            : l.finished
                              ? "已完成"
                              : "写作中"}
                    </small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.key}>
                  <th scope="row">
                    <small data-kind={r.kind}>{kinds[r.kind]}</small>
                    {r.name}
                  </th>
                  {r.cells.map((c, i) => {
                    const rid = report.lanes[i].routeId;
                    return (
                      <td key={rid} data-dim={c.dim} data-check={c.warn}>
                        <button
                          disabled={loading}
                          aria-pressed={r === picked && lane === i}
                          onClick={() => {
                            update({ row: r.key, route: rid });
                            explain();
                          }}
                        >
                          <b>
                            {c.warn ? "⚠ " : ""}
                            {c.text}
                          </b>
                          {c.hint && <small>{c.hint}</small>}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!loading && !visible.length && (
          <div className="au-empty">
            <h3>
              {view.filter === "diff"
                ? "当前范围没有差异"
                : view.filter === "check"
                  ? "当前时点没有待核对项"
                  : "没有符合筛选的资料"}
            </h3>
            <button
              className="au-outline"
              onClick={() => update({ filter: "all", plot: "", kind: "", setting: "" })}
            >
              查看全部资料
            </button>
          </div>
        )}
      </div>
      {selected && (
        <fieldset className="au-evidence" disabled={loading || busy}>
          {details(selected)}
        </fieldset>
      )}
    </>
  );

  return (
    <div className="audit-root">
      {!keyStory && error && <div role="alert">{error}</div>}
      {message && (
        <button onClick={() => notify("")}>
          {message} <X size={13} />
        </button>
      )}
      {!keyStory && !!report?.incomplete.length && (
        <small className="au-warn">
          部分路线尚未查完，缺少选择或存在未确定条件。未查完的伏笔不会被判为遗漏。
        </small>
      )}
      {!keyStory && loading && !report ? (
        <p role="status">{comparing ? "正在对照路线…" : "正在检查路线…"}</p>
      ) : comparing ? (
        comparison
      ) : (
        issuePanel
      )}
    </div>
  );
}
