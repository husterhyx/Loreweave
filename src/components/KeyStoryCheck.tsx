import { useEffect, useMemo, useState } from "react";
import { inspect, ruleText, type AuditPreview, type AuditSourceStatus } from "../lib/audit";
import { type Rule } from "../lib/branches";
import { dateLabel, levels, type Board, type Schedule } from "../lib/timeline";
import SearchSelect from "./SearchSelect";

const outcomes = {
  primary: "原剧情", alternative: "替代剧情", waived: "明确放弃", met: "已满足",
  missing: "有缺口", unknown: "待核对", skipped: "不适用",
};
const roles = { primary: "关键事件", alternative: "替代剧情", waived: "明确放弃", scope: "适用范围" };
type Evidence = {
  role?: keyof typeof roles;
  rule: Rule;
  status: "reached" | "blocked" | "unknown" | "pending";
  reason?: string;
  time?: Schedule;
  value?: string;
  sourceId?: string;
  actualId?: string;
};
type Result = {
  routeId: string;
  status: keyof typeof outcomes;
  reason: string;
  time?: Schedule;
  matchedId?: string;
  matchedNodeId?: string;
  checks?: Evidence[];
};
type Options = {
  before: boolean;
  issuesOnly: boolean;
  checkpoint: string;
  primary: string;
  alternatives: string[];
  waiver: string | { nodeId: string; optionId: string };
  applies: string;
};
const sessions = new Map<string, Options>();
const empty = { primary: "", alternatives: [], waiver: "", applies: "", issuesOnly: false };

export default function KeyStoryCheck({ projectId, board, route, scope, refresh, timelineStatus = "ready", names, preview, compare }: {
  projectId: string;
  board: Board;
  route: string;
  scope: string;
  refresh: number;
  timelineStatus?: AuditSourceStatus;
  names: Map<string, string>;
  preview?: (seed: AuditPreview) => void;
  compare: (id: string) => void;
}) {
  const story = board.branches;
  const routes = story?.routes ?? [];
  const linked = new Set(story?.nodes.filter(n => n.kind === "event").map(n => n.eventId));
  const active = board.events.filter(e => e.progress !== "discarded");
  const checkpoints = active.filter(e => e.requirement);
  const choices = active.filter(e => linked.has(e.id));
  const [options, change] = useState<Options>(() => sessions.get(projectId) ?? {
    ...empty, before: !routes.length || !!checkpoints.length, checkpoint: checkpoints[0]?.id ?? "",
  });
  const update = (patch: Partial<Options>) => change(o => ({ ...o, ...patch }));
  useEffect(() => { sessions.set(projectId, options); }, [projectId, options]);
  const { primary, alternatives, waiver, applies, checkpoint, before, issuesOnly } = options;
  const answers = useMemo(() => {
    const groups = new Map(story?.groups.map(g => [g.id, g.name]));
    const counts = new Map<string, number>();
    const items = (story?.nodes ?? []).flatMap(n => n.kind === "choice" ? (n.options ?? []).map(o => {
      const label = n.title + " → " + o.label;
      const grouped = (groups.get(n.groupId) ?? n.groupId) + " · " + label;
      for (const text of [label, grouped]) counts.set(text, (counts.get(text) ?? 0) + 1);
      return { id: JSON.stringify([n.id, o.id]), label, grouped, choice: { nodeId:n.id, optionId:o.id } };
    }) : []);
    return items.map(({id, label, grouped, choice}) => ({
      id, choice, detail:"剧情选项", label: counts.get(label) === 1 ? label :
        counts.get(grouped) === 1 ? grouped : grouped + " · " + choice.nodeId,
    }));
  }, [story]);
  const answerLabel = (rule: Rule) => rule.kind === "choice" && answers.find(
    a => a.choice.nodeId === rule.nodeId && a.choice.optionId === rule.optionId,
  )?.label;
  // Keep the kind of evidence even if its node or option has just been deleted.
  const waiverChoice = typeof waiver === "string" ? undefined : waiver;
  const waiverId = typeof waiver === "string" ? waiver : "";
  const waiverValue = waiverChoice ? JSON.stringify([waiverChoice.nodeId, waiverChoice.optionId]) : waiverId;
  const [state, receive] = useState<{ key: string; rows?: Result[]; error?: string }>();
  const target = before ? checkpoint : primary;
  const used = [primary, waiverId, applies, ...alternatives].filter(Boolean);
  const current = checkpoints.find(e => e.id === checkpoint);
  const noRoutes = !before && !routes.length;
  function selectionError() {
    if (noRoutes) return "暂无命名路线。请先保存一条路线，或切换到「发生前的要求」。";
    if (route && !routes.some(r => r.id === route)) return "所选路线已失效，请重新选择检查路线。";
    if (before) return checkpoint && !current ? "核对事件或原要求已失效，请重新选择。" : "";
    if (waiverChoice && !answers.some(a => a.id === waiverValue))
      return "「明确放弃」的剧情选项已失效，请重新选择或清空该项。";
    if (waiverId && !choices.some(e => e.id === waiverId))
      return "「明确放弃」的事件已失效或已移出剧情结构，请重新选择或清空该项。";
    if (used.some(id => !choices.some(e => e.id === id))) return "事件已失效或已移出剧情结构，请重新选择。";
  }
  const missing = selectionError();
  const request = timelineStatus === "ready" && target && !missing ? JSON.stringify({
    inspection: "keyStory", routeId: route || undefined, eventId: target,
    ...(before ? { phase:"before" } : {
      alternativeIds: alternatives, waiverChoice, waiverId: waiverId || undefined,
      appliesId: applies || undefined,
    }),
  }) : "";
  const key = JSON.stringify([scope, refresh, request]);
  useEffect(() => {
    receive(undefined);
    if (!request) return;
    let live = true;
    inspect<{ revision: string; lanes: Result[] }>(projectId, JSON.parse(request))
      .then(result => {
        if (!live) return;
        if (result.revision !== board.revision) {
          receive({ key, error:"剧情资料已更新，请刷新资料后重新核对。" });
        } else receive({ key, rows: result.lanes });
      })
      .catch(error => { if (live) receive({ key, error: String(error) }); });
    return () => { live = false; };
  }, [key, projectId, board.revision, request]);
  const result = request && state?.key === key ? state : undefined;
  const rows = result?.rows;
  const visible = rows?.filter(l => !issuesOnly || l.status === "unknown" || l.status === "missing");
  if (timelineStatus !== "ready") return (
    <section className="au-flow au-story" aria-label="关键剧情核对">
      {timelineStatus === "loading" ? <div role="status">正在刷新核对资料…</div> :
        <div className="au-warn" role="alert">
          {timelineStatus === "workspaceFailed" ? "正文刷新失败" : "时间线刷新失败"}，旧结果可能已过期。请点「重新检查」读取最新资料。
        </div>}
    </section>
  );
  const time = (s: Schedule) => {
    const clock = board.clocks.find(c => c.id === s.timelineId);
    return (clock ? clock.name + " · " : "") + dateLabel(s, clock);
  };
  const byId = new Map(board.events.map(e => [e.id, e]));
  const titles = new Set<string>(), duplicates = new Set<string>();
  for (const { title } of active) {
    if (titles.has(title)) duplicates.add(title);
    titles.add(title);
  }
  const title = (id: string) => {
    const event = byId.get(id);
    if (!event) return "事件已失效";
    return duplicates.has(event.title) ? event.title + " · " + id : event.title;
  };
  const select = (label: string, value: string, set: (id: string) => void, placeholder: string, withChoices = false) => (
    <div>
      <span>{label}</span>
      <SearchSelect label={label} value={value} empty={placeholder} change={set}
        options={[
          ...(before ? checkpoints : choices.filter(e => e.id === value || !used.includes(e.id)))
            .map(e => ({ id: e.id, label: title(e.id), detail: levels[e.importance] })),
          ...(withChoices ? answers : []),
        ]} />
    </div>
  );
  return (
    <section className="au-flow au-story" aria-label="关键剧情核对">
      <div className="au-box">
        <div className="au-actions">
          {(!before || !!routes.length) && <button aria-pressed={!before} onClick={() => update({ before:false })}>各路线结尾</button>}
          <button aria-pressed={before} onClick={() => update({ before:true })}>发生前的要求</button>
          <span className="au-space" />
          <small>只核对已保存的剧情安排，不改变路线和事件。</small>
        </div>
        {before ? <>
          {checkpoints.length ? <div className="au-story-choices">
            {select("核对事件", checkpoint, id => update({ checkpoint:id }), "选择有要求的事件")}
          </div> : <p>请先在时间线编辑后续事件，展开「发生前的状态要求」。可用「任一满足」组合原剧情、替代事件或明确放弃的选择。</p>}
          {current?.requirement && <div>发生前需满足 · {ruleText(current.requirement, board, names)}</div>}
        </> : <>
          <p>按剧情结构核对，缺席不会自动算作放弃。替代和放弃选项仅用于本次会话。人物是否在场、读者是否读到原文需另行核对。</p>
          <div className="au-story-choices">
            {select("关键事件", primary, id => update({ primary:id }), "选择关键事件")}
            {select("替代剧情", "", id => id && update({ alternatives:[...alternatives, id] }), "可选，可添加多项")}
            {select("明确放弃", waiverValue, id => update({ waiver:answers.find(a => a.id === id)?.choice ?? id }), "可选，指定事件或选项", true)}
            {select("仅核对经过以下事件的路线", applies, id => update({ applies:id }), "不限")}
          </div>
          {!!alternatives.length && <div className="au-actions">
            {alternatives.map(id => <button className="au-outline" key={id}
              onClick={() => update({ alternatives: alternatives.filter(v => v !== id) })}>
              替代 · {title(id)} ×
            </button>)}
          </div>}
          {!noRoutes && !choices.length && <p>请先在剧情结构中关联需要核对的事件。</p>}
        </>}
        {(missing || result?.error) && <div role="alert" className="au-warn">{missing || result?.error}</div>}
        {!!request && !result && <div role="status">正在核对关键剧情…</div>}
      </div>
      {rows && <>
        <div className="au-actions au-story-summary">
          <strong>已核对 {rows.length} 条路线</strong>
          {Object.entries(outcomes).map(([status, label]) => {
            const count = rows.filter(l => l.status === status).length;
            return count ? <span key={status}>{label} {count}</span> : null;
          })}
          <span className="au-space" />
          <label><input type="checkbox" checked={issuesOnly} onChange={e => update({ issuesOnly:e.target.checked })} />只看缺口和待核对</label>
        </div>
        {!visible?.length && <p>{rows.length ? "当前筛选下没有缺口或待核对的路线。" : "未返回路线结果，暂时无法判断。"}</p>}
        {visible?.map(row => {
          const named = routes.find(r => r.id === row.routeId);
          const matches = row.matchedId ? story?.nodes.filter(n => n.eventId === row.matchedId) : undefined;
          const nodeId = row.matchedNodeId ?? (matches?.length === 1 ? matches[0].id : undefined);
          return <article className="au-box" key={row.routeId}>
            <div className="au-actions">
              <b>{named?.name || "当前作品"}</b>
              <strong className={["missing", "unknown"].includes(row.status) ? "au-warn" : ""}>{outcomes[row.status]}</strong>
              {row.matchedId && <span>{title(row.matchedId)}</span>}
              {row.time && <small>{time(row.time)} · 发生前</small>}
              <span className="au-space" />
              {named && preview && <button className="au-outline" onClick={() => preview({
                routeId:named.id, choices:named.choices, nodeId,
              })}>预演此路线 ↗</button>}
              {before && <button className="au-outline" onClick={() => compare(target)}>综合对照</button>}
            </div>
            <div>{row.reason}</div>
            {!!row.checks?.length && <details>
              <summary>核对依据 · {row.checks.length}</summary>
              {row.checks.map((item, i) => <div key={i} className="au-node">
                {item.role && roles[item.role] + " · "}
                {item.rule.kind === "event" && item.rule.eventId ? title(item.rule.eventId) :
                  answerLabel(item.rule) || ruleText(item.rule, board, names)}
                {" · "}{item.reason ?? (item.status === "reached" ? "满足" : item.status === "blocked" ? "未满足" : "待确定")}
                {item.time && " · " + time(item.time)}
                {item.actualId && " · 实际选择 " + (story?.nodes.find(n => n.id === item.rule.nodeId)
                  ?.options?.find(o => o.id === item.actualId)?.label ?? "已失效")}
                {item.value && " · 当前值 " + item.value}
                {item.sourceId && " · 来源 " + title(item.sourceId)}
              </div>)}
            </details>}
          </article>;
        })}
      </>}
    </section>
  );
}
