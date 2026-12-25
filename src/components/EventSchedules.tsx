import { Plus, X, CalendarDays, Layers3 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import SearchSelect from "./SearchSelect";
import {
  type Board,
  type Schedule,
  type StoryEvent,
  type Plot,
  schedules,
  lineEvents,
  projectTimes,
  simultaneous,
  unscheduled,
  vacant,
  useSlots,
  modes,
  dateLabel,
} from "../lib/timeline";

export function PlotTags({ plots, ids }: { plots?: Plot[]; ids?: string[] }) {
  return (
    <>
      {plots
        ?.filter((p) => ids?.includes(p.id))
        .map((p) => (
          <span className="pl-tag" key={p.id} data-type-color={p.color}>
            {p.name}
          </span>
        ))}
    </>
  );
}
export function PlotPicker({
  plots,
  ids,
  change,
}: {
  plots: Plot[];
  ids: string[];
  change: (ids: string[]) => void;
}) {
  const available = plots.filter((p) => !ids.includes(p.id));
  return (
    <div className="pl-picker">
      {ids.map((id) => {
        const p = plots.find((p) => p.id === id);
        return (
          <button
            key={id}
            type="button"
            className="pl-tag"
            data-type-color={p?.color}
            aria-label={"移除剧情线 " + p?.name}
            onClick={() => change(ids.filter((k) => k !== id))}
          >
            {p?.name ?? "已删除"} <X size={12} />
          </button>
        );
      })}
      {!!available.length && (
        <SearchSelect
          label="添加剧情线"
          value=""
          empty="＋ 添加剧情线"
          change={(id) => id && change([...ids, id])}
          options={available.map((p) => ({ id: p.id, label: p.name, detail: p.group }))}
        />
      )}
    </div>
  );
}

const groupsOnLine = (board: Board, line: string) =>
  simultaneous(lineEvents(board, line).filter(e => e.progress !== "discarded"));

// Keep author input separate from resolved dates. In particular, a placement
// selected while inheriting must not turn an orphaned date into a new donor.
export function useDraftSchedules(board: Board, form: StoryEvent) {
  const view = useMemo(() => {
    const original = board.events.find(e => e.id === form.id);
    if (original && original.schedules === form.schedules && original.relations === form.relations &&
      original.progress === form.progress && original.timelineId === form.timelineId) return board;
    const slots = schedules(form);
    if (!slots.some(s => s.inheritedFrom) && !form.relations.some(r => r.kind === "same") &&
      !original?.relations.some(r => r.kind === "same") &&
      !board.events.some(e => e.relations.some(r => r.kind === "same" && r.target === form.id))) return board;
    return projectTimes(board, form);
  }, [board, form.id, form.relations, form.progress, form.schedules, form.timelineId, form.start, form.at, form.rank, form.sequence]);
  if (view === board) return { draft: form, scheduleBoard: view };
  const current = view.events.find(e => e.id === form.id);
  if (!current || !form.schedules) return { draft: form, scheduleBoard: view };
  const slots = form.schedules.map((slot, index) => {
    const resolved = current.schedules![index];
    if (slot.position === "waiting") {
      if (slot.detachSame !== false) return slot.inheritedFrom
        ? { ...resolved, position: slot.position, detachSame: slot.detachSame } : slot;
      if ((groupsOnLine(view, slot.timelineId).get(form.id)?.length ?? 0) > 1) return slot;
      return slot.inheritedFrom ? resolved : { ...slot, detachSame: undefined };
    }
    // Re-linking can make a previously selected sorting target a group member.
    if (slot.relativeTo && groupsOnLine(view, slot.timelineId).get(form.id)?.includes(slot.relativeTo))
      return { ...resolved, position: undefined, relativeTo: undefined };
    if (resolved.inheritedFrom) return { ...slot, ...resolved };
    return slot.inheritedFrom ? resolved : slot;
  });
  return { draft: { ...form, ...useSlots(slots) }, scheduleBoard: view };
}

function LocalSchedule({
  board,
  slot,
  index,
  draft,
  patch,
  replace,
  remove,
}: {
  board: Board;
  slot: Schedule;
  index: number;
  draft: StoryEvent;
  patch: (v: Partial<StoryEvent>) => void;
  replace: (v: Schedule) => void;
  remove: () => void;
}) {
  const clock = board.clocks.find((c) => c.id === slot.timelineId);
  const dated = clock?.mode === "day" || clock?.mode === "date";
  const groups = useMemo(() => groupsOnLine(board, slot.timelineId), [board, slot.timelineId]);
  const targets = useMemo(
    () =>
      lineEvents(board, slot.timelineId).filter(
        (e) =>
          e.id !== draft.id &&
          groups.get(e.id) !== groups.get(draft.id) &&
          e.progress !== "discarded" &&
          !unscheduled(e) &&
          (!dated || !slot.start || e.start === slot.start),
      ),
    [board, slot.timelineId, dated, slot.start, draft.id, groups],
  );
  const relative = slot.position === "before" || slot.position === "after";
  const target = targets.find((e) => e.id === slot.relativeTo);
  const sameGroup = (e: StoryEvent) => groups.get(e.id) === groups.get(target?.id ?? "");
  const idx = target
    ? slot.position === "after"
      ? targets.length - [...targets].reverse().findIndex(sameGroup)
      : targets.findIndex(sameGroup)
    : slot.position === "first"
      ? 0
      : targets.length;
  const chosen = draft.relations.some((r) => r.kind === slot.position && r.target === slot.relativeTo);
  // Only undo the constraint added by this picker. Existing story facts
  // are independent of where the author wants to place the card.
  const added = useRef<StoryEvent["relations"][number] | null>(null);
  function setSlot(next?: Schedule) {
    const link = added.current;
    if (link && (next?.position !== link.kind || next.relativeTo !== link.target)) {
      patch({ relations: draft.relations.filter((r) => r !== link) });
      added.current = null;
    }
    if (next) replace(next);
    else remove();
  }
  function bind(checked: boolean) {
    if (!relative || !target) return;
    const link = { kind: slot.position as "before" | "after", target: target.id };
    added.current = checked ? link : null;
    patch({
      relations: checked
        ? [...draft.relations, link]
        : draft.relations.filter((r) => r.target !== target.id || r.kind !== slot.position),
    });
  }
  const peer = board.events.find(e => e.id !== draft.id && groups.get(draft.id)?.includes(e.id));
  const inherited = board.events.find((e) => e.id === slot.inheritedFrom);
  // While replacing a date, leave the cleared field empty until the user
  // finishes typing. Otherwise the inherited day reappears on every Backspace.
  const [clearing, setClearing] = useState(false);
  const update = (v: Partial<Schedule>) =>
    setSlot({
      ...slot,
      ...v,
      ...(v.start !== undefined || v.at !== undefined ? { inheritedFrom: undefined } : {}),
      ...("position" in v ? { detachSame: v.position === "waiting" && peer ? false : undefined } : {}),
    });
  const time = (k: "start" | "end") => (
    <label>
      {k === "start" ? "开始" : "结束"}
      {clock?.mode === "day" ? "（第几天）" : ""}
      <input
        type={clock?.mode === "date" ? "date" : clock?.mode === "day" ? "number" : "text"}
        value={k === "start" && clearing && inherited ? "" : slot[k]}
        onBlur={() => setClearing(false)}
        maxLength={120}
        placeholder={
          k === "end"
            ? "可留空"
            : clock?.mode === "day"
              ? "如 60"
              : clock?.mode === "custom"
                ? "如 星历三年 · 初夏"
                : "如 第三声钟响"
        }
        onChange={(e) => {
          if (k === "start") setClearing(!e.target.value);
          update({
            [k]: e.target.value,
            ...(k === "start"
              ? {
                  position: slot.position === "waiting" || dated ? undefined : slot.position,
                  relativeTo: dated ? undefined : slot.relativeTo,
                  at: e.target.value && !clearing ? slot.at : "",
                }
              : {}),
          });
        }}
      />
    </label>
  );
  const label = index ? "所属时间线 " + (index + 1) : "所属时间线";
  return (
    <section className="pl-slot" aria-label={clock?.name ?? "缺失的时间线"}>
      <div className="pl-row">
        <SearchSelect
          id={index ? "event-timeline-" + index : "event-timeline"}
          label={label}
          value={slot.timelineId}
          missing="时间线已删除"
          options={board.clocks
            .filter((c) => !schedules(draft).some((s, i) => s.timelineId === c.id && index !== i))
            .map((c) => ({ id: c.id, label: c.name, detail: modes[c.mode] }))}
          change={(id) => {
            if (!id || id === slot.timelineId) return;
            const compatible = !slot.inheritedFrom && board.clocks.find((c) => c.id === id)?.mode === clock?.mode;
            setSlot({
              ...vacant(id),
              duration: slot.duration,
              ...(compatible ? { start: slot.start, end: slot.end, at: slot.at } : {}),
            });
          }}
        />
        <button
          type="button"
          aria-label={"移除时间安排 " + clock?.name}
          title="移除本条安排，保留事件"
          onClick={() => setSlot()}
        >
          <X size={15} />
        </button>
      </div>
      {inherited && slot.position !== "waiting" && (
        <small className="pl-inherited">
          随「{inherited.title}」同时发生。排序会移动整组，之后仍随该事件改期。修改开始时间或时刻后将使用独立时间。
        </small>
      )}
      {clock?.mode !== "order" && (
        <div className="tl-pair">
          {time("start")}
          <label>
            时刻（可选）
            <input
              type="time"
              disabled={!slot.start}
              value={slot.at ?? ""}
              onChange={(e) => update({ at: e.target.value })}
            />
          </label>
        </div>
      )}
      <label>
        {dated ? "同日位置" : "发生位置"}
        <select
          value={slot.position ?? ""}
          onChange={(e) => {
            if (e.target.selectedOptions[0]?.disabled) return;
            update({ position: (e.target.value || undefined) as Schedule["position"], relativeTo: undefined });
          }}
        >
          <option value="">
            {dated
              ? slot.start
                ? "按日期和时刻排列"
                : "未填日期时待安排"
              : unscheduled({ ...slot, position: undefined })
                ? "待安排（可稍后定位）"
                : draft.id
                  ? "保留当前位置"
                  : "默认放在末尾"}
          </option>
          <option value="first" disabled={dated && !slot.start}>
            {dated ? "当日开头" : "时间线开头"}
          </option>
          <option value="last" disabled={dated && !slot.start}>
            {dated ? "当日末尾" : "时间线末尾"}
          </option>
          <option value="before" disabled={!targets.length}>
            指定事件之前
          </option>
          <option value="after" disabled={!targets.length}>
            指定事件之后
          </option>
          {(!unscheduled({ ...slot, position: undefined }) || slot.position === "waiting") && (
            <option value="waiting">移至待安排</option>
          )}
        </select>
      </label>
      {slot.position === "waiting" && slot.detachSame === false ? (
        <div className="pl-detach" role="alert">
          <b>解除同时关系并移至待安排？</b>
          <span>
            此事件与「{peer?.title}」同时发生。保存时会解除此事件在所有时间线上的同时关系，只清空「
            {clock?.name}」的时间，保留时长。
          </span>
          <div className="pl-row">
            <button type="button" onClick={() => update({ position: undefined })}>
              保留同时关系
            </button>
            <button
              type="button"
              className="memory-primary"
              onClick={() => setSlot({ ...slot, detachSame: true })}
            >
              解除并移至待安排
            </button>
          </div>
        </div>
      ) : (
        slot.position === "waiting" && (
          <small>
            {slot.detachSame ? "保存时解除同时关系，" : "保存后"}清除这条线的起止时间和位置，保留时长。
          </small>
        )
      )}
      {relative && (
        <SearchSelect
          label="参照事件"
          placeholder="搜索参照事件"
          value={slot.relativeTo ?? ""}
          empty="选择同线事件"
          options={targets.map((e) => ({ id: e.id, label: e.title, detail: dateLabel(e, clock) }))}
          change={(id) =>
            update({
              relativeTo: id,
              ...(dated && id && !slot.inheritedFrom ? { start: targets.find((e) => e.id === id)?.start ?? "" } : {}),
            })
          }
        />
      )}
      {relative && !target && <small className="tl-alert">请选择参照事件。</small>}
      {slot.position && slot.position !== "waiting" && (!relative || target) && (
        <div className="pl-preview">
          {targets[idx - 1] && <span>{targets[idx - 1].title}</span>}
          <b>{draft.title.trim() || "本事件"}</b>
          {targets[idx] && <span>{targets[idx].title}</span>}
        </div>
      )}
      {relative && target && (
        <label className="tl-check">
          <input type="checkbox" checked={chosen} onChange={(e) => bind(e.target.checked)} />
          同时建立“必须{slot.position === "before" ? "早" : "晚"}于”关系
        </label>
      )}
      <details>
        <summary>
          时间范围与时长
          {slot.end || slot.duration ? " · " + [slot.end, slot.duration].filter(Boolean).join(" / ") : ""}
        </summary>
        <div className="tl-pair">
          {clock?.mode !== "order" && time("end")}
          <label>
            持续时间
            <input
              value={slot.duration}
              placeholder="如 两个小时"
              onChange={(e) => update({ duration: e.target.value })}
            />
          </label>
        </div>
      </details>
    </section>
  );
}
export default function EventSchedules({
  draft,
  board,
  patch,
  createTimeline,
}: {
  draft: StoryEvent;
  board: Board;
  patch: (v: Partial<StoryEvent>) => void;
  createTimeline: () => void;
}) {
  const slots = schedules(draft);
  const unused = board.clocks.filter((c) => slots.every((s) => s.timelineId !== c.id));
  return (
    <>
      <div className="lw-field-head">
        <b>
          <CalendarDays size={14} /> 时间安排
        </b>
        <button type="button" onClick={createTimeline}>
          <Plus size={13} /> 新建时间线
        </button>
      </div>
      {!slots.length && <small>暂存事件库，稍后再安排时间。</small>}
      {slots.map((slot, i) => (
        <LocalSchedule
          key={slot.timelineId}
          slot={slot}
          board={board}
          draft={draft}
          index={i}
          patch={patch}
          replace={(s) => patch(useSlots(slots.map((p, j) => (i === j ? s : p))))}
          remove={() => patch(useSlots(slots.filter((_, j) => i !== j)))}
        />
      ))}
      {!!unused.length && (
        <SearchSelect
          label="添加时间安排"
          value=""
          empty="＋ 添加时间安排"
          change={(id) => id && patch(useSlots([...slots, vacant(id)]))}
          options={unused.map((c) => ({ id: c.id, label: c.name, detail: modes[c.mode] }))}
        />
      )}
      {!!board.plots?.length && (
        <>
          <div className="lw-field-head">
            <b>
              <Layers3 size={14} /> 所属剧情线
            </b>
          </div>
          <PlotPicker
            plots={board.plots}
            ids={draft.plotIds ?? []}
            change={(plotIds) => patch({ plotIds })}
          />
        </>
      )}
    </>
  );
}
