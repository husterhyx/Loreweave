import { useState, type ReactNode, type DragEvent } from "react";
import { Plus, MoreHorizontal, GripVertical, Inbox, CalendarClock } from "lucide-react";
import {
  blank,
  dateLabel,
  eventInput,
  modes,
  simultaneous,
  lineEvents,
  schedules,
  unscheduled,
  useSlots,
  vacant,
  type Schedule,
  type StoryEvent,
  type Board,
  type Clock,
} from "../lib/timeline";

type Props = {
  board: Board;
  events: StoryEvent[];
  selected: string;
  card: (e: StoryEvent) => ReactNode;
  start: (e: StoryEvent) => void;
  save: (a: Record<string, unknown>) => void;
  plots: string[];
};
type Move = { event: StoryEvent; target: StoryEvent; after: boolean };
function buckets(board: Board, line: string, events: StoryEvent[]) {
  const groups = simultaneous(lineEvents(board, line));
  const rows = new Map<string, StoryEvent[]>();
  for (const e of events) {
    const id = (unscheduled(e) ? "waiting:" : "scheduled:") + (groups.get(e.id)?.[0] ?? e.id);
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id)!.push(e);
  }
  return [...rows.values()];
}

export function StoryBoard({ board, events, selected, card, start, save, plots }: Props) {
  const [menu, open] = useState("");
  const [drag, grab] = useState<StoryEvent>();
  const [hover, mark] = useState("");
  const [confirm, ask] = useState<Move>();
  function insert(target: StoryEvent, position: "before" | "after" | "same") {
    const line = target.timelineId;
    const mode = board.clocks.find((c) => c.id === line)?.mode;
    const dated = mode === "date" || mode === "day";
    const slot = vacant(line);
    if (dated) slot.start = target.start;
    if (position === "same") {
      slot.start = target.start;
      slot.at = target.at;
      slot.inheritedFrom = target.id;
      if (!slot.start) slot.sequence = target.sequence ?? target.rank;
    } else {
      slot.position = position;
      slot.relativeTo = target.id;
    }
    open("");
    start({
      ...blank(line),
      ...useSlots([slot]),
      plotIds: plots,
      relations: position === "same" ? [{ kind: "same", target: target.id }] : [],
    });
  }
  function move(m: Move, confirmed = false) {
    const { event: dragged, target, after } = m;
    const donor = schedules(dragged).find((s) => s.timelineId === dragged.timelineId)?.inheritedFrom;
    const e = (donor && lineEvents(board, dragged.timelineId).find((v) => v.id === donor)) || dragged;
    const mode = board.clocks.find((c) => c.id === e.timelineId)?.mode;
    const changeDate = (mode === "day" || mode === "date") && e.start !== target.start;
    if (changeDate && !confirmed) {
      ask(m);
      return;
    }
    const slots = schedules(e).map(
      (s): Schedule =>
        s.timelineId !== e.timelineId
          ? s
          : {
              ...s,
              position: after ? "after" : "before",
              relativeTo: target.id,
              ...(changeDate ? { start: target.start } : {}),
            },
    );
    ask(undefined);
    save({
      type: "save",
      event: {
        eventId: e.id,
        expectedRevision: e.revision,
        schedules: eventInput({ ...e, schedules: slots }).schedules,
      },
    });
  }
  function dropProps(target: StoryEvent, after: boolean) {
    const id = target.timelineId + target.id + after;
    const allowed = drag && drag.id !== target.id && drag.timelineId === target.timelineId;
    return {
      "data-drop": hover === id && !!allowed,
      onDragOver: (e: DragEvent) => {
        if (allowed) {
          e.preventDefault();
          mark(id);
        }
      },
      onDragLeave: () => {
        if (hover === id) mark("");
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        if (drag && allowed) move({ event: drag, target, after });
        grab(undefined);
        mark("");
      },
    };
  }
  function tile(e: StoryEvent, placed: boolean) {
    const key = e.timelineId + ":" + e.id;
    return (
      <div
        className="pl-tile"
        key={e.id}
        data-event={e.id}
        data-line={e.timelineId}
        draggable={!!e.timelineId}
        onDragStart={(ev) => {
          ev.dataTransfer.setData("text/plain", e.title);
          ev.dataTransfer.effectAllowed = "move";
          grab(e);
          open("");
        }}
        onDragEnd={() => {
          grab(undefined);
          mark("");
        }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          ev.currentTarget.querySelector<HTMLButtonElement>(".pl-dots")?.focus({ preventScroll: true });
          open(key);
        }}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            open("");
          }
        }}
        onBlur={(ev) => {
          if (!ev.currentTarget.contains(ev.relatedTarget as Node) && menu === key) open("");
        }}
      >
        {card(e)}
        <button
          className="pl-dots"
          aria-label={"安排「" + e.title + "」"}
          aria-expanded={menu === key}
          title="插入或移动事件"
          onClick={() => open(menu === key ? "" : key)}
        >
          <MoreHorizontal size={16} />
        </button>
        {menu === key && (
          <div className="pl-actions">
            {placed && (
              <>
                <button onClick={() => insert(e, "before")}>在之前新建</button>
                <button onClick={() => insert(e, "after")}>在之后新建</button>
                <button onClick={() => insert(e, "same")}>新建同时事件</button>
              </>
            )}
            <button
              onClick={() => {
                open("");
                start(board.events.find((v) => v.id === e.id) ?? e);
              }}
            >
              {placed ? "调整位置" : "安排时间"}
            </button>
          </div>
        )}
      </div>
    );
  }
  function gap(target: StoryEvent, after = false) {
    return (
      <button
        className="pl-gap"
        {...dropProps(target, after)}
        aria-label={"在「" + target.title + "」" + (after ? "之后" : "之前") + "新建事件"}
        onClick={() => insert(target, after ? "after" : "before")}
      >
        <Plus size={14} />
        <span>在此插入事件</span>
      </button>
    );
  }
  const companions = confirm
    ? (simultaneous(lineEvents(board, confirm.event.timelineId)).get(confirm.event.id)?.length ?? 1) - 1
    : 0;
  return (
    <div className={"pl-board" + (drag ? " pl-dragging" : "")}>
      {confirm && (
        <div className="tl-notice pl-question" role="alert">
          将「{confirm.event.title}」{companions > 0 && "和同组的另外 " + companions + " 个事件"}
          的开始日期调整为{" "}
          {dateLabel(
            { ...confirm.target, at: "", end: "" },
            board.clocks.find((c) => c.id === confirm.target.timelineId),
          )}
          ？原时刻与结束日期保留。
          <button onClick={() => ask(undefined)}>取消</button>
          <button className="memory-primary" onClick={() => move(confirm, true)}>
            确认移动
          </button>
        </div>
      )}
      {board.clocks.map((clock) => {
        const local = events.filter((e) => e.timelineId === clock.id);
        if (!local.length) return null;
        const rows = buckets(board, clock.id, local);
        const planned = rows.filter((g) => g.some((e) => !unscheduled(e)));
        const waiting = rows.filter((g) => g.every(unscheduled));
        return (
          <section key={clock.id}>
            <div className="tl-group" data-type-color={clock.color ?? "violet"}>
              <i />
              {clock.name}
              <small>
                {modes[clock.mode]} · {local.length} 个事件
              </small>
              {planned.length > 0 && (
                <small className="pl-drag-hint">
                  点 <Plus size={13} /> 插入事件{" "}
                  {local.length > 1 && (
                    <>
                      {" "}
                      · <GripVertical size={13} /> 拖动卡片调整顺序
                    </>
                  )}
                </small>
              )}
            </div>
            {planned.map((group, i) => {
              const e = group.find((v) => !unscheduled(v))!;
              const same = group.length > 1;
              const label = dateLabel(e, clock);
              const cards = <div className="pl-pair">{group.map((event) => tile(event, true))}</div>;
              return (
                <div key={e.id} className="pl-step">
                  {gap(e)}
                  <div className={"tl-row is-" + e.importance}>
                    <time>
                      {label === "已安排" ? "第 " + (i + 1) + " 项" : label}
                      {same && <small>同时发生 · {group.length}</small>}
                    </time>
                    <div className="tl-rail">
                      <i />
                    </div>
                    {group.length > 3 ? (
                      <details open={group.some((v) => v.id === selected) || undefined}>
                        <summary>
                          {group
                            .map((v) => v.title)
                            .slice(0, 2)
                            .join("、")}{" "}
                          等 {group.length} 件事
                        </summary>
                        {cards}
                      </details>
                    ) : (
                      cards
                    )}
                  </div>
                  {i === planned.length - 1 && gap(e, true)}
                </div>
              );
            })}
            {!!waiting.length && (
              <details className="pl-wait" open>
                <summary>
                  <Inbox size={15} /> 待安排 · {waiting.flat().length}
                </summary>
                <div className="pl-pair">
                  {waiting.map((group) =>
                    group.length === 1 ? (
                      tile(group[0], false)
                    ) : (
                      <div className="pl-unplaced" key={group[0].id}>
                        <small>同时发生 · {group.length}</small>
                        <div className="pl-pair">{group.map((e) => tile(e, false))}</div>
                      </div>
                    ),
                  )}
                </div>
              </details>
            )}
          </section>
        );
      })}
      {events.some((e) => !e.timelineId) && (
        <section className="pl-wait">
          <div className="tl-group">
            <Inbox size={16} />
            待安排 · 尚未加入时间线
          </div>
          <div className="pl-pair">{events.filter((e) => !e.timelineId).map((e) => tile(e, false))}</div>
        </section>
      )}
    </div>
  );
}

function laneColumns(board: Board, clock: Clock, events: StoryEvent[]) {
  const cols: { label: string; items: StoryEvent[]; start: string }[] = [];
  const waiting: StoryEvent[] = [];
  for (const group of buckets(board, clock.id, events)) {
    const e = group.find((v) => !unscheduled(v));
    if (!e) {
      waiting.push(...group);
      continue;
    }
    const last = cols.at(-1);
    const label = dateLabel({ ...e, end: "" }, clock);
    if (last && (clock.mode === "day" || clock.mode === "date") && last.label === label)
      last.items.push(...group);
    else
      cols.push({
        label: label === "已安排" ? "第 " + (cols.length + 1) + " 项" : label,
        start: e.start,
        items: [...group],
      });
  }
  if (waiting.length) cols.push({ label: "待安排", items: waiting, start: "" });
  return cols;
}

export function Swimlanes({
  board,
  events,
  selected,
  pick,
  plots,
  manage,
}: {
  board: Board;
  events: StoryEvent[];
  selected: string;
  pick: (id: string, line: string) => void;
  plots: string[];
  manage: () => void;
}) {
  const [hover, point] = useState("");
  return (
    <>
      <div className="tl-track-heading">
        <small>每条时间线独立排列。列宽不代表时长，选中事件可查看它在各条剧情线的交汇。</small>
        <button onClick={manage}>
          <Plus size={14} />
          管理剧情线
        </button>
      </div>
      {board.clocks.map((clock) => {
        const local = events.filter((e) => e.timelineId === clock.id);
        if (!local.length) return null;
        const cols = laneColumns(board, clock, local);
        const visible = new Set(local.flatMap((e) => e.plotIds ?? []));
        const lanes = (board.plots ?? []).filter(
          (p) => visible.has(p.id) && (!plots.length || plots.includes(p.id)),
        );
        if (local.some((e) => !e.plotIds?.length))
          lanes.push({ id: "", name: "未分配剧情线", color: "slate", description: "", group: "" });
        const numeric = (v: string) =>
          clock.mode === "date" ? Date.parse(v) : clock.mode === "day" && v ? Number(v) : NaN;
        return (
          <section key={clock.id}>
            <div className="tl-group">
              {clock.name}
              <small>{modes[clock.mode]}</small>
            </div>
            <div className="tl-table pl-lanes">
              <table aria-label={clock.name + " · 剧情线泳道"}>
                <thead>
                  <tr>
                    <th>剧情线</th>
                    {cols.map((col, i) => (
                      <th key={i}>{col.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lanes.map((p) => {
                    const inLane = (e: StoryEvent) => (p.id ? e.plotIds?.includes(p.id) : !e.plotIds?.length);
                    const spans = local.filter((e) => inLane(e) && numeric(e.end) > numeric(e.start));
                    return (
                      <tr key={p.id} data-type-color={p.color}>
                        <th scope="row">
                          <span>{p.name}</span>
                          {p.group && <small>{p.group}</small>}
                        </th>
                        {cols.map((col, i) => (
                          <td key={i}>
                            {spans
                              .filter(
                                (e) =>
                                  numeric(e.start) < numeric(col.start) &&
                                  numeric(col.start) <= numeric(e.end),
                              )
                              .map((e) => (
                                <button
                                  key={e.id}
                                  className="pl-span"
                                  onClick={() => pick(e.id, clock.id)}
                                  aria-pressed={selected === e.id}
                                >
                                  {e.title} · 持续中
                                </button>
                              ))}
                            {col.items.filter(inLane).map((e) => (
                              <button
                                key={e.id}
                                onMouseEnter={() => point(e.id)}
                                onMouseLeave={() => point("")}
                                onFocus={() => point(e.id)}
                                onBlur={() => point("")}
                                data-highlight={hover === e.id}
                                aria-pressed={selected === e.id}
                                onClick={() => pick(e.id, clock.id)}
                              >
                                {e.title}
                                {(e.plotIds?.length ?? 0) > 1 && (
                                  <small>交汇 · {e.plotIds!.length} 条线</small>
                                )}
                                {e.end && <small>至 {e.end}</small>}
                              </button>
                            ))}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <small className="pl-foot">
        <CalendarClock size={14} /> 只显示已加入时间线的事件。未分配时间线的灵感可在事件库安排。
      </small>
    </>
  );
}
