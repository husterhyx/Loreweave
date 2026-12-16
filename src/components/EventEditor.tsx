import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import type { ProjectDocument } from "../lib/project-api";
import {
  blank,
  eventInput,
  levels,
  stages,
  roles,
  links,
  modes,
  type Board,
  type StoryEvent,
  type Anchor,
  type TimelineRequest,
} from "../lib/timeline";

export const choices = (map: Record<string, string>) =>
  Object.entries(map).map(([id, name]) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));
const split = (s: string) => [
  ...new Set(
    s
      .split(/[,，、]/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
type Props = {
  board: Board;
  docs: ProjectDocument[];
  initial: StoryEvent;
  createdTimelineId?: string;
  createTimeline: () => void;
  request?: TimelineRequest;
  activeId: string | null;
  busy: boolean;
  cancel: () => void;
  save: (action: Record<string, unknown>) => void;
};
export default function EventEditor({
  board,
  docs,
  initial,
  createdTimelineId,
  createTimeline,
  request,
  activeId,
  busy,
  cancel,
  save,
}: Props) {
  const active = docs.find((d) => d.id === activeId);
  const memory = request?.memory;
  function seed(item: StoryEvent) {
    if (item.id === "")
      item = {
        ...item,
        title: memory ? Array.from(memory.text).slice(0, 60).join("") : "",
        description: memory?.text ?? "",
        tags: memory?.tags ?? [],
        progress: request?.selection ? "written" : item.progress,
      };
    if (request?.selection && active) {
      const source: Anchor = {
        documentId: active.id,
        sourceRevision: active.revision ?? "",
        role: item.sources.length ? "mention" : "primary",
        excerpt: request.selection,
      };
      item = { ...item, sources: [...item.sources, source] };
    }
    return item;
  }
  const [draft, set] = useState(() => seed(initial));
  const timelineSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (!createdTimelineId) return;
    set((d) => ({ ...d, timelineId: createdTimelineId }));
    timelineSelect.current?.focus();
  }, [createdTimelineId]);
  const [people, setPeople] = useState(draft.people.join("、"));
  const [tags, setTags] = useState(draft.tags.join("、"));
  const [docQuery, setDocQuery] = useState("");
  const [target, setTarget] = useState("");
  const [relation, setRelation] = useState<keyof typeof links>("after");
  const patch = (v: Partial<StoryEvent>) => set((d) => ({ ...d, ...v }));
  const clock = board.clocks.find((c) => c.id === draft.timelineId) ?? board.clocks[0];
  const outdated = !!draft.id && board.events.find((e) => e.id === draft.id)?.revision !== draft.revision;
  const events = board.events.filter((e) => e.id !== draft.id);
  const options = events.map((e) => (
    <option key={e.id} value={e.id}>
      {e.title} · {board.clocks.find((c) => c.id === e.timelineId)?.name}
    </option>
  ));
  const selection = !!request?.selection;
  const changeAnchor = (index: number, values: Partial<Anchor>) =>
    patch({ sources: draft.sources.map((s, i) => (i === index ? { ...s, ...values } : s)) });
  const time = (k: "start" | "end") => (
    <label>
      {k === "start" ? "开始" : "结束"}
      {clock.mode === "day" ? "（第几天）" : ""}
      <input
        value={draft[k]}
        type={clock.mode === "date" ? "date" : clock.mode === "day" ? "number" : "text"}
        placeholder={
          clock.mode === "day" ? "如 60" : clock.mode === "custom" ? "如 星历三年 · 初夏" : "如 告别前夜"
        }
        onChange={(e) => patch({ [k]: e.target.value })}
      />
    </label>
  );
  return (
    <form
      className="tl-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !outdated && draft.title.trim())
          save({
            type: "save",
            event: eventInput({ ...draft, people: split(people), tags: split(tags) }),
            memoryId: memory?.id,
            memoryRevision: memory?.revision,
          });
      }}
    >
      <div className="tl-form-head">
        <h2>{draft.id ? "编辑事件" : "新建事件"}</h2>
        <span />
        <button type="button" disabled={busy} onClick={cancel}>
          取消
        </button>
        <button className="memory-primary" disabled={busy || outdated || !draft.title.trim()}>
          保存事件
        </button>
      </div>
      <fieldset disabled={busy}>
        {outdated && (
          <div role="alert" className="tl-notice">
            原事件已有新版本或被删除，草稿已保留。
            <button
              type="button"
              onClick={() =>
                patch({
                  id: "",
                  revision: "",
                  title: Array.from(draft.title).slice(0, 115).join("") + "（副本）",
                })
              }
            >
              转为新事件草稿
            </button>
          </div>
        )}
        {(memory || selection) && (
          <>
            <blockquote>{request?.selection || memory?.text}</blockquote>
            <label>
              {memory ? "关联关键事件记忆" : "将选区加入"}
              <select
                value={draft.id}
                onChange={(e) => {
                  const item = seed(
                    board.events.find((x) => x.id === e.target.value) ?? blank(initial.timelineId),
                  );
                  set(item);
                  setTags(item.tags.join("、"));
                  setPeople(item.people.join("、"));
                }}
              >
                <option value="">＋ 创建新事件</option>
                {board.events.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          事件名称
          <input
            autoFocus
            required
            maxLength={120}
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="只填名称即可保存"
          />
        </label>
        <div className="tl-clock-picker">
          <label htmlFor="event-timeline">所属时间线</label>
          <button type="button" onClick={createTimeline}>
            <Plus size={13} />
            新建时间线
          </button>
          <select
            ref={timelineSelect}
            id="event-timeline"
            value={draft.timelineId}
            onChange={(e) => patch({ timelineId: e.target.value })}
          >
            {board.clocks.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {modes[c.mode]}
              </option>
            ))}
          </select>
        </div>
        <div className="tl-pair">
          {clock.mode !== "order" && time("start")}
          <label>
            排序序号
            <input
              type="number"
              placeholder="可留空"
              value={draft.rank ?? ""}
              onChange={(e) => patch({ rank: e.target.value === "" ? null : Number(e.target.value) })}
            />
          </label>
        </div>
        <label>
          人物
          <input
            list="timeline-people"
            value={people}
            onChange={(e) => setPeople(e.target.value)}
            placeholder="用顿号分隔，如 阿棠、小禾"
          />
        </label>
        <datalist id="timeline-people">
          {docs
            .filter((d) => d.kind === "setting")
            .map((d) => (
              <option key={d.id} value={d.title} />
            ))}
        </datalist>
        <div className="tl-pair">
          <label>
            创作进度
            <select
              value={draft.progress}
              onChange={(e) => patch({ progress: e.target.value as StoryEvent["progress"] })}
            >
              {choices(stages)}
            </select>
          </label>
          <label>
            重要程度
            <select
              value={draft.importance}
              onChange={(e) => patch({ importance: e.target.value as StoryEvent["importance"] })}
            >
              {choices(levels)}
            </select>
          </label>
        </div>
        <details>
          <summary>时间范围与事件内容</summary>
          <div className="tl-pair">
            {clock.mode !== "order" && time("end")}
            <label>
              持续时间
              <input
                value={draft.duration}
                onChange={(e) => patch({ duration: e.target.value })}
                placeholder="如 两个小时"
              />
            </label>
          </div>
          <small>
            公历和相对天数按时间排列，序号用于同日排序。其他时间线按序号排列。明确的先后关系优先。
          </small>
          <label>
            地点
            <input value={draft.place} onChange={(e) => patch({ place: e.target.value })} />
          </label>
          <label>
            标签
            <input value={tags} placeholder="如 主线、旅店经营史" onChange={(e) => setTags(e.target.value)} />
          </label>
          <label>
            说明
            <textarea
              rows={4}
              maxLength={4000}
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </label>
          <label>
            结果
            <textarea
              rows={2}
              maxLength={2000}
              value={draft.outcome}
              onChange={(e) => patch({ outcome: e.target.value })}
            />
          </label>
        </details>
        <details>
          <summary>父事件与先后关系 · {draft.relations.length}</summary>
          <label>
            父事件
            <select value={draft.parentId} onChange={(e) => patch({ parentId: e.target.value })}>
              <option value="">独立事件</option>
              {options}
            </select>
          </label>
          {draft.relations.map((r, i) => (
            <div className="tl-line" key={i}>
              {links[r.kind]} · {events.find((x) => x.id === r.target)?.title}
              <button
                type="button"
                aria-label="移除关系"
                onClick={() => patch({ relations: draft.relations.filter((_, j) => j !== i) })}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <label>
            此事件与另一事件的关系
            <select value={relation} onChange={(e) => setRelation(e.target.value as keyof typeof links)}>
              {choices(links)}
            </select>
          </label>
          <div className="tl-line">
            <select aria-label="关联事件" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">选择事件</option>
              {options}
            </select>
            <button
              type="button"
              disabled={!target || draft.relations.some((r) => r.target === target && r.kind === relation)}
              onClick={() => {
                patch({ relations: [...draft.relations, { target, kind: relation }] });
                setTarget("");
              }}
            >
              <Plus size={14} />
              添加
            </button>
          </div>
        </details>
        <details open={selection || undefined}>
          <summary>原文来源 · {draft.sources.length}</summary>
          {draft.sources.map((s, i) => (
            <div key={i} className="tl-source">
              <div className="tl-line">
                <b>{docs.find((d) => d.id === s.documentId)?.title ?? "来源已删除"}</b>
                <button
                  type="button"
                  onClick={() => patch({ sources: draft.sources.filter((_, j) => j !== i) })}
                >
                  移除
                </button>
              </div>
              <small>{s.excerpt || "整篇文档"}</small>
              <select
                aria-label="来源类型"
                value={s.role}
                onChange={(e) =>
                  changeAnchor(i, {
                    role: e.target.value as Anchor["role"],
                    sourceRevision: docs.find((d) => d.id === s.documentId)?.revision ?? s.sourceRevision,
                  })
                }
              >
                {choices(roles)}
              </select>
            </div>
          ))}
          <small>在正文选中文字，点「事」可追加来源。需重新定位时，移除旧来源并关联新选区。</small>
          {active && !draft.sources.some((s) => s.documentId === active.id && !s.excerpt) && (
            <button
              type="button"
              onClick={() =>
                patch({
                  sources: [
                    ...draft.sources,
                    {
                      documentId: active.id,
                      sourceRevision: active.revision ?? "",
                      excerpt: "",
                      role: draft.sources.length ? "note" : "primary",
                    },
                  ],
                })
              }
            >
              ＋ 关联当前文档《{active.title}》
            </button>
          )}
        </details>
        <details>
          <summary>关联设定、文档与 Flag · {draft.documentIds.length}</summary>
          <input
            type="search"
            aria-label="搜索关联资料"
            placeholder="搜索项目文档"
            value={docQuery}
            onChange={(e) => setDocQuery(e.target.value)}
          />
          <div className="tl-docs">
            {docs
              .filter((d) => d.title.includes(docQuery))
              .map((d) => (
                <label key={d.id}>
                  <input
                    type="checkbox"
                    checked={draft.documentIds.includes(d.id)}
                    onChange={(e) =>
                      patch({
                        documentIds: e.target.checked
                          ? [...draft.documentIds, d.id]
                          : draft.documentIds.filter((id) => id !== d.id),
                      })
                    }
                  />
                  {d.kind === "flag" ? "⚑ " : ""}
                  {d.title}
                </label>
              ))}
          </div>
        </details>
      </fieldset>
    </form>
  );
}
