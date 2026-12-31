import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { ClipboardCopy, Eye, FileText, LockKeyhole, RefreshCw } from "lucide-react";
import type { AuditSourceStatus } from "../lib/audit";
import { hasRouteStructure, type Scope } from "../lib/branches";
import type { ProjectDocument } from "../lib/project-api";
import { contentBounds, selectedContent } from "../lib/routeCheck";
import { perspectiveProblem, perspectiveTimes } from "../lib/sceneContext";
import { sceneAt } from "../lib/scenes";
import { povProblem } from "../lib/settings";
import { pastEvents, phases, storyTime, timesAt } from "../lib/storyTime";
import { schedules, unscheduled } from "../lib/timeline";
import { eventMaterials, knownMaterials, settingMaterials, writingEventLabels, writingText, type Material, type WritingSeed } from "../lib/writingContext";
import { routeProblem, selectionProblem } from "./recall";
import { scopeAt, useRouteView } from "./RouteScope";
import SearchSelect, { documentChoice } from "./SearchSelect";
import type { StoryModel } from "./StoryTime";
import "../styles/writingContext.css";

export type WritingSource = {
  story: Pick<StoryModel, "board" | "editor" | "timelineCurrent">;
  bodies: ProjectDocument[];
  brief: string;
  briefStatus?: "ready" | "loading" | "failed";
  briefCurrent?: () => boolean;
  refreshBrief?: () => void;
};
type Props = {
  projectId: string;
  documents: ProjectDocument[];
  active?: ProjectDocument;
  source: WritingSource;
  seed?: WritingSeed;
  status?: AuditSourceStatus;
  refresh?: () => void;
  ready: () => boolean;
};

// Capture the actual editor positions once. Repeated phrases must not resolve
// to the first occurrence, and leaf labels, markup and asset URLs stay local.
function capture(active?: ProjectDocument, editor?: Editor) {
  if (!editor || editor.isDestroyed || active?.kind !== "body" || active.recovery) return;
  const { doc, selection } = editor.state;
  const { $from, empty } = selection;
  const bounds = empty && $from.parent.isTextblock
    ? { from: $from.start(), to: $from.end() }
    : selection;
  const text = doc.textBetween(bounds.from, bounds.to, "\n", n => n.type.name === "hardBreak" ? "\n" : "");
  const problem = selectionProblem(editor, bounds);
  // A paragraph excerpt is wider than its cursor. Resolve its own first
  // effective node only after checking all content has a single scope.
  const paragraph = empty && !!text.trim() && !problem;
  const from = paragraph
    ? contentBounds(doc, bounds.from, bounds.to).from
    : selectedContent(selection).from;
  const scene = sceneAt(doc, from)?.scene;
  const scope = paragraph ? scopeAt(editor, from) : scopeAt(editor);
  return {
    doc, id: active.id, content: active.content, scope,
    viewer: scene?.view === "limited" ? scene.pov : "",
    pos: from + (doc.nodeAt(from)?.type.name === "timeAnchor" ? 1 : 0),
    text: text.trim() ? text : "", label: empty ? "光标所在段落" : "正文选区",
    problem, empty,
  };
}

function useWritingView(props: Props) {
  const { projectId, active, source: { story, bodies }, seed, documents } = props;
  const { board: base, editor } = story;
  const [origin] = useState(() => capture(active, editor));
  const subscribe = useCallback((changed: () => void) => {
    if (!editor || editor.isDestroyed) return () => {};
    editor.on("transaction", changed);
    return () => { editor.off("transaction", changed); };
  }, [editor]);
  const live = useSyncExternalStore(subscribe, () => editor && !editor.isDestroyed ? editor.state.doc : null);
  const moved = !!origin && (active?.id !== origin.id || active.content !== origin.content || !live?.eq(origin.doc));
  const [viewer, chooseViewer] = useState(seed?.viewer ?? origin?.viewer ?? "");
  const [moment, chooseMoment] = useState(seed?.moment);
  const scope: Scope = origin?.scope ?? { kind: "common" };
  const routes = (base?.branches?.routes ?? []).filter(r => scope.kind !== "routes" || scope.ids.includes(r.id));
  const initialRoute = scope.kind === "routes" && scope.ids.length === 1 ? scope.ids[0] : "";
  const route = useRouteView(projectId, base, initialRoute || seed?.route);
  const selectedRoute = routes.find(r => r.id === route.id);
  const needsRoute = hasRouteStructure(base?.branches) || scope.kind === "routes" || scope.kind === "node";
  const board = useMemo(() => {
    if (route.id) return route.result && {
      ...route.result.board, projectedRoute: route.id, projectedNodes: route.result.run,
    };
    return needsRoute ? undefined : base;
  }, [base, route.id, route.result, needsRoute]);
  // For a cursor, the paragraph may cross a boundary even though the cursor
  // itself is unambiguous. A mixed selection has no single point of view.
  const mixed = origin && !origin.empty && origin.problem;
  const issue = mixed || route.error || (route.waiting ? "正在核对路线…" :
    needsRoute && !selectedRoute ? routes.length ? "请选择一条适用的剧情路线。" : "暂无可核对的命名路线。" :
    board && routeProblem(scope, board));
  const person = documents.find(d => d.id === viewer && !d.recovery);
  const invalid = viewer ? povProblem(person) : "";
  const inherited = useMemo(() => {
    if (!board || !origin || moved) return;
    return timesAt(storyTime(bodies, board).get(origin.id), origin.pos);
  }, [bodies, board, origin, moved]);
  const { status } = props;
  const times = useMemo(() => {
    if (!board || issue || moved || (status && status !== "ready")) return;
    return moment ? perspectiveTimes(board, active, moment) : inherited;
  }, [board, issue, moved, active, moment, inherited, status]);
  const reason = typeof times === "string" ? times : board && times ? perspectiveProblem(board, times) :
    "可选择一个已安排的事件作为时点。";
  const resolved = !reason && typeof times !== "string" ? times : undefined;
  const eventLabel = useMemo(() => writingEventLabels(board), [board]);
  const { known, needsReview } = useMemo(() => board && base && person && !invalid && resolved
    ? knownMaterials(person, board, resolved, base, eventLabel) : { known: [], needsReview: false },
    [board, base, person, invalid, resolved, eventLabel]);
  const events = useMemo(() => board && resolved ? pastEvents(board, resolved)
    .filter(e => !board.excludedEvents?.includes(e.id) && !board.uncertainEvents?.includes(e.id) && !unscheduled(e)) : [],
    [board, resolved]);
  const moments = useMemo(() => board?.events.flatMap(e =>
    e.progress === "discarded" || board.excludedEvents?.includes(e.id) || board.uncertainEvents?.includes(e.id) ? [] :
      schedules(e).filter(s => !unscheduled(s)).map(slot => ({
        id: JSON.stringify([e.id, slot.timelineId]), label: e.title, detail: eventLabel(e, slot).detail,
      }))) ?? [], [board, eventLabel]);
  const focus = [
    person && !invalid && "人物 · " + person.title,
    selectedRoute && "路线 · " + selectedRoute.name,
    ...[...(resolved?.values() ?? [])].map(({ point }) => point.name + " · " + point.label),
  ].filter(Boolean).join("\n");
  return { origin, moved, viewer, chooseViewer, moment, chooseMoment, route, routes, needsRoute, issue, invalid,
    board, reason, known, needsReview, events, eventLabel, moments, focus };
}

type Basket = { revision: string; items: Material[] };

export default function WritingContext(props: Props) {
  const { source, documents, status, refresh, ready } = props;
  const view = useWritingView(props);
  const { origin, route, viewer, moment, board, known, events, eventLabel } = view;
  const [task, setTask] = useState("");
  const [reserved, reserve] = useState("");
  const [held, hold] = useState(false);
  const [selected, select] = useState<Basket>();
  const [setting, pickSetting] = useState("");
  const [event, pickEvent] = useState("");
  const [message, notify] = useState<{ preview: string; text: string }>();
  const [copying, copyingNow] = useState(false);
  const settings = useMemo(() => documents.filter(d => d.kind === "setting" && !d.recovery), [documents]);
  const people = useMemo(() => settings.filter(d => !povProblem(d)).map(documentChoice), [settings]);
  const options = useMemo(() => settings.map(documentChoice), [settings]);
  const eventChoices = useMemo(() => events.map(e => ({
    id: e.id, label: e.title, detail: eventLabel(e).detail,
  })), [events, eventLabel]);
  const chosenSetting = settings.find(d => d.id === setting);
  const chosenEvent = events.find(e => e.id === event);
  // Approval is local to the shown version. Never replace checked text with
  // updated fields, even when an external edit has kept their original IDs.
  const revision = useMemo(() => JSON.stringify([source.story.board?.revision, source.brief,
    source.bodies.map(d => [d.id, d.revision]), settings.map(d => [d.id, d.revision ?? d.setting, d.title])]),
    [source.story.board?.revision, source.bodies, settings, source.brief]);
  const expired = selected && selected.revision !== revision && selected.items.length > 0;
  const unavailable = status === "workspaceFailed" || status === "failed";
  const briefFailed = source.briefStatus === "failed";
  const blocked = view.moved ? "正文已变化，请返回正文重新定位。"
    : unavailable ? "资料读取失败，已暂停预览和复制。" :
      status === "loading" ? "正在刷新资料…" :
      briefFailed ? "项目创作说明读取失败，已暂停预览和复制。" :
      source.briefStatus === "loading" ? "正在更新项目创作说明…" :
      expired ? "资料已更新，请清除旧选择后重新勾选。创作要求和预留说明会保留。" :
      route.missing ? "所选剧情路线已失效，请重新选择适用路线。" :
        route.error || (route.waiting ? "正在核对路线…" : "");
  const items = expired ? [] : selected?.items ?? [];
  const preview = blocked ? "" : writingText(items, task, reserved, held);
  const checked = (id: string) => items.some(i => i.id === id);
  function reset() {
    select(undefined);
    pickEvent("");
    pickSetting("");
    notify(undefined);
  }
  function toggle(item: Material) {
    select({ revision, items: checked(item.id) ? items.filter(i => i.id !== item.id) : [...items, item] });
    notify(undefined);
  }
  function choice(item: Material, label?: string) {
    return <label className="wc-choice" key={item.id}>
      <input type="checkbox" checked={checked(item.id)} disabled={!!blocked}
        aria-label={label} onChange={() => toggle(item)} />
      <span>{item.text}</span>
    </label>;
  }
  async function copy() {
    if (copying || !preview) return;
    const editor = source.story.editor;
    if (!ready() || !source.story.timelineCurrent() || source.briefCurrent?.() === false ||
      (origin && (!editor || editor.isDestroyed || !editor.state.doc.eq(origin.doc)))) {
      notify({ preview, text: "资料正在变化，请重新核对预览后再复制。" });
      return;
    }
    copyingNow(true);
    try {
      await navigator.clipboard.writeText(preview);
      notify({ preview, text: "已复制到剪贴板，未发送给 AI。" });
    } catch {
      notify({ preview, text: "无法访问剪贴板，请选中预览文字手动复制。" });
    } finally {
      copyingNow(false);
    }
  }
  // An author may quote common prose before saving any named route. Only
  // character knowledge and event history need a projection in that case.
  const common = origin?.scope.kind === "common" && !route.id;
  const excerptIssue = origin?.problem || (!common && view.issue);
  const manual = setting && chosenSetting ? settingMaterials(chosenSetting) : [];
  const extra = chosenEvent ? eventMaterials(chosenEvent, eventLabel(chosenEvent).suffix) : [];
  const otherRefs = items.filter(i => i.kind === "reference" && ![...manual, ...extra].some(x => x.id === i.id));
  return <div className="writing-context" onChange={() => notify(undefined)}>
    <div className="wc-form">
      <h3>准备创作资料</h3>
      <p>只复制你填写和勾选的内容。关闭审阅中心后清空。</p>
      <label className="wc-field">本次创作要求
        <textarea rows={2} value={task} onChange={e => setTask(e.target.value)}
          placeholder="例如，帮我检查这段对白是否提前透露了真相。" />
      </label>
      <section>
        <strong>人物与时点</strong>
        <div className="wc-fields">
          <div className="wc-field">人物视角
            <SearchSelect label="创作视角人物" value={viewer} options={people} empty="不指定人物"
              change={id => { reset(); view.chooseViewer(id); }} />
          </div>
          {(view.needsRoute || route.id) && <div className="wc-field">剧情路线
            <SearchSelect label="创作剧情路线" value={route.id} empty="选择路线" options={view.routes.map(r => ({ id: r.id, label: r.name }))}
              change={id => { reset(); route.set(id); }} />
          </div>}
          <div className="wc-field">故事时点
            <SearchSelect label="创作故事时点" value={moment ? JSON.stringify([moment.eventId, moment.line]) : ""}
              empty="跟随正文位置" disabled={!board} options={view.moments}
              change={value => {
                reset();
                if (!value) return view.chooseMoment(undefined);
                const [eventId, line] = JSON.parse(value);
                view.chooseMoment({ eventId, line, phase: "after" });
              }} />
          </div>
          {moment && <label className="wc-field">阶段
            <select aria-label="创作时点阶段" value={moment.phase}
              onChange={e => { reset(); view.chooseMoment({ ...moment, phase: e.target.value as keyof typeof phases }); }}>
              {Object.entries(phases).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>}
        </div>
        {view.invalid && <p className="wc-warn">{view.invalid}</p>}
        {!blocked && (view.issue || view.reason) && <p className="wc-warn">{view.issue || view.reason}</p>}
        {!blocked && !view.issue && view.focus && choice({ id: "focus", kind: "focus", text: view.focus }, "附上人物、路线与时点")}
        <small>切换人物、路线或时点会清空勾选，保留填写的要求。</small>
      </section>

      <section>
        <strong><FileText size={15} />{origin?.label ?? "正文摘录"}</strong>
        {!origin?.text ? <p>先在正文选中文字，或将光标放在要引用的段落中。</p>
          : <>
            {held ? <p>原文已预留，复制时只附预留约束。</p> :
              excerptIssue ? <p className="wc-warn">{origin.problem && origin.problem !== view.issue ? origin.problem + "，" : ""}请分段选择或核对路线后附上原文。</p> :
                choice({ kind: "excerpt", id: "excerpt", text: origin.text }, "附上正文摘录")}
            <label className="wc-hold">
              <input type="checkbox" checked={held} onChange={e => {
                if (checked("excerpt")) select({ revision, items: items.filter(i => i.kind !== "excerpt") });
                hold(e.target.checked);
              }} />
              这段留给我写，不附原文
            </label>
          </>}
        <label className="wc-field"><span><LockKeyhole size={14} />作者预留说明（可选）</span>
          <textarea rows={2} value={reserved} onChange={e => reserve(e.target.value)}
            placeholder="只写范围，例如，重逢时的第一句对白由我亲自写。" />
        </label>
        <small>预留只提醒 AI，不会锁定原稿或改变 MCP 权限。长期约定可写在「项目设置 → 创作说明」。</small>
      </section>

      <details>
        <summary>人物已知与来源 · {known.length}</summary>
        {blocked || view.issue || view.reason ? <p>请先核对人物、路线和时点。</p> :
          !viewer ? <p>选择人物后，可逐条勾选已知信息。</p> :
          <>
            {view.needsReview && <p>部分知情依据待核对，已从可选资料中排除。请检查事件的先后关系和生效阶段。</p>}
            {known.length ? known.map(item => choice(item)) : !view.needsReview &&
              <p>暂无可确认的知情资料。仅有线索、已结束或依据不明的记录不会列入。</p>}
          </>}
      </details>
      <details>
        <summary>参考设定与事件</summary>
        <p>简介、属性和事件说明可能包含剧透，请逐项确认。它们不代表人物已知。</p>
        <SearchSelect label="参考设定" options={options} value={setting} empty="选择参考设定" change={pickSetting} />
        {manual.map(item => choice(item))}
        <SearchSelect label="参考事件" options={eventChoices} value={event} empty="选择参考事件" change={pickEvent} />
        {extra.map(item => choice(item))}
        <small>仅列出在当前路线和时点能确认已发生的事件。</small>
        {!!otherRefs.length && <><strong>其他已选参考</strong>{otherRefs.map(item => choice(item))}</>}
      </details>
      {!briefFailed && source.briefStatus !== "loading" && source.brief.trim() && <details>
        <summary>项目创作说明</summary>
        {choice({ id: "brief", kind: "brief", text: source.brief }, "附上项目创作说明")}
      </details>}
    </div>
    <div className="wc-preview">
      <div className="wc-bar">
        <strong><Eye size={16} />复制预览</strong>
        <small>{preview.length} 字符</small>
        <button disabled={!items.length && !expired} onClick={reset}>清空勾选</button>
      </div>
      {blocked ? <div className="wc-empty" role="alert">
        <span>{blocked}</span>
        {expired && <button className="review-outline" onClick={reset}>清除旧选择</button>}
        {briefFailed && !unavailable && source.refreshBrief ?
          <button className="review-outline" onClick={source.refreshBrief}><RefreshCw size={14}/>重新读取创作说明</button>
          : (unavailable || route.error) && refresh &&
          <button className="review-outline" onClick={refresh}><RefreshCw size={14}/>重新读取</button>}
      </div> : preview ?
        <textarea className="wc-output" aria-label="创作资料复制预览" value={preview} readOnly /> :
        <div className="wc-empty"><FileText size={28} /><strong>还没有要复制的内容</strong>
          <span>填写创作要求或勾选资料后，在这里核对将交给 AI 的完整文字。</span></div>}
      <p>只写入剪贴板。已获授权的 AI 仍可通过 MCP 读取其他资料。</p>
      {!blocked && message?.preview === preview && <small role="status">{message.text}</small>}
      <button className="memory-primary" disabled={!preview || copying} onClick={() => void copy()}>
        <ClipboardCopy size={16} />复制创作资料
      </button>
    </div>
  </div>;
}
