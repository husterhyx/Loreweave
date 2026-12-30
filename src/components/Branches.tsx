import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  GitBranch,
  LayoutGrid,
  Link2,
  PenLine,
  Plus,
  Save,
  X,
} from "lucide-react";
import {
  dependencies,
  emptyStory,
  kinds,
  leaves,
  newNode,
  previewRoute,
  statuses,
  uid,
  upsert,
  withoutNode,
  type BranchNode,
  type Choices,
  type Link,
  type Point,
  type Projection,
  type Story,
} from "../lib/branches";
import { timelineApi, unscheduled, type Board } from "../lib/timeline";
import { activeEvents, labels, snapshot, describe } from "../lib/relations";
import { plainText } from "../lib/reviews";
import type { ProjectDocument } from "../lib/project-api";
import BranchCanvas, { symbols } from "./BranchCanvas";
import { NodeForm, OptionPicker, RouteTime, useRouteTimeDrafts } from "./BranchForms";
import SearchSelect from "./SearchSelect";
import "../styles/branchStructure.css";
type Props = {
  audit?: import("../lib/audit").AuditLink;
  seed?: import("../lib/audit").AuditPreview;
  projectId: string;
  active: boolean;
  board: Board;
  docs: ProjectDocument[];
  close: () => void;
  ready: () => boolean;
  saved: () => void;
  openEvent: (id: string) => void;
  locate: (id: string, q: string) => void;
};
type Form = "group" | "rename" | "node" | "link" | "route" | "delete" | "removeGroup" | "removeRoute";
export default function Branches({
  projectId,
  active,
  board,
  docs,
  close,
  ready,
  saved,
  locate,
  openEvent,
  audit,
  seed,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [local, refresh] = useState(board);
  const [formBase, freeze] = useState<Board>();
  const data = formBase ?? local;
  const s = data.branches ?? emptyStory;
  const [nodeQuery, searchNode] = useState("");
  const [groupId, show] = useState(s.groups[0]?.id ?? "");
  const group = s.groups.find((g) => g.id === groupId);
  const [selected, pick] = useState("");
  const [jump, focus] = useState<{ id: string }>();
  const node = s.nodes.find((n) => n.id === selected);
  const [preview, play] = useState(false);
  const [routeId, choose] = useState("");
  const route = s.routes.find((r) => r.id === routeId);
  // A named route owns its answers. Never replay an old copy over a newer
  // board. Only temporary paths need independent editing state.
  const [temporary, answer] = useState<Choices>({});
  const choices = route?.choices ?? temporary;
  const missingRoute = !!routeId && !route;
  const [response, display] = useState<{ projection: Projection; routeId: string; choices: Choices }>();
  const simulation =
    !missingRoute && response?.choices === choices &&
    response.routeId === routeId &&
    response.projection.board.revision === data.revision
      ? response.projection
      : undefined;
  const run = preview ? simulation?.run : undefined;
  const [form, edit] = useState<Form>();
  const [draft, setDraft] = useState<BranchNode>();
  const [edge, connect] = useState<Link>();
  const [name, rename] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [previewError, reportPreview] = useState("");
  const timeDrafts = useRouteTimeDrafts();
  const [discard, ask] = useState(false);
  const aside = useRef<HTMLElement>(null);
  const isNew = !!draft && !s.nodes.some((n) => n.id === draft.id);
  const events = useMemo(() => new Map(data.events.map((e) => [e.id, e])), [data]);
  const event = events.get(node?.eventId ?? "");
  const title = (n: BranchNode) => events.get(n.eventId ?? "")?.title || n.title;
  const groupName = (id: string) => s.groups.find((g) => g.id === id)?.name;
  const selectedEvent = simulation?.board.events.find((e) => e.id === event?.id);
  // Shared dates can be different from the named route's projected dates.
  const displayedEvent = preview ? selectedEvent : event;
  const names = useMemo(() => labels(data, docs), [data, docs]);
  const activeFacts = useMemo(() => {
    if (!simulation || !preview) return;
    const b = simulation.board;
    if (selectedEvent) {
      if (!selectedEvent.timelineId || unscheduled(selectedEvent)) return;
      return snapshot(b, [
        { eventId: selectedEvent.id, timelineId: selectedEvent.timelineId, phase: "after" },
      ]);
    }
    if (node?.kind !== "ending" || run?.status[node.id] !== "reached") return;
    // Use the final scheduled change on each clock, never storage order.
    return snapshot(
      b,
      b.clocks.flatMap(({ id }) => {
        const last = activeEvents(b, id)
          .filter((e) => e.changes?.length && !unscheduled(e))
          .at(-1);
        return last ? [{ timelineId: id, eventId: last.id, phase: "after" as const }] : [];
      }),
    );
  }, [simulation, preview, selectedEvent, node, run]);
  useLayoutEffect(() => {
    if (!active) return;
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, [active]);
  useEffect(() => {
    refresh(board);
  }, [board]);
  useEffect(() => {
    if (!preview || !active || missingRoute) {
      reportPreview("");
      return;
    }
    let valid = true;
    previewRoute(projectId, routeId, choices)
      .then((result) => {
        if (!valid) return;
        if (result.board.revision !== data.revision) {
          display(undefined);
          reportPreview("资料已有更新，请重新打开剧情结构。");
        } else {
          display({ projection: result, routeId, choices });
          reportPreview("");
        }
      })
      .catch((e) => {
        if (valid) {
          display(undefined);
          reportPreview(String(e));
        }
      });
    return () => {
      valid = false;
    };
  }, [projectId, active, preview, data.revision, choices, routeId, missingRoute]);
  useLayoutEffect(() => {
    if (aside.current) aside.current.scrollTop = 0;
  }, [selected, form, groupId, preview]);
  function select(n?: BranchNode, center = false) {
    if (form || busy) return;
    pick(n?.id ?? "");
    fail("");
    if (n) {
      show(n.groupId);
      if (center) focus({ id: n.id });
    }
  }
  useEffect(() => {
    if (!seed) return;
    play(true);
    choose(seed.routeId ?? "");
    answer(seed.routeId ? {} : seed.choices);
    searchNode("");
    const n = board.branches?.nodes.find((x) => x.id === seed.nodeId);
    if (n) {
      pick(n.id);
      show(n.groupId);
      focus({ id: n.id });
    }
  }, [seed]);
  function goGroup(id: string) {
    show(id);
    pick("");
    searchNode("");
    fail("");
  }
  function start(f?: Form) {
    freeze(f ? data : undefined);
    edit(f);
    rename(f === "rename" ? (group?.name ?? "") : "");
    ask(false);
    fail("");
  }
  function add(from?: BranchNode, pos?: Point) {
    if (form || !group || busy || preview) return;
    connect(from ? { from: from.id, to: "", optionId: from.options?.[0].id } : undefined);
    setDraft({ ...newNode(group.id, "event"), ...pos });
    start("node");
  }
  function openRoute(id: string) {
    choose(id);
    answer({});
    fail("");
  }
  async function save(next: Story, then?: () => void, newEventNode?: string) {
    if (busy) return;
    if (formBase && formBase.revision !== local.revision) {
      fail("资料已经更新。已保留当前表单，请核对后取消并重新编辑。");
      return;
    }
    if (!ready()) {
      fail("请先保存正文或等待同步完成");
      return;
    }
    wait(true);
    fail("");
    try {
      const res = await timelineApi.save(projectId, data.revision, {
        type: "branches",
        story: next,
        newEventNode,
      });
      refresh(res);
      start();
      then?.();
      saved();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  function submit() {
    if (form === "group" || form === "rename") {
      const item = { id: form === "rename" ? group!.id : uid(), name: name.trim() };
      return save({ ...s, groups: upsert(s.groups, item) }, () => goGroup(item.id));
    }
    if (form === "removeGroup")
      return save({ ...s, groups: s.groups.filter((g) => g.id !== groupId) }, () => goGroup(""));
    if (form === "node" && draft) {
      if (draft.kind === "event" && !draft.eventId && !draft.title.trim()) {
        fail("请选择事件或填写新事件名称");
        return;
      }
      const links = edge ? [...s.links, { ...edge, to: draft.id }] : s.links;
      return save(
        { ...s, links, nodes: upsert(s.nodes, draft) },
        () => {
          pick(draft.id);
          focus({ id: draft.id });
        },
        draft.kind === "event" && !draft.eventId ? draft.id : undefined,
      );
    }
    if (form === "link" && edge) return save({ ...s, links: [...s.links, edge] });
    if (form === "delete" && node) {
      const next = withoutNode(s, node);
      return save(next, () => {
        pick("");
        const a = { ...temporary };
        delete a[node.id];
        answer(a);
      });
    }
    if (form === "route") {
      const item = { id: uid(), name: name.trim(), choices };
      return save({ ...s, routes: [...s.routes, item] }, () => openRoute(item.id));
    }
    if (form === "removeRoute")
      return save(
        {
          ...s,
          routes: s.routes.filter((r) => r.id !== routeId),
          overrides: s.overrides.filter((o) => o.routeId !== routeId),
        },
        () => openRoute(""),
      );
  }
  function move(n?: BranchNode, p?: Point) {
    if (form || busy || preview) return;
    void save({
      ...s,
      nodes: s.nodes.map((v) =>
        n ? (v === n ? { ...v, ...p } : v) : v.groupId === groupId ? { ...v, x: undefined, y: undefined } : v,
      ),
    });
  }
  function cancel() {
    if (busy) return;
    if (form === "node" && !discard) ask(true);
    else if (form) start();
    else close();
  }
  const reached = run?.order ?? [];
  const step = reached.indexOf(selected);
  const next = (i: number) =>
    select(
      s.nodes.find((n) => n.id === reached[i]),
      true,
    );
  const options = s.nodes.filter((n) => n.kind === "choice");
  const selectedFirst = !!node && node.kind !== "choice";
  const endings = s.nodes.filter((n) => n.kind === "ending");
  const status = (n: BranchNode) => run?.status[n.id];
  const statusText = (n: BranchNode) => (run ? statuses[run.status[n.id]] : "");
  const count = (id: string) => s.nodes.filter((n) => n.groupId === id);
  const heading = {
    group: "新建分支组",
    rename: "重命名分支组",
    node: isNew ? "添加节点" : "编辑节点",
    link: "连接已有节点",
    route: "另存路线",
    delete: "移除节点",
    removeGroup: "删除空组",
    removeRoute: "删除路线",
  };
  const previewChoices = (
    <div className="br-stack">
      <div className="br-row">
        <b>路线选择</b>
        <small>{run?.unanswered ? run.unanswered + " 项待选" : ""}</small>
      </div>
      {options.map((n) => {
        const paused = !!run && status(n) !== "reached";
        return (
          <div key={n.id} className={"br-answer" + (paused ? " paused" : "")}>
            <button className="br-target" onClick={() => select(n, true)}>
              {n.title}
              <ArrowUpRight size={12} />
            </button>
            {paused && (
              <small>
                {choices[n.id] ? "已暂存" : "未生效"} · {run?.reasons[n.id]?.[0]}
              </small>
            )}
            <div className="br-row">
              {n.options!.map((o) => (
                <button
                  key={o.id}
                  disabled={paused}
                  aria-pressed={choices[n.id] === o.id}
                  onClick={() => {
                    const next = { ...choices };
                    if (next[n.id] === o.id) delete next[n.id];
                    else next[n.id] = o.id;
                    answer(next);
                    choose("");
                    if (group) select(n, true);
                  }}
                >
                  {choices[n.id] === o.id && <Check size={13} />}
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {!options.length && <small>在结构编辑中添加选择，可预演不同的结果。</small>}
      {endings.length > 0 && (
        <>
          <b>可能的结局</b>
          {endings.map((n) => (
            <div key={n.id} className="br-result" data-status={status(n)}>
              <button onClick={() => select(n, true)}>
                <b>{n.title}</b>
                <span>{statusText(n)}</span>
              </button>
              {run?.reasons[n.id]?.map((reason, i) => <small key={i}>{reason}</small>)}
            </div>
          ))}
        </>
      )}
    </div>
  );
  const overview = (
    <section className="br-overview">
      <h2>全局总览</h2>
      <small>各组的选择可以共同影响同一个事件或结局。</small>
      <div className="br-grid">
        {s.groups.map((g) => {
          const list = count(g.id),
            deps = new Set(
              list.flatMap((n) => dependencies(s, n).map((dep) => dep.groupId)).filter((k) => k !== g.id),
            );
          return (
            <div key={g.id} className="br-group">
              <button className="br-target" onClick={() => goGroup(g.id)}>
                <GitBranch size={15} />
                <b>{g.name}</b>
                <ChevronRight size={14} />
              </button>
              <small>
                {list.length} 个节点 · {list.filter((n) => n.kind === "choice").length} 处选择
              </small>
              {Array.from(deps, (id) => (
                <button key={id} onClick={() => goGroup(id)}>
                  依赖「{groupName(id)}」↗
                </button>
              ))}
              <details open={list.length < 12}>
                <summary>选择与结局</summary>
                {list
                  .filter((n) => n.kind === "ending" || n.kind === "choice")
                  .map((n) => (
                    <button key={n.id} onClick={() => select(n, true)}>
                      {n.title}
                      <small>
                        {run
                          ? (n.options?.find((o) => o.id === choices[n.id] && status(n) === "reached")
                              ?.label ?? statusText(n))
                          : kinds[n.kind]}
                      </small>
                    </button>
                  ))}
              </details>
            </div>
          );
        })}
      </div>
      {!s.groups.length && (
        <div className="br-empty">
          <GitBranch size={36} />
          <b>把不同选择的后果画出来</b>
          <small>
            先为一段剧情命名，例如「神秘旅客」。
            <br />
            添加选择，再把各个选项接到事件或结局。
          </small>
          <button className="memory-primary" onClick={() => start("group")}>
            <Plus size={15} />
            新建第一个分支组
          </button>
        </div>
      )}
    </section>
  );
  const editor = form && (
    <>
      <div className="br-row">
        <b>{heading[form]}</b>
        <button aria-label="取消操作" onClick={cancel}>
          <X size={15} />
        </button>
      </div>
      {["group", "rename", "route"].includes(form) && (
        <label>
          名称
          <input
            autoFocus
            value={name}
            maxLength={64}
            placeholder={form === "route" ? "例如 灯火长明" : "例如 神秘旅客"}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
            }}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
      )}
      {form === "node" && draft && (
        <NodeForm
          data={{ board: data, story: s, docs }}
          value={draft}
          set={setDraft}
          link={edge}
          connect={connect}
        />
      )}
      {form === "link" && node && edge && (
        <>
          <OptionPicker
            node={node}
            value={edge.optionId}
            change={(optionId) => connect({ ...edge, optionId })}
          />
          <label>
            从「{title(node)}」继续到
            <SearchSelect
              label="目标节点"
              empty="选择后续节点"
              value={edge.to}
              options={s.nodes
                .filter((n) => n.id !== node.id)
                .map((n) => ({ id: n.id, label: title(n), detail: groupName(n.groupId) }))}
              change={(to) => connect({ ...edge, to })}
            />
          </label>
          <small>可以跨组连接。多条连线到达同一节点时，任意一条可达即可继续。</small>
        </>
      )}
      {form === "delete" && (
        <p>
          将移除「{node && title(node)}
          」和相关连线，保留事件库中的资料。后续节点若失去所有前置连线，会成为独立起点。
        </p>
      )}
      {form === "removeRoute" && <p>将删除「{route?.name}」及其独立时间。已关联的正文需重新选择路线。</p>}
      {form === "removeGroup" && <p>确认删除「{group?.name}」？</p>}
      {discard ? (
        <div className="br-row">
          <button className="br-danger" onClick={() => start()}>
            放弃修改
          </button>
          <button className="memory-primary" onClick={() => ask(false)}>
            继续编辑
          </button>
        </div>
      ) : (
        <div className="br-row br-submit">
          <button onClick={() => start()}>取消</button>
          <button disabled={busy} className="memory-primary" onClick={() => void submit()}>
            {form === "link" ? "连接" : form === "delete" || form.startsWith("remove") ? "确认移除" : "保存"}
          </button>
        </div>
      )}
    </>
  );
  const detail = node && (
    <>
      <div className="br-row">
        <b>
          {kinds[node.kind]} · {title(node)}
        </b>
        <button title="取消选中" onClick={() => pick("")}>
          <X size={13} />
        </button>
        {!preview && (
          <button
            onClick={() => {
              connect(undefined);
              setDraft(node);
              start("node");
            }}
          >
            <PenLine size={14} />
            编辑
          </button>
        )}
      </div>
      {run && (
        <div className="br-result" data-status={status(node)}>
          <b>{statusText(node)}</b>
          {run.reasons[node.id]?.map((reason, i) => <small key={i}>{reason}</small>)}
        </div>
      )}
      {audit && (
        <>
          {(node.kind === "merge" || event) && (
            <button
              className="br-outline"
              onClick={() => audit({ mode: "compare", nodeId: node.id, eventId: event?.id, focus: true })}
            >
              综合对照
            </button>
          )}
          <button
            className="br-outline"
            onClick={() => audit({ mode: "issues", nodeId: node.id, focus: true })}
          >
            寻找可达路线
          </button>
        </>
      )}
      {node.condition && (
        <div className="br-stack">
          <small>适用条件</small>
          {leaves(node.condition).map((r, i) => {
            const target = s.nodes.find((n) => n.id === r.nodeId || (r.eventId && n.eventId === r.eventId));
            return target ? (
              <button key={i} className="br-target" onClick={() => select(target, true)}>
                {groupName(target.groupId)} · {title(target)}{" "}
                {target.options?.find((o) => o.id === r.optionId)?.label} ↗
              </button>
            ) : (
              <small key={i}>
                {r.label ||
                  events.get(r.eventId ?? "")?.title ||
                  (r.kind === "pending" ? "待确定" : "前置动态资料")}{" "}
                {r.value}
              </small>
            );
          })}
        </div>
      )}
      {event && (
        <>
          <small>
            {displayedEvent ? (displayedEvent.start || "待安排") : simulation ? "本路线无可用时间" : "路线时间待核对"} {displayedEvent?.at} ·{" "}
            {event.sources.length} 处原文
          </small>
          {event.description && <p>{event.description}</p>}
          <button className="br-outline" onClick={() => openEvent(event.id)}>
            事件详情与原文关联 <ArrowUpRight size={14} />
          </button>
          {event.sources.map((a, i) => {
            const doc = docs.find((d) => d.id === a.documentId);
            const text = doc ? plainText(doc.content) : "";
            const index = a.excerpt ? text.indexOf(a.excerpt) : -1;
            return (
              <div key={i}>
                <small>
                  {doc?.title ?? "来源已丢失"} {a.excerpt && index < 0 ? "· 引用待核对" : ""}
                </small>
                <blockquote>{text.slice(Math.max(0, index - 32), Math.max(0, index) + 140)}</blockquote>
                <button disabled={!doc} onClick={() => locate(a.documentId, index >= 0 ? a.excerpt : "")}>
                  定位原文 ↗
                </button>
              </div>
            );
          })}
          {route && preview && (
            <RouteTime
              key={JSON.stringify([route.id, event.id])}
              event={event}
              board={data}
              routeId={route.id}
              drafts={timeDrafts}
              busy={busy}
              status={selectedEvent ? "ready" : simulation ? "unavailable" : "pending"}
              save={(overrides, done) => void save({ ...s, overrides }, done)}
            />
          )}
        </>
      )}
      {preview &&
        activeFacts &&
        (selectedEvent || (node.kind === "ending" && status(node) === "reached")) && (
          <details open>
            <summary>{selectedEvent ? "事件后的人物状态" : "路线最后一次变化后的状态"}</summary>
            {activeFacts.rows.map(({ fact }) => (
              <p key={fact.id}>{describe(fact, names)}</p>
            ))}
            {!!activeFacts.conflicts.size && <small>有同时变化或多时间线冲突待核对</small>}
            {!activeFacts.rows.length && !activeFacts.conflicts.size && <small>此时暂无动态资料。</small>}
          </details>
        )}
      {!preview && (
        <>
          {s.links
            .filter((l) => l.from === node.id || l.to === node.id)
            .map((l, i) => {
              const from = s.nodes.find((v) => v.id === l.from)!,
                other = l.from === node.id ? s.nodes.find((v) => v.id === l.to)! : from;
              return (
                <div key={i} className="br-row">
                  <button onClick={() => select(other, true)}>
                    {from.options?.find((o) => o.id === l.optionId)?.label}
                    {l.from === node.id ? " → " : " ← "}
                    {title(other)}
                    {other.groupId !== node.groupId ? " ↗" : ""}
                  </button>
                  <button
                    title="断开连线"
                    onClick={() => void save({ ...s, links: s.links.filter((v) => v !== l) })}
                  >
                    <X size={14} />
                  </button>
                </div>
              );
            })}
          {node.kind !== "ending" && (
            <>
              <button className="memory-primary" onClick={() => add(node)}>
                <Plus size={15} />
                添加后续节点
              </button>
              <button
                className="br-outline"
                onClick={() => {
                  connect({ from: node.id, to: "", optionId: node.options?.[0].id });
                  start("link");
                }}
              >
                <Link2 size={14} />
                连接已有节点
              </button>
            </>
          )}
          <button className="br-danger" onClick={() => start("delete")}>
            从结构图移除
          </button>
        </>
      )}
    </>
  );
  return (
    <dialog
      className="memory-center branches"
      aria-label="剧情结构"
      ref={modal}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <header>
        <GitBranch size={18} />
        <strong>剧情结构</strong>
        <div className="br-modes" inert={!!form || busy}>
          <button aria-pressed={!preview} onClick={() => play(false)}>
            <PenLine size={14} />
            结构编辑
          </button>
          <button disabled={!s.nodes.length} aria-pressed={preview} onClick={() => play(true)}>
            <Eye size={15} />
            路线预演
          </button>
        </div>
        <span />
        {preview && (
          <>
            <select
              aria-label="切换路线"
              value={routeId}
              disabled={!!form}
              onChange={(e) => openRoute(e.target.value)}
            >
              <option value="">临时路线</option>
              {missingRoute && <option disabled value={routeId}>原路线已移除，请重新选择</option>}
              {s.routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <button disabled={!!form || missingRoute} className="br-outline" onClick={() => start("route")}>
              <Save size={14} />
              另存路线
            </button>
          </>
        )}
        <button title="关闭剧情结构" disabled={busy} onClick={cancel}>
          <X size={18} />
        </button>
      </header>
      {(error || previewError) && (
        <div role="alert">
          {error || previewError}
          <button onClick={() => error ? fail("") : reportPreview("")}>知道了</button>
        </div>
      )}
      <div className="br-work">
        <nav aria-label="结构图" inert={!!form || busy}>
          <button aria-pressed={!group} onClick={() => goGroup("")}>
            <LayoutGrid size={15} />
            全局总览
          </button>
          <div className="br-row">
            <small>分支组</small>
            {!preview && (
              <button aria-label="新建分支组" onClick={() => start("group")}>
                <Plus size={15} />
              </button>
            )}
          </div>
          {s.groups.map((g) => (
            <button key={g.id} aria-pressed={group === g} onClick={() => goGroup(g.id)}>
              <GitBranch size={14} />
              {g.name}
              <b>{count(g.id).length}</b>
            </button>
          ))}
          {!preview && (
            <button className="br-outline" onClick={() => start("group")}>
              <Plus size={14} />
              新建分支组
            </button>
          )}
          {preview && <small>预演只在本地计算，不改写事件和人物资料。</small>}
        </nav>
        <div className="br-main" inert={!!form || busy}>
          {group && (
            <div className="br-bar">
              <strong>{group.name}</strong>
              {!preview && (
                <button title="重命名分支组" onClick={() => start("rename")}>
                  <PenLine size={14} />
                </button>
              )}
              <span />
              {!preview && (
                <button className="memory-primary" onClick={() => add()}>
                  <Plus size={14} />
                  添加节点
                </button>
              )}
              {preview && (
                <>
                  <button title="上一步" disabled={step <= 0} onClick={() => next(step - 1)}>
                    <ChevronLeft size={16} />
                  </button>
                  <small>
                    {step + 1} / {reached.length}
                  </small>
                  <button title="下一步" disabled={step + 1 >= reached.length} onClick={() => next(step + 1)}>
                    <ChevronRight size={16} />
                  </button>
                </>
              )}
            </div>
          )}
          <div className="br-map" hidden={!group}>
            <BranchCanvas
              story={s}
              title={title}
              group={groupId}
              active={active && !!group}
              selected={selected}
              select={select}
              audit={busy || form ? undefined : audit}
              preview={preview}
              run={run}
              jump={jump}
              add={add}
              move={move}
            />
          </div>
          {!group && overview}
          {group && (
            <div className="br-foot">
              {preview
                ? "高亮为经过的路线 · 虚线为未经过的路径"
                : "拖动画布平移 · 滚轮缩放 · 拖动节点固定位置"}
            </div>
          )}
        </div>
        <aside ref={aside} className="br-stack">
          {form ? (
            editor
          ) : (
            <>
              {preview && !selectedFirst && previewChoices}
              {node
                ? detail
                : !preview && (
                    <>
                      <b>{group ? "本组节点" : "剧情编排"}</b>
                      {group && count(group.id).length > 8 && (
                        <input
                          type="search"
                          placeholder="查找本组节点"
                          value={nodeQuery}
                          onChange={(e) => searchNode(e.target.value)}
                        />
                      )}
                      {group &&
                        count(group.id)
                          .filter((n) => title(n).toLowerCase().includes(nodeQuery.toLowerCase()))
                          .map((n) => {
                            const Icon = symbols[n.kind];
                            return (
                              <button key={n.id} className="br-target" onClick={() => select(n, true)}>
                                <Icon size={14} />
                                {title(n)}
                              </button>
                            );
                          })}
                      {group && !count(group.id).length && (
                        <button onClick={() => start("removeGroup")}>删除空组</button>
                      )}
                      <small>事件复用已有资料。选择决定接下来的走向，汇合后仍保留各路线的人物状态。</small>
                      <small>选中节点可连接已有事件，或点节点上的加号继续编排。</small>
                    </>
                  )}
              {preview && selectedFirst && previewChoices}
              {preview && <button onClick={() => openRoute("")}>清空预演选择</button>}
              {preview && route && (
                <button className="br-danger" onClick={() => start("removeRoute")}>
                  删除此路线
                </button>
              )}
            </>
          )}
        </aside>
      </div>
    </dialog>
  );
}
