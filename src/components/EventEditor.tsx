import { Condition } from "./BranchForms";
import { emptyStory, initialRule } from "../lib/branches";
import { ChangesEditor, changeError, bindFields } from "./FactEditor";
import EventSchedules, { useDraftSchedules } from "./EventSchedules";
import { useEventImpact } from "./EventImpact";
import { useEffect, useMemo, useState } from "react";
import { Copy, GitBranch, ListTree, Plus, X } from "lucide-react";
import { matchesSetting } from "../lib/settings";
import SearchSelect, { documentChoice, type Choice } from "./SearchSelect";
import type { ProjectDocument } from "../lib/project-api";
import {
  blank,
  dateLabel,
  detachesSame,
  eventInput,
  levels,
  stages,
  roles,
  schedules,
  useSlots,
  vacant,
  unscheduled,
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
  options: Choice[];
  change: (v: Binding) => void;
  remove?: () => void;
  place?: boolean;
  index?: number;
}) {
  const selected = options.find((d) => d.id === value.id);
  const missing = value.id && !selected;
  return (
    <div>
      <div className="lw-binding">
        <input
          aria-label={place ? "地点" : index ? "参与者称谓 " + (index + 1) : "人物"}
          maxLength={120}
          value={value.name}
          required={!!value.id}
          placeholder={place ? "地点名称" : "事件中的称谓"}
          onChange={(e) => change({ ...value, name: e.target.value })}
        />
        <SearchSelect
          linked
          label={place ? "关联地点" : "关联参与者 " + (index + 1)}
          placeholder={place ? "搜索地点" : "搜人物或群体"}
          options={options}
          value={value.id}
          empty="仅保留文字"
          missing="待重新关联"
          prefer={value.name}
          change={(id) => {
            const target = options.find((d) => d.id === id);
            change({
              id,
              name:
                target && (!value.name.trim() || selected?.label === value.name) ? target.label : value.name,
            });
          }}
        />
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
type RelationKind = StoryEvent["relations"][number]["kind"];
const relationLabels: Record<RelationKind, string> = {
  before: "本事件必须早于所选事件",
  after: "本事件必须晚于所选事件",
  same: "两件事同时发生",
  parallel: "两件事跨线对应",
  causes: "本事件导致所选事件",
};
const relationTags: Record<RelationKind, string> = {
  before: "早于",
  after: "晚于",
  same: "同时",
  parallel: "跨线",
  causes: "导致",
};

function EventRelations({
  draft,
  options,
  patch,
}: {
  draft: StoryEvent;
  options: Choice[];
  patch: (values: Partial<StoryEvent>) => void;
}) {
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<RelationKind>("after");
  const { parentId, relations } = draft;
  const byId = useMemo(() => new Map(options.map((e) => [e.id, e])), [options]);
  const duplicate = relations.some((r) => r.target === target && r.kind === kind);
  return (
    <details className="tl-relations">
      <summary>
        父事件与先后关系
        <span>
          {[parentId && "已设父事件", relations.length ? relations.length + " 条关系" : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </summary>
      {!options.length && !parentId && !relations.length ? (
        <small>还没有其他事件。再创建一个事件后，就可以设置父事件和先后关系。</small>
      ) : (
        <>
          <div className="tl-relation-heading">
            <ListTree size={15} />
            <b>父事件</b>
            {parentId ? (
              <button type="button" onClick={() => patch({ parentId: "" })}>
                设为独立事件
              </button>
            ) : (
              <span>独立事件</span>
            )}
          </div>
          <SearchSelect
            label="父事件"
            placeholder="搜索父事件"
            empty="独立事件"
            options={options}
            value={parentId}
            change={(parentId) => patch({ parentId })}
          />
          <div className="tl-relation-heading">
            <GitBranch size={15} />
            <b>事件关系</b>
          </div>
          <SearchSelect
            label="关联事件"
            placeholder="搜索关联事件"
            empty={target ? "清除选择" : undefined}
            options={options}
            value={target}
            change={setTarget}
          />
          <div className="tl-relation-actions">
            <select
              aria-label="关系类型"
              value={kind}
              onChange={(e) => setKind(e.target.value as RelationKind)}
            >
              {choices(relationLabels)}
            </select>
            <button
              type="button"
              className="memory-primary"
              aria-label="添加事件关系"
              disabled={!byId.has(target) || duplicate}
              onClick={() => {
                patch({ relations: [...relations, { target, kind }] });
                setTarget("");
              }}
            >
              <Plus size={14} /> 添加
            </button>
          </div>
          {duplicate && <small role="status">已添加这条关系。</small>}
          {relations.map((r, i) => {
            const event = byId.get(r.target);
            return (
              <div className="tl-relation-item" key={r.kind + ":" + r.target}>
                <span title={relationLabels[r.kind]}>{relationTags[r.kind]}</span>
                <div>
                  <b>{event?.label ?? "原事件已不可用"}</b>
                  <small>{event?.detail}</small>
                </div>
                <button
                  type="button"
                  aria-label="移除关系"
                  title={"移除与「" + (event?.label ?? "原事件") + "」的关系"}
                  onClick={() => patch({ relations: relations.filter((_, j) => j !== i) })}
                >
                  <X size={15} />
                </button>
              </div>
            );
          })}
        </>
      )}
    </details>
  );
}

function ExtractionRequest({ projectId, active }: { projectId: string; active?: ProjectDocument }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const text =
    "请用 Loreweave MCP 整理项目 " +
    projectId +
    (active ? " 的文档 " + active.id + "《" + active.title + "》" : " 的近期正文") +
    "。先用 list_events 和 get_timeline 查重，按需读取来源。只提取重要事件，区分回忆与实际发生时间。跨线共用同一事件，修改时间前读全 schedules。时间不明时留待安排。用 propose_events 批量提交，引用原文和版本，不修改正文。";
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("manual");
    }
  }
  return (
    <div className="tl-extraction">
      <button type="button" onClick={copy}>
        <Copy size={14} />
        复制{active ? "本文" : ""}事件提取请求
      </button>
      <small role="status">
        {state === "copied"
          ? "已复制，请发送给已连接的 AI 客户端。"
          : state === "manual"
            ? "无法自动复制，请手动复制下方请求。"
            : "仅复制请求，不会自动调用 AI。"}
      </small>
      {state === "manual" && (
        <textarea
          aria-label="事件提取请求"
          rows={4}
          readOnly
          value={text}
          onFocus={(e) => e.target.select()}
        />
      )}
    </div>
  );
}

type Props = {
  projectId: string;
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
  impactConflict?: boolean;
};
export default function EventEditor({
  projectId,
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
  impactConflict = false,
}: Props) {
  const active = docs.find((d) => d.id === activeId);
  const memory = request?.memory;
  function seed(item: StoryEvent) {
    if (item.id === "")
      item = {
        ...item,
        title: memory ? Array.from(memory.text).slice(0, 60).join("") : "",
        description: memory?.text ?? "",
        tags: memory?.tags ?? item.tags,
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
  const [form, set] = useState(() => seed(initial));
  const { draft, scheduleBoard } = useDraftSchedules(board, form);
  useEffect(() => {
    if (!createdTimelineId) return;
    set((d) => {
      const previous = schedules(d);
      if (previous.some((s) => s.timelineId === createdTimelineId)) return d;
      const keep =
        !d.id &&
        previous.length === 1 &&
        unscheduled(previous[0]) &&
        !previous[0].duration &&
        !previous[0].end
          ? []
          : previous;
      return { ...d, ...useSlots([...keep, vacant(createdTimelineId)]) };
    });
    document.getElementById("event-timeline")?.focus();
  }, [createdTimelineId]);
  const [people, setPeople] = useState(() => initialBindings(draft));
  const { candidates, places } = useMemo(() => {
    const candidates: Choice[] = [],
      places: Choice[] = [];
    for (const d of docs) {
      if (d.kind !== "setting") continue;
      const base = d.setting?.base;
      if (base === "character" || base === "group") candidates.push(documentChoice(d));
      if (base === "place") places.push(documentChoice(d));
    }
    const names = new Intl.Collator("zh", { numeric: true });
    const byName = (a: Choice, b: Choice) => names.compare(a.label, b.label);
    return { candidates: candidates.sort(byName), places: places.sort(byName) };
  }, [docs]);
  const used = new Set(people.map((p) => p.id));
  const linked = people.flatMap((a) =>
    a.id ? [{ id: a.id, name: a.name.trim() }] : split(a.name).map((name) => ({ name, id: "" })),
  );
  const [tags, setTags] = useState(draft.tags.join("、"));
  const [docQuery, setDocQuery] = useState("");
  const [showDocs, setShowDocs] = useState(false);
  const patch = (v: Partial<StoryEvent>) => set((d) => ({ ...d, ...v }));

  const pendingDetach = schedules(draft).some((s) => s.position === "waiting" && s.detachSame === false);
  const detachSame = detachesSame(draft);
  const incomplete =
    !!changeError(bindFields(board, draft.changes ?? [])) ||
    pendingDetach ||
    schedules(draft).some((s) => (s.position === "before" || s.position === "after") && !s.relativeTo);
  const outdated = !!draft.id && board.events.find((e) => e.id === draft.id)?.revision !== draft.revision;
  const next = {
    ...draft,
    ...(detachSame ? { relations: draft.relations.filter((r) => r.kind !== "same") } : {}),
    people: linked.map((a) => a.name),
    participantIds: linked.some((a) => a.id) ? linked.map((a) => a.id) : [],
    placeId: draft.placeId ?? "",
    tags: split(tags),
  };
  const impact = useEventImpact(board, docs, next, impactConflict, projectId);
  const canSave = !busy && !outdated && !incomplete && !impact.blocked && !!draft.title.trim();
  const events = useMemo(() => {
    const clocks = new Map(board.clocks.map((c) => [c.id, c]));
    return board.events.map((e) => {
      const positions = schedules(e).map((s) => {
        const c = clocks.get(s.timelineId);
        return [c?.name, dateLabel(s, c)].filter(Boolean).join(" · ");
      });
      return {
        id: e.id,
        label: e.title,
        detail: positions.join(" / ") || "尚未安排",
      };
    });
  }, [board]);
  const options = useMemo(() => events.filter((e) => e.id !== draft.id), [events, draft.id]);
  const selection = !!request?.selection;
  const changeAnchor = (index: number, values: Partial<Anchor>) =>
    patch({ sources: draft.sources.map((s, i) => (i === index ? { ...s, ...values } : s)) });
  return (
    <form
      className="tl-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave)
          save({
            type: "save",
            ...(detachSame ? { detachSame: true } : {}),
            ...impact.guard,
            event: eventInput({
              ...next,
              ...(draft.changes ? { changes: bindFields(board, draft.changes) } : {}),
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
        <button className="memory-primary" disabled={!canSave}>
          保存事件
        </button>
      </div>
      <fieldset disabled={busy}>
        {impact.panel}
        {!draft.id && <ExtractionRequest key={activeId} projectId={projectId} active={active} />}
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
              <SearchSelect
                label={memory ? "关联关键事件记忆" : "将选区加入"}
                options={events}
                empty="＋ 创建新事件"
                value={draft.id}
                change={(id) => {
                  const item = seed(board.events.find((x) => x.id === id) ?? blank(initial.timelineId));
                  set(item);
                  setTags(item.tags.join("、"));
                  setPeople(initialBindings(item));
                }}
              />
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
        <EventSchedules board={scheduleBoard} draft={draft} patch={patch} createTimeline={createTimeline} />
        <div className="lw-binding-list">
          <div className="lw-field-head">
            <b>参与者</b>
            <button
              type="button"
              aria-label="添加参与者"
              onClick={() => setPeople([...people, { name: "", id: "" }])}
            >
              <Plus size={14} /> 添加
            </button>
          </div>
          {people.map((a, i) => (
            <BindingRow
              key={i}
              value={a}
              index={i}
              options={candidates.filter((d) => d.id === a.id || !used.has(d.id))}
              change={(v) => setPeople(people.map((b, j) => (j === i ? v : b)))}
              remove={people.length > 1 ? () => setPeople(people.filter((_, j) => j !== i)) : undefined}
            />
          ))}
          <small>右侧可搜名称、别名或类型。关联后保留左侧称谓。只写文字时可用顿号分隔多人。</small>
          <b>地点</b>
          <BindingRow
            place
            value={{ name: draft.place, id: draft.placeId ?? "" }}
            options={places}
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
          <summary>标签与事件内容</summary>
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
        <label className="rw-check">
          <input
            type="checkbox"
            checked={!!draft.minor}
            onChange={(e) => patch({ minor: e.target.checked })}
          />
          轻量事件（故事顺序中默认收起）
        </label>
        <details className="audit-requirement">
          <summary>发生前的状态要求 · {draft.requirement ? "已设置" : "可选"}</summary>
          <small>只在路线检查时核对，不改变事件是否发生。</small>
          {draft.requirement ? (
            <>
              <Condition
                data={{ board, story: board.branches ?? emptyStory, docs }}
                node={{ kind: "event", id: "", groupId: "", title: draft.title, eventId: draft.id }}
                rule={draft.requirement}
                change={(requirement) => patch({ requirement })}
              />
              <button type="button" onClick={() => patch({ requirement: null })}>
                移除要求
              </button>
            </>
          ) : (
            <button type="button" onClick={() => patch({ requirement: initialRule("fact") })}>
              <Plus size={14} />
              添加要求
            </button>
          )}
        </details>
        <ChangesEditor
          board={board}
          docs={docs}
          event={{ ...draft, participantIds: linked.map((a) => a.id) }}
          onChange={(changes) => patch({ changes })}
        />
        <EventRelations key={draft.id} draft={draft} options={options} patch={patch} />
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
          <small>在正文选中文字，点「事」可追加来源。选「回忆」可按讲述时点核对人物所知。需重新定位时，移除旧来源并关联新选区。</small>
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
        <details onToggle={(e) => setShowDocs(e.currentTarget.open)}>
          <summary>关联设定、文档与 Flag · {draft.documentIds.length}</summary>
          <input
            type="search"
            aria-label="搜索关联资料"
            placeholder="搜索项目文档"
            value={docQuery}
            onChange={(e) => setDocQuery(e.target.value)}
          />
          <div className="tl-docs">
            {showDocs &&
              docs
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
