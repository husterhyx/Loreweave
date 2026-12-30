import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, CircleHelp, GitBranch, Minus, RefreshCw, X } from "lucide-react";
import { invoke, type ProjectDocument } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import { phaseText } from "../lib/relations";
import type { AuditPreview } from "../lib/audit";
import { passageTarget, resultReason, routeNames, type Evidence, type Names, type Passage,
  type Report, type RouteResult } from "../lib/routeCheck";
import "../styles/routeCheck.css";

type Props = {
  projectId: string;
  activeId: string;
  editor: Editor;
  draft: Passage;
  board: Board;
  docs: ProjectDocument[];
  settings?: ProjectDocument[];
  refresh?: () => void;
  openBranches: (seed?: AuditPreview) => void;
  openEvent?: (id: string) => void;
  close: () => void;
};

const source = { local: "局部设置", scene: "沿用场景", document: "整篇正文", mixed: "多个位置" };
const status = { reached: "符合", blocked: "不符合", pending: "待确定", unknown: "待确定" };
const reading = { visible: "可读到", hidden: "未显示", jump: "跳过", unknown: "待确定" };
const operators: Record<string, string> = { exists: "存在且未结束", eq: "等于", gte: "不低于", lte: "不高于" };

function explain(e: Evidence, names: Names) {
  const title = names.node(e.nodeId);
  switch (e.kind) {
    case "choice":
      return title + (e.conditionId ? " · 条件选项「" : " · 需要「") + names.option(e.nodeId, e.optionId) + "」" +
        (!e.active ? "，未经过此选择或前提未定" : e.actualId ?
          "，实际选择「" + names.option(e.nodeId, e.actualId) + "」" : "，尚未选择");
    case "node": return title + (!e.upstream ? " · 经过节点" :
      e.status === "blocked" ? " · 未通过前置路线" : " · 前置路线待确定");
    case "event":
      return (e.depth != null ? "要求发生「" : "关联事件「") + names.event(e.eventId) + "」" +
        (e.unconditional ? " · 未限定分支" : "");
    case "fact": return names.fact(e.factId) + " · 要求" + (operators[e.op ?? ""] ?? "") +
      (e.op !== "exists" ? "「" + e.expected + "」" : "");
    case "all": return "需满足以下全部条件";
    case "any": return "需满足以下至少一项条件";
    case "not": return "排除以下条件";
    case "manual": return "作者判断 · " + e.label;
    case "pending": return "作者尚未确定条件";
    case "more": return "这里只列出部分依据，可在剧情结构中继续查看。";
  }
}

function Basis({ row, report, names, go, event }: {
  row: RouteResult; report: Report; names: Names;
  go: (nodeId: string) => void; event?: (id: string) => void;
}) {
  const { scope } = report;
  const jump = row.jump;
  // A single event node describes the same step as the associated event.
  const linked = scope.kind === "event" ? row.evidence.filter(e =>
    e.kind === "node" && e.nodeId && names.nodes.get(e.nodeId)?.eventId === scope.id) : [];
  const sameStep = linked.length === 1 && linked[0].status === row.status ? linked[0] : undefined;
  const nodeLink = (id?: string, label?: string) => id && names.nodes.has(id) && (
    <button onClick={() => go(id)} title={"在剧情结构中查看「" + names.node(id) + "」"}>
      {label ?? names.node(id)} <ArrowUpRight size={13} />
    </button>
  );
  const eventLink = (id?: string) => id && event && names.events.has(id) && (
    <button onClick={() => event(id)} title={"查看事件「" + names.event(id) + "」"}>查看事件 <ArrowUpRight size={13} /></button>
  );
  return (
    <div className="rc-basis">
      {jump && <div className="rc-jump">
        在《{names.names.get(jump.documentId) ?? "原文"}》选择「{names.option(jump.nodeId, jump.optionId)}」，
        {row.warning ? "指定去向为" : "跳至"}《{names.names.get(jump.targetId) ?? "目标已移除"}》
        {jump.pointId ? (jump.pointLabel ? "中的「" + jump.pointLabel + "」" : "的定位点") : "篇首"}。
        {nodeLink(jump.nodeId)}
      </div>}
      {row.unanswered && <div>此选择可能改变跳转位置。{nodeLink(row.unanswered)}</div>}
      {row.warning && <div className="rc-warning">{row.warning}</div>}
      {scope.kind === "node" && <div>适用条件 {nodeLink(scope.id) || names.node(scope.id)}</div>}
      {scope.kind === "routes" && <div>只对以下路线开放 · {names.info(scope)}</div>}
      {scope.kind === "common" && <div>原文没有限定路线，试读时仍可能因跳转而略过。</div>}
      {scope.kind === "pending" && <div>此处标为「待确定」，试读暂时隐藏。</div>}
      {!row.evidence.length && !row.warning && (scope.kind === "event" || scope.kind === "node") &&
        <div>请检查关联的事件、选择或条件是否仍然有效。{scope.kind === "event" && eventLink(scope.id)}</div>}
      {row.evidence.map((e, i) => e !== sameStep && (
        <div className="rc-evidence" key={i} style={{ marginInlineStart: Math.min(e.depth ?? 0, 5) * 12 }}>
          {e.status && <span data-state={e.status}>{status[e.status]}</span>}
          <div>
            {explain(e, names)}
            {e.kind === "event" && eventLink(e.eventId)}
            {e.kind === "event" && e.depth == null && nodeLink(sameStep?.nodeId, "查看节点")}
            {e.kind === "choice" && nodeLink(e.nodeId, "查看选择")}
            {e.kind === "node" && (scope.kind !== "node" || e.nodeId !== scope.id) && nodeLink(e.nodeId, "查看节点")}
            {e.depth === 0 && (scope.kind !== "node" || (e.conditionId ?? e.nodeId) !== scope.id) &&
              nodeLink(e.conditionId ?? e.nodeId, "查看条件")}
            {e.kind === "fact" && (!e.values?.length ? <small>{e.values ? "没有找到生效记录" : "前置路线未确定"}</small> :
              e.values.map((v, k) => <small key={k}>
                {v.ended ? "记录已结束" : "实际为「" + v.value + "」" + (v.level == null ? "" : " · 等级 " + v.level)}
                {v.eventId ? " · " + names.event(v.eventId) + (v.phase ? " · " + phaseText[v.phase] : "") : " · 初始资料"}
                {eventLink(v.eventId)}
              </small>))}
            {!!e.moreSources && <small>另有 {e.moreSources} 项来源</small>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Result({ report, names, openBranches, openEvent, close }: Pick<Props,"openBranches"|"openEvent"|"close"> &
  {report: Report; names: Names}) {
  const [filter, setFilter] = useState<"all" | RouteResult["reading"]>("all");
  const rows = report.rows;
  const shown = filter === "all" ? rows : rows.filter(r => r.reading === filter);
  return <>
    <div className="rc-scope"><span>{source[report.source]}</span>{names.info(report.scope)}</div>
    <div className="rc-counts" role="group" aria-label="筛选核对结果">
      <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部路线 {rows.length}</button>
      {(["visible", "hidden", "jump", "unknown"] as const).map(kind => {
        const count = rows.filter(r => r.reading === kind).length;
        return count > 0 && count < rows.length && <button key={kind} aria-pressed={filter === kind}
          onClick={() => setFilter(kind)}>{reading[kind]} {count}</button>;
      })}
    </div>
    <div className="rc-list">
      <div className="rc-line rc-head"><span>命名路线</span><span>适用条件</span><span>从头试读</span><span>判断依据</span></div>
      {shown.map(row => {
        const route = names.routes.get(row.routeId);
        const Icon = row.status === "reached" ? Check : row.status === "blocked" ? Minus : CircleHelp;
        return <details key={row.routeId} className="rc-row">
          <summary className="rc-line">
            <b>{route?.name ?? "路线已移除"}</b>
            <span data-state={row.status}><Icon size={14}/>{status[row.status]}</span>
            <span data-state={row.reading}>{reading[row.reading]}</span>
            <span className="rc-reason">{resultReason(row, report.scope, names)}</span>
            <ChevronDown size={15}/>
          </summary>
          <Basis row={row} report={report} names={names}
            go={nodeId => { if (route) { close(); openBranches({nodeId, routeId: route.id, choices: route.choices}); } }}
            event={openEvent && (id => { close(); openEvent(id); })} />
        </details>;
      })}
    </div>
  </>;
}

export default function RouteCheck({ projectId, activeId, editor, draft, board, docs, settings, refresh,
  close, openBranches, openEvent }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const target = useMemo(() => passageTarget(draft), [draft]);
  const names = useMemo(() => routeNames(board, settings ?? docs), [board, settings, docs]);
  const [changed, setChanged] = useState(false);
  const [retry, again] = useState(0);
  const [result, setResult] = useState<{ key: object; report?: Report; error?: string }>();
  const { revision } = board;
  // A jump can start or land in another chapter. The board revision alone
  // doesn't cover reordered chapters or edits to their choice markers.
  const chapters = useMemo(() => JSON.stringify(docs.map(d => [d.id, d.id === activeId ? null : d.revision])),
    [docs, activeId]);
  const key = useMemo(() => ({projectId, activeId, revision, draft, retry, chapters}),
    [projectId, activeId, revision, draft, retry, chapters]);
  const ready = result?.key === key ? result : undefined;
  const hasRoutes = names.routes.size > 0;
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    const update = () => {
      const stale = editor.isDestroyed || !editor.state.doc.eq(draft.doc);
      if (stale) setResult(undefined);
      setChanged(stale);
    };
    update();
    editor.on("transaction", update);
    return () => { editor.off("transaction", update); };
  }, [editor, draft]);
  useEffect(() => {
    if (!hasRoutes || changed || target.error || editor.isDestroyed || !editor.state.doc.eq(draft.doc)) return;
    let current = true;
    invoke<Report>("inspect_passage", {
      projectId, request: {documentId: activeId, revision, draft: draft.doc.toJSON(), first: target.first, last: target.last},
    }).then(report => {
      if (!current) return;
      if (report.revision !== revision) throw Error("VERSION_CONFLICT");
      setResult({key, report});
    }).catch(e => {
      if (current) setResult({key, error: String(e).replace(/^INVALID_ARGUMENT: /, "")});
    });
    return () => { current = false; };
  }, [key, hasRoutes, changed, editor, draft, projectId, activeId, revision, target]);
  const stale = ready?.error?.includes("VERSION_CONFLICT");
  return <dialog ref={dialog} className="memory-center route-check" aria-label="路线核对" onCancel={close}>
    <header>
      <GitBranch size={18} /><strong>路线核对</strong><span>{names.names.get(activeId)}</span>
      <button aria-label="关闭路线核对" onClick={close}><X size={17}/></button>
    </header>
    <div className="rc-main">
      {target.quote && <blockquote>{target.quote}</blockquote>}
      {changed ? <p role="alert">正文已变化，请返回原文重新选择。</p> :
        target.error ? <p role="alert">{target.error}</p> :
        !hasRoutes ? <div className="memory-empty">
          <p>还没有命名路线。请在「剧情结构」中预演并保存路线，再回到这里核对。</p>
          <button className="memory-primary" onClick={() => {close(); openBranches();}}>打开剧情结构</button>
        </div> :
        ready?.error ? <div role="alert"><p>{stale ? "剧情资料已变化，请刷新后再核对。" : ready.error}</p>
          <button onClick={() => { if (stale) refresh?.(); again(v => v + 1); }}><RefreshCw size={14}/>重新核对</button>
        </div> : ready?.report ?
          <Result report={ready.report} names={names} openBranches={openBranches}
            openEvent={openEvent} close={close}/> : <p role="status">正在核对已保存的路线…</p>}
    </div>
    <footer>按命名路线从头预览，采用本篇当前内容和其他篇的已保存内容。只核对剧情标记，不判断台词真伪。</footer>
  </dialog>;
}
