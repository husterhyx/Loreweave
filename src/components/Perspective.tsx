import { useEffect, useMemo, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { ProjectDocument } from "../lib/project-api";
import { hasRouteStructure } from "../lib/branches";
import { cardState, snapshot, timeMoments, type Phase } from "../lib/relations";
import { povProblem } from "../lib/settings";
import { povCheck } from "../lib/sceneContext";
import { sceneIndex, type SceneRange } from "../lib/scenes";
import { eventTime, phases, timesAt, validValue, type Times, type Chapter, type Stamp } from "../lib/storyTime";
import { onLine, schedules, unscheduled, type Board } from "../lib/timeline";
import { scopeAt } from "./RouteScope";
import { selectedContent } from "../lib/routeCheck";
import { recallSpans, routeProblem, selectionProblem, type RecallRequest } from "./recall";
import SearchSelect, { documentChoice } from "./SearchSelect";
import type { StoryModel } from "./StoryTime";

type Props = {
  story: StoryModel;
  editor: Editor;
  doc: ProjectDocument;
  docs: ProjectDocument[];
  range?: SceneRange;
  source?: RecallRequest;
  edit?: (doc: ProjectDocument) => void;
  event: (id: string) => void;
  relations: (id: string, routeId: string, stamp: Stamp) => void;
};
type Moment = { eventId: string; line: string; phase: Phase };
type LaneProps = Props & {
  base: Board;
  board: Board;
  chapter: Chapter;
  person: ProjectDocument;
  moment?: Moment;
  recall: string[];
};

// A shared chapter carries a merged clock for display. Inspect only an
// individual projection, including its visible anchors and event changes.
function Lane({ board, base, person, chapter, moment, recall, editor, range, doc, docs, event, relations }: LaneProps) {
  const pos = selectedContent(editor.state.selection).from;
  const { doc: live } = editor.state;
  const route = board.projectedRoute ?? "";
  const issue = routeProblem(scopeAt(editor), board);
  const actual = pos + (live.nodeAt(pos)?.type.name === "timeAnchor" ? 1 : 0);
  const inherited = moment ? undefined : timesAt(chapter, actual);
  const times = useMemo<Times | string>(() => {
    if (issue) return issue;
    if (!moment) return inherited!;
    const { eventId, line, phase } = moment;
    const clock = base.clocks.find(c => c.id === line);
    const e = board.events.find(e => e.id === eventId && e.progress !== "discarded");
    const slot = e && onLine(e, line);
    if (board.uncertainEvents?.includes(eventId)) return "所选时点的事件条件未定";
    if (!e || !clock || !slot || unscheduled(slot) || slot.timeConflict)
      return board.excludedEvents?.includes(eventId) ? "本路线不经过所选时点" : "所选时点待核对";
    return new Map([[line, { point: {
      stamp: { id: "", timelineId: line, mode: clock.mode, name: clock.name, value: "", eventId, phase },
      label: eventTime(slot, clock, phase), title: doc.title, docId: doc.id, name: clock.name, pos: 0,
    } }]]);
  }, [base, board, doc.id, doc.title, inherited, issue, moment]);
  // timesAt returns the same clock map until a boundary is crossed. Share
  // one projection between public facts and knowledge at that exact point.
  const state = useMemo(() => typeof times === "string" || !times.size ? undefined :
    snapshot(board, timeMoments(times)), [board, times]);
  if (typeof times === "string") return <small className="sc-caution">{times}</small>;
  const sources = new Set<string>();
  const skipped = new Set<string>();
  for (const id of recall) {
    if (board.events.some(e => e.id === id && e.progress !== "discarded")) sources.add(id);
    else skipped.add(id);
  }
  if (range && !recall.length) {
    const { positions } = sceneIndex(live);
    for (const [i, p] of chapter.points.entries()) {
      if (p.pos < positions[range.start] || p.pos >= positions[range.end] || !p.stamp.eventId) continue;
      if (chapter.states[i].get(p.stamp.timelineId)?.point === p && !p.warning) sources.add(p.stamp.eventId);
    }
  }
  const title = (id: string) => base.events.find(e => e.id === id)?.title ?? "事件已失效";
  const points = [...times.values()].map(t => t.point);
  const problem = !points.length ? "讲述时点未指定，可临时选择一个事件核对。"
    : board.orderWarning || points.find(p => p.warning)?.warning
      || (points.some(p => {
        const { eventId, timelineId, mode } = p.stamp;
        if (!eventId) return mode === "free" || mode === "custom" || !validValue(mode, p.stamp.value);
        const e = board.events.find(e => e.id === eventId);
        const slot = e && onLine(e, timelineId);
        return !slot || unscheduled(slot) || slot.timeConflict;
      }) ? "当前时间缺少可比较的依据，请选择已安排的事件。" : "");
  const rows = problem ? [] : povCheck({ view: "limited", pov: person.id },
    board, times, sources, base, state);
  const facts = problem || board.uncertainEvents?.length ? [] :
    cardState(board, times, person.id, docs, state).facts.slice(0, 3);
  const stamp = !problem && points.length === 1 ? points[0].stamp : undefined;
  return <>
    {points.map(p => <span key={p.stamp.timelineId}>{moment ? "临时时点" : "讲述时点"} · {p.label}
      {p.docId !== doc.id && <small>（承接《{p.title}》）</small>}</span>)}
    {[...skipped].map(id => <small className="sc-caution" key={id}>
      {title(id)} · {board.uncertainEvents?.includes(id) ? "事件条件未定" : "本路线未经过此事件"}，未纳入核对
    </small>)}
    {facts.map((fact, i) => <span key={i}>{fact}</span>)}
    {problem ? <small className="sc-caution">{problem}</small> :
      rows.length ? rows.map(({ id, title: name, label, reason, evidence, eventIds }) =>
        <div key={id} className="sc-evidence">
          <span className={label === "已知情" ? "sc-known" : "sc-caution"}>{label}</span> · {name}
          {reason && <small>{reason}</small>}
          <small>关联事件 · {eventIds.map(title).join("、")}</small>
          {evidence?.event ? <button onClick={() => event(evidence.event!.id)}>
            依据 · {evidence.event.title} · {phases[evidence.fact.phase ?? "after"]} ↗
          </button> : evidence && <small>依据 · 初始资料</small>}
        </div>) : <small>此处暂无可核对的关联信息。</small>}
    {stamp ? <button onClick={() => relations(person.id, route, stamp.eventId
      ? { ...stamp, phase: stamp.phase ?? "during" } : stamp)}>查看关系与知情记录 ↗</button> :
      <small>请临时选择一个明确时点后再查看知情记录。</small>}
  </>;
}

export default function Perspective(props: Props) {
  const { story, editor, doc, docs, range, edit, event, source } = props;
  const { board, inspectRoute } = story;
  const { doc: live, selection } = editor.state;
  const { from, to } = selectedContent(selection);
  const scene = range?.scene;
  const [viewer, choose] = useState("");
  const [route, pick] = useState("");
  const [moment, at] = useState<Moment>();
  const original = scene?.view === "limited" ? scene.pov : undefined;
  const person = docs.find(d => d.id === (viewer || original));
  const problem = person ? povProblem(person) : viewer || original ? povProblem() : undefined;
  const scope = scopeAt(editor);
  const people = useMemo(() => docs.filter(d => !povProblem(d)).map(documentChoice), [docs]);
  const spans = useMemo(() => board ? recallSpans(live, doc.id, board) : [], [live, doc.id, board]);
  const [anchorSelection, showAnchors] = useState<typeof editor.state.selection>();
  const whole = !!range && anchorSelection === editor.state.selection;
  const matching = source ? spans.filter(s => s.eventId === source.eventId && s.excerpt === source.excerpt)
    : spans.filter(s => s.from <= from && from < s.to && to <= s.to);
  const recall = whole ? [] : [...new Set(matching.map(s => s.eventId))];
  const partial = !source && !whole && from !== to &&
    spans.some(s => s.from < to && s.to > from && (s.from > from || s.to < to));
  const boundary = selectionProblem(editor, source ? matching[0] : undefined) || (partial ? "选区跨过回忆范围" : "");
  const catalog = board?.branches?.routes ?? [];
  const options = scope.kind === "routes" ? catalog.filter(r => scope.ids.includes(r.id)) : catalog;
  const selected = options.find(r => r.id === route)?.id ?? "";
  const multiple = scope.kind === "routes" && scope.ids.length > 1;
  const single = scope.kind === "routes" && scope.ids.length === 1 ? scope.ids[0] : "";
  const requested = single || selected;
  useEffect(() => {
    if (!requested || scope.kind === "routes") return;
    inspectRoute(requested);
    return () => inspectRoute("");
  }, [inspectRoute, requested, scope.kind]);
  const moments = useMemo(() => board?.events.flatMap(e => e.progress === "discarded" ? [] :
    schedules(e).filter(s => !unscheduled(s)).map(slot => ({
      id: JSON.stringify([e.id, slot.timelineId]), label: e.title,
      detail: board.clocks.find(c => c.id === slot.timelineId)?.name,
    }))) ?? [], [board]);
  const branched = !!(board?.branches?.nodes.length || board?.branches?.overrides.length);
  const implicit = (scope.kind === "common" && !branched) ||
    (scope.kind === "event" && !hasRouteStructure(board?.branches));
  const ids = requested ? [requested] : multiple ? [...new Set(scope.ids)] :
    implicit ? [""] : [];
  const routeIssue = scope.kind === "pending" ? "此处的路线待确定。" :
    !ids.length ? (options.length ? "请先选择一条路线核对。" : "请先在剧情结构中保存适用的路线。") : "";
  return (
    <section className="sc-pov" aria-label="人物视角核对">
      <strong>{viewer ? "临时核对" : "光标处"} · {person ? person.title + "的视角" : "人物视角核对"}</strong>
      {range && matching.length > 0 && <button onClick={() => showAnchors(whole ? undefined : editor.state.selection)}>
        {whole ? "返回回忆核对" : "核对本场锚点"}
      </button>}
      {recall.map(id => <button key={id} onClick={() => event(id)}>
        所述事件 · {board?.events.find(e => e.id === id)?.title} ↗
      </button>)}
      {problem && <small className="sc-caution">{problem}</small>}
      {person && person.kind === "setting" && edit && problem &&
        <button onClick={() => edit(person)}>查看设定 ↗</button>}
      <details open={!original && (!range || recall.length > 0) ? true : undefined}>
        <summary>临时切换人物或时点{viewer || moment ? " · 已切换" : ""}</summary>
        <SearchSelect label="临时核对人物" empty={original ? "使用场景视角" : "选择核对人物"}
          options={people} value={viewer} change={choose} />
        <SearchSelect label="临时核对时点" empty="使用正文位置的时间"
          options={moments} value={moment ? JSON.stringify([moment.eventId, moment.line]) : ""}
          change={value => {
            if (!value) return at(undefined);
            const [eventId, line] = JSON.parse(value);
            at({ eventId, line, phase: "after" });
          }} />
        {moment && <select aria-label="临时核对阶段" value={moment.phase}
          onChange={e => at({ ...moment, phase: e.target.value as Phase })}>
          {Object.entries(phases).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>}
        <small>只影响本次查看。场景视角可能与说话人不同。</small>
      </details>
      {!single && scope.kind !== "pending" && !!options.length &&
        <select aria-label="核对剧情路线" value={selected} onChange={e => pick(e.target.value)}>
          <option value="">{multiple ? "逐条对照所选路线" : branched ? "选择核对路线" : "按正文核对"}</option>
          {options.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>}
      {(viewer || moment || selected) && <button onClick={() => { choose(""); at(undefined); pick(""); }}>恢复原视角与时点</button>}
      {source && !matching.length ? <small className="sc-caution">所选来源已变化，请回到时间线核实。</small>
        : boundary ? <small className="sc-caution">{boundary}，请点到具体一句再核对。</small>
        : !board ? <small>时间线暂不可用</small>
        : person && !problem && (routeIssue ? <small>{routeIssue}</small> : ids.map(id => {
          const view = story.routes.get(id);
          const projection = view?.board ?? (!id && !branched ? board : undefined);
          const chapter = (view?.chapters ?? story.chapters).get(doc.id);
          const name = catalog.find(r => r.id === id)?.name;
          return <div className="sc-lane" key={id}>
            {id && <strong>{name ?? "路线已失效"}</strong>}
            {projection && chapter && (!id || name) ?
              <Lane {...props} base={board} board={projection} chapter={chapter}
                person={person} moment={moment} recall={recall} /> :
              <small>{story.loading(id) ? "正在核对路线…" : "路线资料不可用，请刷新后核对。"}</small>}
          </div>;
        }))}
      {person && !problem && <small>无知情记录不代表明确不知情。请保留推测或有意透露的可能。</small>}
    </section>
  );
}
