import { useState } from "react";
import { Layers3, Pencil, Plus, X, SlidersHorizontal, Check } from "lucide-react";
import { typePalette } from "../lib/settings";
import {
  type Board,
  type Filters,
  type Plot,
  type StoryEvent,
  type Clock,
  schedules,
  dateLabel,
  hasWaiting,
  unscheduled,
  plotIds,
  stages,
} from "../lib/timeline";
import SearchSelect from "./SearchSelect";
import { PlotTags } from "./EventSchedules";

type Save = (v: Record<string, unknown>) => void;
export function PlotManager({
  board,
  save,
  close,
  select,
  busy,
}: {
  board: Board;
  save: Save;
  close: () => void;
  select: (id: string) => void;
  busy: boolean;
}) {
  const empty: Plot = { id: "", name: "", group: "", description: "", color: "violet" };
  const plots = board.plots ?? [];
  const [draft, set] = useState(empty);
  const [deleting, ask] = useState(false);
  const [query, search] = useState("");
  const groups = [...new Set(plots.map((p) => p.group))];
  const duplicate = plots.some((p) => p.id !== draft.id && p.name === draft.name.trim());
  const patch = (v: Partial<Plot>) => {
    set({ ...draft, ...v });
    ask(false);
  };
  const reset = () => {
    set(empty);
    ask(false);
  };
  return (
    <aside className="tl-panel pl-manage">
      <div className="tl-form-head">
        <Layers3 size={16} />
        <b>剧情线管理</b>
        <span />
        <button aria-label="关闭剧情线管理" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.name.trim() && !duplicate) save({ ...draft, type: "plot", id: draft.id || undefined });
        }}
      >
        <fieldset disabled={busy}>
          <div className="lw-field-head">
            <b>{draft.id ? "编辑剧情线" : "新建剧情线"}</b>
            {draft.id && (
              <button type="button" onClick={reset}>
                <Plus size={14} />
                新建剧情线
              </button>
            )}
          </div>
          <label>
            剧情线名称
            <input
              required
              maxLength={48}
              placeholder="如 灯塔往事"
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
          {duplicate && (
            <small className="tl-alert" role="alert">
              已有同名剧情线
            </small>
          )}
          <div className="tl-pair">
            <label>
              分组
              <input
                list="pl-groups"
                maxLength={48}
                value={draft.group}
                onChange={(e) => patch({ group: e.target.value })}
                placeholder="如 支线剧情"
              />
            </label>
            <datalist id="pl-groups">
              {groups.filter(Boolean).map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            <label>
              颜色
              <select
                value={draft.color}
                data-type-color={draft.color}
                onChange={(e) => patch({ color: e.target.value })}
              >
                {Object.entries(typePalette).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            简介
            <textarea
              rows={2}
              maxLength={1000}
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
              placeholder="记录主角、目标或关键转折"
            />
          </label>
          <div className="pl-row">
            <button className="memory-primary" disabled={!draft.name.trim() || duplicate}>
              {draft.id ? "保存剧情线" : "创建剧情线"}
            </button>
            {draft.id && (
              <button type="button" className="tl-alert" onClick={() => ask(!deleting)}>
                删除剧情线
              </button>
            )}
          </div>
          {deleting && (
            <div className="tl-notice">
              仅移除剧情线和归属，保留事件。
              <button type="button" onClick={() => ask(false)}>
                取消
              </button>
              <button type="button" onClick={() => save({ type: "removePlot", id: draft.id })}>
                确认删除
              </button>
            </div>
          )}
        </fieldset>
      </form>
      {plots.length > 8 && (
        <input
          type="search"
          placeholder="搜索剧情线或分组"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {groups.map((g) => {
        const list = plots.filter(
          (p) => p.group === g && [p.group, p.name, p.description].some((s) => s.includes(query.trim())),
        );
        return (
          !!list.length && (
            <details open key={g}>
              <summary>
                {g || "未分组"} · {list.length}
              </summary>
              {list.map((p) => {
                const events = board.events.filter(
                  (e) => e.plotIds?.includes(p.id) && e.progress !== "discarded",
                );
                return (
                  <div className="pl-row pl-manage-row" key={p.id}>
                    <button data-type-color={p.color} onClick={() => select(p.id)}>
                      <b>{p.name}</b>
                      <small>
                        {events.length} 个事件 · 已写入{" "}
                        {events.filter((e) => e.progress === "written").length}
                      </small>
                      {p.description && <small className="tl-preview">{p.description}</small>}
                    </button>
                    <button
                      disabled={busy}
                      aria-label={"编辑剧情线 " + p.name}
                      onClick={(e) => {
                        set(p);
                        ask(false);
                        e.currentTarget.closest("aside")?.scrollTo?.(0, 0);
                      }}
                    >
                      <Pencil size={14} />
                      编辑
                    </button>
                  </div>
                );
              })}
            </details>
          )
        );
      })}
    </aside>
  );
}

export function PlotBar({
  board,
  filters,
  filter,
  manage,
}: {
  board: Board;
  filters: Filters;
  filter: (f: Partial<Filters>) => void;
  manage: () => void;
}) {
  const plots = board.plots ?? [],
    ids = plotIds(filters);
  const more = plots.length > 6;
  const toggle = (id: string) =>
    filter({ plots: ids.includes(id) ? ids.filter((k) => k !== id).join(",") : [...ids, id].join(",") });
  return (
    <div className="tl-bar pl-filter">
      <button onClick={manage}>
        <SlidersHorizontal size={14} />
        剧情线
      </button>
      {!!plots.length && (
        <button aria-pressed={!ids.length} onClick={() => filter({ plots: "" })}>
          全部剧情
        </button>
      )}
      {plots
        .filter((p) => !more || ids.includes(p.id))
        .map((p) => (
          <button
            key={p.id}
            title={p.description || p.group}
            data-type-color={p.color}
            aria-pressed={ids.includes(p.id)}
            onClick={() => toggle(p.id)}
          >
            {ids.includes(p.id) ? <Check size={13} /> : <i />}
            {p.name}
          </button>
        ))}
      {more && (
        <SearchSelect
          label="筛选剧情线"
          value=""
          placeholder="搜索剧情线或分组"
          empty="选择剧情线"
          options={plots
            .filter((p) => !ids.includes(p.id))
            .map((p) => ({ id: p.id, label: p.name, detail: p.group }))}
          change={(id) => id && toggle(id)}
        />
      )}
      {!plots.length && (
        <button onClick={manage}>
          <Plus size={13} />
          新建剧情线
        </button>
      )}
    </div>
  );
}
export function Positions({
  event,
  board,
  jump,
}: {
  event: StoryEvent;
  board: Board;
  jump?: (id: string) => void;
}) {
  const slots = schedules(event);
  return (
    <div className="pl-positions">
      {!slots.length && <small>待安排 · 尚未加入时间线</small>}
      {slots.map((s) => {
        const c = board.clocks.find((t) => t.id === s.timelineId);
        const ref = board.events.find((e) => e.id === s.relativeTo);
        const label = (
          <>
            <span>{c?.name ?? "原时间线不可用"}</span>
            <b>
              {dateLabel(s, c)}
              {s.inheritedFrom && (
                <small className="pl-inherited">
                  随「{board.events.find((e) => e.id === s.inheritedFrom)?.title}」同时发生
                </small>
              )}
              {s.duration && " · " + s.duration}
              {s.position &&
                " · " +
                  {
                    first: "开头",
                    last: "末尾",
                    before: "早于「" + (ref?.title ?? "已删除") + "」",
                    after: "晚于「" + (ref?.title ?? "已删除") + "」",
                    waiting: "待安排",
                  }[s.position]}
            </b>
          </>
        );
        return jump ? (
          <button key={s.timelineId} onClick={() => jump(s.timelineId)}>
            {label}
          </button>
        ) : (
          <div key={s.timelineId}>{label}</div>
        );
      })}
      <PlotTags plots={board.plots} ids={event.plotIds} />
    </div>
  );
}
export function LibraryTabs({
  events,
  filters,
  change,
}: {
  events: StoryEvent[];
  filters: Filters;
  change: (v: Partial<Filters>) => void;
}) {
  const live = events.filter((e) => e.progress !== "discarded");
  const entries: [string, string, number][] = [
    ["", "全部事件", live.length],
    ["unplanned", "待安排", live.filter(filters.timelineId ? unscheduled : hasWaiting).length],
    ["conflict", "时间待核对", live.filter((e) => e.timeConflict).length],
    ["noPlot", "未分配剧情线", live.filter((e) => !e.plotIds?.length).length],
    ["discarded", "已废弃", events.length - live.length],
  ];
  return (
    <div className="pl-library-tabs">
      {entries.map(([id, name, count]) => (
        <button
          key={id}
          aria-pressed={(filters.progress === "discarded" ? "discarded" : filters.range) === id}
          onClick={() =>
            change({ progress: id === "discarded" ? id : "", range: id === "discarded" ? "" : id })
          }
        >
          {name} <b>{count}</b>
        </button>
      ))}
    </div>
  );
}
export function EventLibrary({
  events,
  board,
  pick,
  selected,
  save,
}: {
  events: StoryEvent[];
  board: Board;
  pick: (id: string) => void;
  selected: string;
  save: Save;
}) {
  const [checked, set] = useState<string[]>([]);
  const [kind, choose] = useState("plot");
  const [target, to] = useState("");
  const ids = events.filter((e) => checked.includes(e.id)).map((e) => e.id);
  const options: (Plot | Clock)[] = kind === "plot" ? (board.plots ?? []) : board.clocks;
  return (
    <>
      <div className="pl-batch">
        <label>
          <input
            type="checkbox"
            checked={!!ids.length && ids.length === events.length}
            onChange={(e) => set(e.target.checked ? events.map((e) => e.id) : [])}
          />
          {ids.length ? "已选 " + ids.length : "全选本页"}
        </label>
        {!!ids.length && (
          <>
            <select
              aria-label="批量操作"
              value={kind}
              onChange={(e) => {
                choose(e.target.value);
                to("");
              }}
            >
              <option value="plot">归入剧情线</option>
              <option value="clock">加入时间线</option>
            </select>
            <SearchSelect
              label="批量目标"
              value={target}
              empty={options.length ? "选择目标" : "请先新建剧情线"}
              options={options.map((p) => ({ id: p.id, label: p.name }))}
              change={to}
            />
            <button
              className="memory-primary"
              disabled={!target}
              onClick={() => save({ type: "batch", kind, target, ids })}
            >
              应用
            </button>
            <button onClick={() => set([])}>取消</button>
          </>
        )}
      </div>
      {events.map((e) => (
        <div className="pl-library-row" key={e.id}>
          <input
            type="checkbox"
            aria-label={"选择「" + e.title + "」"}
            checked={ids.includes(e.id)}
            onChange={(v) => set(v.target.checked ? [...ids, e.id] : ids.filter((id) => id !== e.id))}
          />
          <button
            className="tl-card"
            data-event={e.id}
            aria-pressed={selected === e.id}
            onClick={() => pick(e.id)}
          >
            <span className="tl-title">
              <b>{e.title}</b>
              <small>{stages[e.progress]}</small>
            </span>
            <span className="tl-meta">
              {schedules(e).map((s) => {
                const c = board.clocks.find((c) => c.id === s.timelineId);
                return (
                  <span key={s.timelineId}>
                    {c?.name} · {dateLabel(s, c)}
                    {s.inheritedFrom && "（随同时组）"}
                  </span>
                );
              })}
              {!schedules(e).length && <em>尚未安排</em>}
              <PlotTags plots={board.plots} ids={e.plotIds} />
              {e.timeConflict && <em className="tl-alert">时间待核对</em>}
            </span>
          </button>
        </div>
      ))}
    </>
  );
}
