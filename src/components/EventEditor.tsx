import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { matchesSetting, typeLabel } from "../lib/settings";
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
type Binding = { name: string; id: string };
const initialBindings = (e: StoryEvent): Binding[] =>
  e.people.length
    ? e.people.map((name, i) => ({ name, id: e.participantIds?.[i] ?? "" }))
    : [{ name: "", id: "" }];
function BindingRow({
  value,
  options,
  change,
  remove,
  place = false,
  index = 0,
}: {
  value: Binding;
  options: ProjectDocument[];
  change: (v: Binding) => void;
  remove?: () => void;
  place?: boolean;
  index?: number;
}) {
  const selected = options.find((d) => d.id === value.id);
  const missing = value.id && !selected;
  const sorted = options
    .slice()
    .sort(
      (a, b) =>
        Number(matchesSetting(b, value.name)) - Number(matchesSetting(a, value.name)) ||
        a.title.localeCompare(b.title, "zh"),
    );
  return (
    <div>
      <div className="lw-binding">
        <input
          aria-label={place ? "地点" : index ? "参与者称谓 " + (index + 1) : "人物"}
          maxLength={120}
          value={value.name}
          required={!!value.id}
          placeholder={place ? "地点名称" : value.id ? "事件中的称谓" : "输入称谓或直接选择"}
          onChange={(e) => change({ ...value, name: e.target.value })}
        />
        <select
          aria-label={place ? "关联地点" : "关联参与者 " + (index + 1)}
          value={value.id}
          onChange={(e) => {
            const id = e.target.value;
            const target = options.find((d) => d.id === id);
            change({
              id,
              name:
                target && (!value.name.trim() || selected?.title === value.name) ? target.title : value.name,
            });
          }}
        >
          <option value="">仅保留文字</option>
          {missing && <option value={value.id}>待重新关联</option>}
          {sorted.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title} · {typeLabel(d)}
            </option>
          ))}
        </select>
        {remove && (
          <button type="button" title="移除此参与者" onClick={remove}>
            <X size={14} />
          </button>
        )}
      </div>
      {missing && <small className="lw-bind-warning">设定已删除或类型已改变，请重新关联或保留文字。</small>}
    </div>
  );
}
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
  const [people, setPeople] = useState(() => initialBindings(draft));
  const candidates = docs.filter(
    (d) => d.kind === "setting" && (d.setting?.base === "character" || d.setting?.base === "group"),
  );
  const linked = people.flatMap((a) =>
    a.id ? [{ id: a.id, name: a.name.trim() }] : split(a.name).map((name) => ({ name, id: "" })),
  );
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
            event: eventInput({
              ...draft,
              people: linked.map((a) => a.name),
              participantIds: linked.some((a) => a.id) ? linked.map((a) => a.id) : [],
              placeId: draft.placeId ?? "",
              tags: split(tags),
            }),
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
                  setPeople(initialBindings(item));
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
        <div className="lw-binding-list">
          <div className="lw-field-head">
            <b>参与者</b>
            <button type="button" onClick={() => setPeople([...people, { name: "", id: "" }])}>
              <Plus size={14} /> 添加
            </button>
          </div>
          {people.map((a, i) => (
            <BindingRow
              key={i}
              value={a}
              index={i}
              options={candidates.filter((d) => d.id === a.id || !people.some((x) => x.id === d.id))}
              change={(v) => setPeople(people.map((b, j) => (j === i ? v : b)))}
              remove={people.length > 1 ? () => setPeople(people.filter((_, j) => j !== i)) : undefined}
            />
          ))}
          <small>可选人物或群体，事件中保留原称谓。未关联时可用顿号分隔多人。</small>
          <b>地点</b>
          <BindingRow
            place
            value={{ name: draft.place, id: draft.placeId ?? "" }}
            options={docs.filter((d) => d.kind === "setting" && d.setting?.base === "place")}
            change={(v) => patch({ place: v.name, placeId: v.id })}
          />
        </div>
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
              .filter((d) => matchesSetting(d, docQuery))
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
