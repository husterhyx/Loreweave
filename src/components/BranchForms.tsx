import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  initialRule,
  kinds,
  ruleNames,
  uid,
  type Rule,
  type BranchNode,
  type Story,
  type Link,
  type Override,
} from "../lib/branches";
import { describe, labels, worldOf } from "../lib/relations";
import { schedules, type Board, type StoryEvent } from "../lib/timeline";
import type { ProjectDocument } from "../lib/project-api";
import SearchSelect from "./SearchSelect";
import { symbols } from "./BranchCanvas";

type Data = { board: Board; story: Story; docs: ProjectDocument[] };
export function Condition({
  rule: r,
  change,
  data,
  node,
  depth = 0,
}: {
  rule: Rule;
  change: (r: Rule) => void;
  data: Data;
  node: BranchNode;
  depth?: number;
}) {
  const { board, story, docs } = data;
  const decisions = story.nodes.filter((v) => v.kind === "choice" && v.id !== node.id);
  const source = decisions.find((n) => n.id === r.nodeId);
  const facts = Array.from(
    new Map(
      [...worldOf(board).initial, ...board.events.flatMap((e) => e.changes || [])].map((f) => [f.id, f]),
    ).values(),
  );
  const names = labels(board, docs);
  return (
    <div className="br-rule">
      <select
        aria-label="条件类型"
        value={r.kind}
        onChange={(e) => change(initialRule(e.target.value as Rule["kind"]))}
      >
        {Object.entries(ruleNames)
          .filter(([k]) => k !== "pending" || !depth)
          .map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
      </select>
      {r.kind === "manual" && (
        <>
          <input
            placeholder="写下判断依据"
            value={r.label ?? ""}
            onChange={(e) => change({ ...r, label: e.target.value })}
          />
          <select value={r.value} onChange={(e) => change({ ...r, value: e.target.value })}>
            <option value="unknown">尚未确定</option>
            <option value="yes">满足</option>
            <option value="no">不满足</option>
          </select>
        </>
      )}
      {r.kind === "choice" && (
        <>
          <SearchSelect
            label="前置选择"
            value={r.nodeId ?? ""}
            empty="选择前置节点"
            options={decisions.map((n) => ({
              id: n.id,
              label: n.title,
              detail: story.groups.find((g) => g.id === n.groupId)?.name,
            }))}
            change={(nodeId) => change({ kind: r.kind, nodeId })}
          />
          {source ? (
            <SearchSelect
              label="所需选项"
              empty="选择选项"
              options={source.options!}
              value={r.optionId ?? ""}
              change={(optionId) => change({ ...r, optionId })}
            />
          ) : (
            !decisions.length && <small>请先建立一个选择节点。</small>
          )}
        </>
      )}
      {r.kind === "event" && (
        <SearchSelect
          label="已发生事件"
          empty="选择事件"
          options={board.events
            .filter((e) => e.id !== node.eventId)
            .map((e) => ({ id: e.id, label: e.title }))}
          value={r.eventId ?? ""}
          change={(eventId) => change({ ...r, eventId })}
        />
      )}
      {r.kind === "fact" && (
        <>
          <SearchSelect
            label="动态资料"
            empty="选择动态资料"
            value={r.factId ?? ""}
            options={facts.map((f) => ({ id: f.id, label: describe(f, names) }))}
            change={(factId) => change({ ...r, factId })}
          />
          <select value={r.op} onChange={(e) => change({ ...r, op: e.target.value, value: "" })}>
            <option value="exists">存在且未结束</option>
            <option value="eq">值为</option>
            <option value="gte">数值或程度至少</option>
            <option value="lte">数值或程度至多</option>
          </select>
          {r.op !== "exists" && (
            <input
              placeholder={r.op === "eq" ? "值，如 是、知情、线索" : "输入数值"}
              value={r.value ?? ""}
              onChange={(e) => change({ ...r, value: e.target.value })}
            />
          )}
          <small>按通往此处的事件判断，未改变的资料沿用初始状态。</small>
        </>
      )}
      {r.items?.map((item, i) => (
        <div key={i}>
          <div className="br-row">
            <small>条件 {i + 1}</small>
            {r.items!.length > 1 && (
              <button
                type="button"
                aria-label="移除条件"
                onClick={() => change({ ...r, items: r.items!.filter((_, j) => i !== j) })}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
          <Condition
            data={data}
            node={node}
            rule={item}
            depth={depth + 1}
            change={(v) => change({ ...r, items: r.items!.map((s, j) => (j === i ? v : s)) })}
          />
        </div>
      ))}
      {(r.kind === "all" || r.kind === "any") && (
        <button type="button" onClick={() => change({ ...r, items: [...r.items!, initialRule("choice")] })}>
          <Plus size={14} />
          添加条件
        </button>
      )}
    </div>
  );
}
export function OptionPicker({
  node,
  value,
  change,
}: {
  node: BranchNode;
  value?: string;
  change: (v: string) => void;
}) {
  return node.kind === "choice" ? (
    <label>
      从「{node.title}」的哪个选项继续
      <SearchSelect
        label="出发选项"
        value={value ?? ""}
        empty="请选择选项"
        options={node.options!}
        change={change}
      />
    </label>
  ) : null;
}
export function NodeForm({
  data,
  value: n,
  set,
  link,
  connect,
}: {
  data: Data;
  value: BranchNode;
  set: (n: BranchNode) => void;
  link?: Link;
  connect: (v: Link) => void;
}) {
  const existing = data.story.nodes.find((v) => v.id === n.id);
  const parent = data.story.nodes.find((v) => v.id === link?.from);
  const [quick, create] = useState(!data.board.events.length);
  return (
    <>
      {!existing && (
        <div className="br-kinds">
          {(Object.keys(kinds) as BranchNode["kind"][]).map((k) => {
            const Icon = symbols[k];
            return (
              <button
                key={k}
                aria-pressed={n.kind === k}
                onClick={() =>
                  set({
                    ...n,
                    kind: k,
                    eventId: undefined,
                    options: k === "choice" ? ["", ""].map((label) => ({ id: uid(), label })) : undefined,
                    condition: k === "condition" ? initialRule("choice") : undefined,
                  })
                }
              >
                <Icon size={15} />
                {kinds[k]}
              </button>
            );
          })}
        </div>
      )}
      {parent && link && (
        <OptionPicker node={parent} value={link.optionId} change={(v) => connect({ ...link, optionId: v })} />
      )}
      {n.kind === "event" && !existing && (
        <div className="br-row">
          <button aria-pressed={!quick} onClick={() => create(false)}>
            从事件库选择
          </button>
          <button
            aria-pressed={quick}
            onClick={() => {
              create(true);
              set({ ...n, eventId: undefined });
            }}
          >
            快速新建
          </button>
        </div>
      )}
      {n.kind === "event" && (!quick || existing) ? (
        <label>
          关联事件
          <SearchSelect
            label="关联事件"
            placeholder="搜索事件名称"
            value={n.eventId || ""}
            options={data.board.events
              .filter((e) => e.progress !== "discarded")
              .map((e) => ({ id: e.id, label: e.title, detail: e.start }))}
            change={(id) =>
              set({ ...n, eventId: id, title: data.board.events.find((e) => e.id === id)?.title || "" })
            }
          />
        </label>
      ) : (
        <label>
          {kinds[n.kind]}名称
          <input
            autoFocus
            maxLength={120}
            value={n.title}
            placeholder={n.kind === "choice" ? "例如 是否收留旅客" : "输入名称"}
            onChange={(e) => set({ ...n, title: e.target.value })}
          />
        </label>
      )}
      {n.kind === "event" && quick && <small>将同时加入事件库，时间和原文可以稍后补充。</small>}
      {n.options && (
        <div className="br-stack">
          <b>可选分支</b>
          {n.options.map((o, i) => (
            <div key={o.id} className="br-row">
              <input
                placeholder={"选项 " + (i + 1)}
                value={o.label}
                maxLength={80}
                onChange={(e) =>
                  set({
                    ...n,
                    options: n.options!.map((a) => (a === o ? { ...a, label: e.target.value } : a)),
                  })
                }
              />
              {n.options!.length > 2 && (
                <button
                  aria-label="删除选项"
                  onClick={() => set({ ...n, options: n.options!.filter((a) => a !== o) })}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
          <button onClick={() => set({ ...n, options: [...n.options!, { id: uid(), label: "" }] })}>
            <Plus size={14} />
            增加选项
          </button>
        </div>
      )}
      {n.kind !== "condition" && (
        <label>
          适用范围
          <select
            value={!n.condition ? "all" : n.condition.kind === "pending" ? "pending" : "rule"}
            onChange={(e) =>
              set({
                ...n,
                condition:
                  e.target.value === "all"
                    ? undefined
                    : initialRule(e.target.value === "pending" ? "pending" : "choice"),
              })
            }
          >
            <option value="all">通用 · 沿连线生效</option>
            <option value="rule">指定条件</option>
            <option value="pending">待确定</option>
          </select>
        </label>
      )}
      {n.condition && n.condition.kind !== "pending" && (
        <Condition data={data} rule={n.condition} node={n} change={(condition) => set({ ...n, condition })} />
      )}
    </>
  );
}

// Drafts live only for this open structure view. Projection refreshes and
// node changes can unmount the form while a time is still being edited.
type TimeDraft = { value: Override; base: string };
export function useRouteTimeDrafts() {
  return useState(() => new Map<string, TimeDraft>());
}
function timeLabel(value: Override) {
  return [value.start || "待安排", value.at, value.end && "至 " + value.end].filter(Boolean).join(" ");
}

export function RouteTime({
  board,
  routeId,
  event,
  drafts: [drafts, setDrafts],
  status,
  busy,
  save,
}: {
  board: Board;
  routeId: string;
  event: StoryEvent;
  drafts: ReturnType<typeof useRouteTimeDrafts>;
  status: "pending" | "ready" | "unavailable";
  busy: boolean;
  save: (overrides: Override[], done: () => void) => void;
}) {
  const slots = schedules(event),
    items = board.branches!.overrides;
  const [selected, set] = useState(slots[0]?.timelineId);
  const keyFor = (id: string) => JSON.stringify([routeId, event.id, id]);
  const line = drafts.has(keyFor(selected)) || slots.some(s => s.timelineId === selected)
    ? selected : slots[0]?.timelineId;
  const key = keyFor(line);
  const draft = drafts.get(key);
  const slot = slots.find((s) => s.timelineId === line);
  const clock = board.clocks.find((c) => c.id === line);
  const old = items.find((o) => o.eventId === event.id && o.timelineId === line && o.routeId === routeId);
  if (!draft && status !== "ready") return null;
  if (!draft && (!slot || !clock)) return <small>请先在事件详情中添加时间安排。</small>;
  const current = old ?? { eventId: event.id, timelineId: line, routeId,
    start: slot?.start ?? "", at: slot?.at, end: slot?.end };
  // Compare just the source and editable fields, never the board revision.
  const base = JSON.stringify([clock?.mode, !!old, current.start, current.at || "", current.end || ""]);
  const v = draft?.value ?? current;
  const missing = !slot || !clock;
  const conflict = !missing && !!draft && draft.base !== base;
  const disabled = busy || status !== "ready" || missing || conflict;
  function remember(next?: TimeDraft) {
    setDrafts(prev => {
      const copy = new Map(prev);
      if (next) copy.set(key, next);
      else copy.delete(key);
      return copy;
    });
  }
  function edit(value: Override) {
    const unchanged = value.start === current.start && (value.at || "") === (current.at || "") &&
      (value.end || "") === (current.end || "");
    remember(unchanged ? undefined : {value, base: draft?.base ?? base});
  }
  const rest = items.filter((o) => o !== old);
  return (
    <details>
      <summary>{old ? "本路线有独立时间" : "调整本路线时间"}{draft && <small> · 未应用</small>}</summary>
      <div className="br-stack">
        <select aria-label="路线时间线" value={line} disabled={busy} onChange={e => set(e.target.value)}>
          {!slot && <option value={line}>原时间安排已移除</option>}
          {slots.map((s) => (
            <option key={s.timelineId} value={s.timelineId}>
              {board.clocks.find((c) => c.id === s.timelineId)?.name}
            </option>
          ))}
        </select>
        {slot && <small>共享时间　{slot.start || "待安排"} {slot.at}</small>}
        {missing ? <small role="alert">原时间安排已移除，已保留输入，请核对事件详情。</small>
          : status === "unavailable" ? <small role="alert">此路线下事件时间不可用，已保留输入。</small>
          : status === "pending" ? <small role="status">正在核对路线时间，已保留输入。</small>
          : conflict && <>
            <small role="alert">此时间安排已更新，已保留输入。最新{old ? "路线" : "共享"}时间为 {timeLabel(current)}。</small>
            <div className="br-row">
              <button onClick={() => remember()}>采用最新时间</button>
              <button onClick={() => remember({value:v, base})}>保留我的修改</button>
            </div>
          </>}
        <label>
          开始
          <input
            disabled={busy || missing}
            type={clock?.mode === "date" ? "date" : clock?.mode === "day" ? "number" : "text"}
            value={v.start}
            onChange={(e) => edit({ ...v, start: e.target.value })}
          />
        </label>
        <label>
          时刻
          <input disabled={busy || missing} type="time" value={v.at || ""} onChange={(e) => edit({ ...v, at: e.target.value })} />
        </label>
        <label>
          结束（可选）
          <input disabled={busy || missing} value={v.end || ""} onChange={(e) => edit({ ...v, end: e.target.value })} />
        </label>
        <div className="br-row">
          {old && <button disabled={disabled} onClick={() => save(rest, () => remember())}>恢复共享</button>}
          <button className="memory-primary" disabled={disabled || !v.start} onClick={() => save([...rest, v], () => remember())}>
            仅应用于此路线
          </button>
        </div>
      </div>
    </details>
  );
}
