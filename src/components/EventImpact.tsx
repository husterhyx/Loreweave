import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, ScanSearch } from "lucide-react";
import { eventDeltas, eventImpact, impactGroups, impactIndex, type ImpactRow } from "../lib/eventImpact";
import type { ProjectDocument } from "../lib/project-api";
import { detachesSame, schedules, timelineApi, type Board, type PreviewTimes, type StoryEvent } from "../lib/timeline";

type Report = ReturnType<typeof eventImpact>;
type Comparison = {
  id: string;
  revision: string;
  input: string;
  build?: (title: string) => Report;
  error?: string;
};

function Matches({ rows }: { rows: ImpactRow[] }) {
  const [limit, show] = useState(12);
  const [group, filter] = useState("");
  const groups = impactGroups;
  const filtered = (group ? [group] : groups).flatMap(g => rows.filter(row => row.group === g));
  return <>
    <div className="tl-impact-filters" role="group" aria-label="按资料类别筛选">
      {["", ...groups].map(g => {
        const count = g ? rows.filter(row => row.group === g).length : rows.length;
        return count > 0 && <button key={g} type="button" aria-pressed={group === g}
          onClick={() => { filter(g); show(12); }}>{g || "全部"} {count}</button>;
      })}
    </div>
    {!rows.length && <p>没有找到明确关联的资料。未标注的段落仍需自行核对。</p>}
    {filtered.slice(0, limit).map((row, i) => {
      const heading = <>
        <span>{row.group} · {row.title}{row.reasons.length > 1 && " · " + row.reasons.length + " 条依据"}</span>
        <small>{row.uncertain && "待核实 · "}{row.reasons[0]}</small>
      </>;
      if (!row.excerpts.length && row.reasons.length === 1)
        return <div className="tl-impact-static" key={group + i}>{heading}</div>;
      return <details className="tl-impact-row" key={group + i}>
        <summary>{heading}</summary>
        {row.reasons.length > 1 && <ul>{row.reasons.slice(1).map(r => <li key={r}>{r}</li>)}</ul>}
        {row.excerpts.map((text, index) => <blockquote key={index}>{text}</blockquote>)}
      </details>;
    })}
    {limit < filtered.length && <button type="button" onClick={() => show(limit + 12)}>
      继续查看 · 还有 {filtered.length - limit} 项</button>}
  </>;
}

// A comparison exists only in this form. Reopening a collapsed panel keeps
// its evidence and the same optimistic write guard until the inputs change.
export function useEventImpact(board: Board, docs: ProjectDocument[], draft: StoryEvent, conflict: boolean, projectId: string) {
  const [checked, setChecked] = useState<Comparison>();
  const [open, expand] = useState(false);
  const saved = draft.id ? board.events.find(e => e.id === draft.id) : undefined;
  const changes = saved ? eventDeltas(board, docs, saved, draft) : [];
  const comparison = checked?.id === draft.id ? checked : undefined;
  // A rename changes the labels only. Keep the documents, revision and
  // resolved times captured by the original comparison, even while collapsed.
  const snapshot = useMemo(() => comparison?.build?.(draft.title.trim()), [comparison, draft.title]);
  const stale = useMemo(() => {
    if (!comparison) return false;
    if (comparison.revision !== board.revision) return true;
    if (!snapshot) return false;
    const { expectedImpactDocuments, expectedImpactIndex } = snapshot;
    const versions = new Map(docs.map(d => [d.id, d.revision]));
    if (Object.entries(expectedImpactDocuments).some(([id, rev]) => versions.get(id) !== rev)) return true;
    const current = impactIndex(docs, expectedImpactIndex);
    return JSON.stringify(current.pages) !== JSON.stringify(expectedImpactIndex.pages) ||
      JSON.stringify(current.links) !== JSON.stringify(expectedImpactIndex.links) ||
      JSON.stringify(current.flags) !== JSON.stringify(expectedImpactIndex.flags);
  }, [comparison, snapshot, docs, board.revision]);
  if (!saved || !changes.length) return { blocked: false, panel: null, guard: undefined };
  const input = JSON.stringify([changes, draft.participantIds, draft.relations, schedules(draft), draft.progress === "discarded"]);
  const dirty = comparison && comparison.input !== input;
  const pending = comparison && !comparison.build && !comparison.error && !dirty && !stale;
  const blocked = !!(conflict || stale || dirty || pending || comparison?.error);
  const report = !blocked ? snapshot : undefined;
  const timing = changes.some(c => c.allLines || c.line);
  function compare() {
    const check = { id: draft.id, input, revision: board.revision };
    const build = (times?: PreviewTimes) => (title: string) =>
      eventImpact(board, docs, saved!, { ...draft, title }, changes, times);
    expand(true);
    if (!timing || !("__TAURI_INTERNALS__" in window)) {
      setChecked({ ...check, build: build() });
      return;
    }
    setChecked(check);
    // A later comparison may finish first. Never replace it with an older result.
    void timelineApi.previewTimes(projectId, board.revision, draft).then(times => {
      if (board.events.some(e => !Array.isArray(times?.[e.id]?.schedules) || !Array.isArray(times[e.id].relations)))
        throw Error("缺少事件的时间安排或关系");
      setChecked(current => current === check ? { ...check, build: build(times) } : current);
    }).catch(err => {
      const error = String(err).includes("VERSION_CONFLICT") ? "资料已有变化，请先点时间线上方的刷新。" :
        "未能核对时间安排，请重新比较后保存。" + String(err);
      setChecked(current => current === check ? { ...check, error } : current);
    });
  }
  const guidance = draft.progress === "discarded" ? "废弃事件后，所有时间线中指向它的时间锚点都将失效。" :
    detachesSame(draft) ? "将解除所有时间线上的同时关系，请核对依赖这些事件的原文。" :
    timing ? "请核对时间锚点和回忆的讲述时点。" : "参与事件不代表知情，请核对人物实际获知的内容。";
  const panel = <section className="tl-impact" aria-label="修改影响预览">
    <button type="button" className="tl-impact-trigger" aria-expanded={!!report && open}
      disabled={conflict || pending} onClick={() => report ? expand(!open) : compare()}>
      <ScanSearch size={15} />
      {report && open ? "收起修改影响" : pending ? "正在比较" : blocked ? "重新比较" : "预览修改影响"}
      <span>{timing && changes.some(c => !c.allLines && !c.line) ? "参与者、时序" : timing ? "时序" : "参与者"}</span>
      {report && open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
    </button>
    {blocked && <p role="status">{conflict ? "资料已有变化，请先点时间线上方的刷新。" :
      stale ? "预览依据已更新，请重新比较后保存。" : dirty ? "草稿已调整，请重新比较后保存。" :
      pending ? "正在核对时间安排…" : comparison?.error}</p>}
    {report && open && <div className="tl-impact-body">
      {report.timeConflict && <p className="tl-impact-warning" role="status">
        <b>时间冲突</b> · 本事件的时间安排与事件关系不一致。可以先保存，稍后核对日期、时刻和先后关系。
      </p>}
      {report.changes.map(c => <div className="tl-impact-delta" key={c.line || c.label}>
        <b>{c.label}</b>
        <div><span>原</span>{c.before}</div>
        <div><span>新</span>{c.after}</div>
      </div>)}
      <b>建议重看 · {report.rows.length} 项</b>
      <p>{guidance}</p>
      <Matches rows={report.rows} />
      <small>仅列出已保存的直接关联。未查未标注文字、间接影响和外部引用，未逐条模拟路线。预览不会修改正文或审阅记录。</small>
    </div>}
  </section>;
  return { panel, blocked, guard: report && {
    expectedImpactDocuments: report.expectedImpactDocuments,
    expectedImpactIndex: report.expectedImpactIndex,
  } };
}
