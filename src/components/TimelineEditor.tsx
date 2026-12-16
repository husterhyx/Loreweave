import { Check, ClockPlus, Pencil } from "lucide-react";
import { modes, type Board, type Clock } from "../lib/timeline";
import { typePalette } from "../lib/settings";
import { choices } from "./EventEditor";

const examples: Record<Clock["mode"], string> = {
  free: "如「入夜后」。按排序序号排列。",
  date: "例如 2026-05-01。事件按公历日期排列。",
  day: "例如第 1 天、第 30 天。填写整数，按天数排列。",
  custom: "例如「星历三年 · 初夏」。用排序序号安排先后。",
  order: "只用排序序号安排先后，无需填写日期。",
};

type Props = {
  board: Board;
  value: Clock;
  original?: Clock;
  change: (clock: Clock) => void;
  cancel: () => void;
  submit: () => void;
  busy: boolean;
  returning: boolean;
  selecting: boolean;
};

export default function TimelineEditor({
  board,
  value,
  original,
  change,
  cancel,
  submit,
  busy,
  returning,
  selecting,
}: Props) {
  const current = board.clocks.find((c) => c.id === value.id);
  const duplicate = board.clocks.some((c) => c.id !== value.id && c.name === value.name.trim());
  const outdated = original && JSON.stringify(current) !== JSON.stringify(original);
  const unchanged =
    current && JSON.stringify(current) === JSON.stringify({ ...value, name: value.name.trim() });
  const disabled = busy || !value.name.trim() || duplicate || outdated || unchanged;
  return (
    <form
      className="tl-panel tl-fixed-panel tl-clock-editor"
      aria-label={original ? "编辑时间线" : "新建时间线"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled) submit();
      }}
    >
      <div className="tl-form-head">
        {original ? <Pencil size={17} /> : <ClockPlus size={18} />}
        <h2>{original ? "编辑时间线" : "新建时间线"}</h2>
      </div>
      <fieldset disabled={busy}>
        <label>
          时间线名称
          <input
            autoFocus
            required
            maxLength={48}
            placeholder="如 灯塔往事"
            value={value.name}
            aria-invalid={duplicate}
            onChange={(e) => change({ ...value, name: e.target.value })}
          />
        </label>
        {duplicate && (
          <small role="alert" className="tl-alert">
            已有同名时间线，请换一个名称。
          </small>
        )}
        <label>
          时间表达
          <select
            value={value.mode}
            onChange={(e) => change({ ...value, mode: e.target.value as Clock["mode"] })}
          >
            {choices(modes)}
          </select>
        </label>
        <small>{examples[value.mode]}</small>
        <label>
          时间节点颜色
          <select
            data-type-color={value.color ?? "violet"}
            style={{ color: "var(--type-ink)" }}
            value={value.color ?? "violet"}
            onChange={(e) => change({ ...value, color: e.target.value })}
          >
            {choices(typePalette)}
          </select>
        </label>
        <label>
          自定义时段（从早到晚）
          <input
            placeholder="如 清晨、午后、打烊后"
            value={value.periods?.join("、") ?? ""}
            onChange={(e) => change({ ...value, periods: e.target.value.split(/[、,，]/) })}
          />
        </label>
        {outdated ? (
          <small className="tl-alert" role="alert">
            原时间线已更改或删除，请取消后重新打开。
          </small>
        ) : original ? (
          original.mode !== value.mode && <small>更改时间表达会检查已有事件，不会自动转换日期。</small>
        ) : (
          <div className="tl-clock-hint">
            {selecting
              ? "创建后继续写当前事件，已填内容会保留。"
              : returning
                ? "创建后返回原时间线，保留未保存的修改。"
                : "独立计时，创建后自动切换到新时间线。"}
          </div>
        )}
      </fieldset>
      <div className="tl-decisions">
        <button type="button" disabled={busy} onClick={cancel}>
          取消
        </button>
        <button className="memory-primary" disabled={disabled}>
          <Check size={15} />
          {original ? "保存修改" : selecting ? "创建并选用" : "创建时间线"}
        </button>
      </div>
    </form>
  );
}
