import { useMemo, useState } from "react";
import { Plus, Trash2, ArrowRight } from "lucide-react";
import type { ProjectDocument } from "../lib/project-api";
import { type Board, type StoryEvent } from "../lib/timeline";
import {
  type Change,
  type Phase,
  phaseText,
  labels,
  categories,
  worldOf,
  describe,
  kinds,
  applies,
  snapshot,
} from "../lib/relations";
import SearchSelect, { documentChoice } from "./SearchSelect";
import "../styles/relations.css";

type Base = { board: Board; docs: ProjectDocument[] };

export function FactBadge({ kind }: { kind: Change["kind"] }) {
  return (
    <span className="rw-badge" data-fact-kind={kind}>
      {categories[kind]}
    </span>
  );
}

export function newFact(subject = "", kind: Change["kind"] = "relation"): Change {
  return {
    id: crypto.randomUUID(),
    subject,
    kind,
    value: kind === "knowledge" ? "知情" : "",
    phase: "after",
  };
}
export function nextFact(f: Change): Change {
  return {
    ...f,
    previous: f.ended ? "" : f.value,
    phase: "after",
    ended: false,
    note: "",
    reveal: undefined,
  };
}
export function allFacts(board: Board) {
  const records = new Map<string, Change>();
  for (const f of [
    ...worldOf(board).initial,
    ...board.events.filter((e) => e.progress !== "discarded").flatMap((e) => e.changes || []),
  ])
    if (!records.has(f.id)) records.set(f.id, f);
  return [...records.values()];
}
// Attributes and knowledge have one history per named field or secret.
// A relationship may have multiple independent histories between the same settings.
export function bindFields(board: Board, items: Change[]) {
  if (!items.length) return items;
  const history = allFacts(board);
  return items.map((f) => {
    if (f.kind === "relation") return f;
    const old = history.find(
      (o) =>
        o.kind === f.kind &&
        o.subject === f.subject &&
        (f.kind === "attribute" ? f.name === o.name : f.target === o.target),
    );
    if (!old) return f;
    return {
      ...f,
      id: old.id,
      format: old.kind === "attribute" ? old.format || "text" : f.format,
      options: old.options || f.options,
      secretId: f.reveal ? undefined : f.secretId || old.secretId,
    };
  });
}
export function changeError(items: Change[]) {
  const keys = new Set<string>();
  for (const f of items) {
    const key = JSON.stringify([
      f.kind === "relation" ? f.id : [f.kind, f.subject, f.name, f.target],
      f.phase || "after",
    ]);
    if (keys.has(key)) return "同一项在同一阶段只能变化一次";
    keys.add(key);
    if (
      !f.subject ||
      (f.kind !== "attribute" && !f.target) ||
      (f.kind === "attribute" && !f.name?.trim()) ||
      (!f.ended && !f.value.trim())
    )
      return "请补全设定变化的对象与内容";
    if (f.kind === "relation" && f.target === f.subject) return "关系需要两个不同的设定";
    if (!f.ended && f.format === "number" && !Number.isFinite(Number(f.value))) return "请输入有效数字";
    if (!f.ended && f.format === "boolean" && !["是", "否"].includes(f.value)) return "请选择是或否";
    if (!f.ended && f.format === "choice" && !f.options?.includes(f.value)) return "请选择有效的属性值";
  }
  return "";
}

function Properties({ fact, change }: { fact: Change; change: (p: Partial<Change>) => void }) {
  const [name, setName] = useState("");
  const props = fact.properties || {};
  return (
    <>
      {Object.entries(props).map(([k, v]) => (
        <div className="rw-line" key={k}>
          <b>{k}</b>
          <input
            aria-label={k}
            maxLength={240}
            value={v}
            onChange={(e) => change({ properties: { ...props, [k]: e.target.value } })}
          />
          <button
            type="button"
            onClick={() =>
              change({ properties: Object.fromEntries(Object.entries(props).filter(([a]) => a !== k)) })
            }
          >
            移除
          </button>
        </div>
      ))}
      <div className="rw-line">
        <input
          aria-label="自定义属性名称"
          placeholder="属性名称，如公开程度"
          value={name}
          maxLength={48}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="button"
          disabled={!name.trim() || Object.hasOwn(props, name.trim())}
          onClick={() => {
            change({ properties: { ...props, [name.trim()]: "" } });
            setName("");
          }}
        >
          添加属性
        </button>
      </div>
    </>
  );
}
export function FactForm({
  board,
  docs,
  f,
  initial = false,
  preferred = [],
  onChange,
}: Base & { f: Change; initial?: boolean; preferred?: string[]; onChange: (f: Change) => void }) {
  const w = worldOf(board);
  const [mode, setMode] = useState(!f.reverse ? "one" : f.reverse === f.value ? "both" : "pair");
  const patch = (p: Partial<Change>) => onChange({ ...f, ...p });
  const settings = docs
    .filter((d) => d.kind === "setting")
    .sort((a, b) => Number(preferred.includes(b.id)) - Number(preferred.includes(a.id)));
  const options = settings.map(documentChoice);
  const selected = settings.find((d) => d.id === f.subject);
  const secrets = w.secrets.map((s) => ({ id: s.id, label: s.title }));
  const definitions = allFacts(board);
  const known = definitions.find((a) => a.id === f.id);
  const definition =
    known ??
    (f.kind === "attribute" && f.name
      ? definitions.find((o) => o.kind === "attribute" && o.subject === f.subject && o.name === f.name)
      : undefined);
  const format = definition?.format || (definition ? "text" : f.format || "text");
  const choices = definition?.options ?? f.options;
  const guard =
    definition?.secretId ||
    (initial && known
      ? undefined
      : board.events
          .flatMap((e) => e.changes || [])
          .find((o) => o.id === (definition?.id || f.id) && o.secretId)?.secretId);
  const protectedBy = f.secretId || guard;
  // Keep a project's existing custom preset if it shares a new built-in name.
  const types = [...new Map([...kinds, ...w.types].map((t) => [t.name, t])).values()];
  function namesForTarget() {
    return labels(board, docs).get(f.target || "") || "已删除";
  }
  const prior = f.previous;
  function assign(v: string, reverse?: string) {
    const r = reverse ?? types.find((t) => t.name === v)?.reverse;
    if (r !== undefined) setMode(!r ? "one" : r === v ? "both" : "pair");
    patch({ value: v, reverse: r ?? (mode === "both" ? v : mode === "pair" ? f.reverse : "") });
  }
  return (
    <div className="rw-fact">
      {!known && (
        <div className="rw-tabs">
          {(Object.keys(categories) as Change["kind"][]).map((k) => (
            <button
              key={k}
              type="button"
              data-fact-kind={k}
              aria-pressed={f.kind === k}
              onClick={() =>
                onChange(
                  newFact(
                    k === "knowledge" && !["character", "group"].includes(selected?.setting?.base || "")
                      ? ""
                      : f.subject,
                    k,
                  ),
                )
              }
            >
              {categories[k]}
            </button>
          ))}
        </div>
      )}
      {known ? (
        <strong>
          {f.kind === "relation"
            ? [selected?.title, namesForTarget()].join(" → ")
            : (selected?.title || "原设定已删除") + " · " + (f.name || namesForTarget())}
        </strong>
      ) : (
        <>
          <span>{f.kind === "knowledge" ? "知情人物或群体" : "主体"}</span>
          <SearchSelect
            label="变化主体"
            value={f.subject}
            empty="选择设定"
            options={
              f.kind === "knowledge"
                ? settings
                    .filter((d) => ["character", "group"].includes(d.setting?.base || ""))
                    .map(documentChoice)
                : options
            }
            change={(subject) => patch({ subject, target: subject === f.target ? "" : f.target })}
          />
          {f.kind === "relation" && (
            <>
              <span>关系对象</span>
              <SearchSelect
                label="关系对象"
                value={f.target || ""}
                empty="选择另一项设定"
                options={options.filter((o) => o.id !== f.subject)}
                change={(target) => patch({ target })}
              />
            </>
          )}
          {f.kind === "knowledge" && (
            <>
              <span>秘密与信息</span>
              <SearchSelect
                label="关联秘密"
                value={f.target || ""}
                empty="选择秘密"
                options={secrets}
                change={(target) => patch({ target })}
              />
              {!secrets.length && <small>请先在关系中心的「秘密与信息」中新建资料。</small>}
            </>
          )}
          {f.kind === "attribute" && (
            <>
              {initial && !!selected?.setting?.attributes.length && (
                <select
                  aria-label="从普通属性带入"
                  value=""
                  onChange={(e) => {
                    const attr = selected.setting!.attributes.find((a) => a.key === e.target.value);
                    if (attr) patch({ name: attr.key, value: attr.value, format: "text" });
                  }}
                >
                  <option value="">从普通属性带入初始值…</option>
                  {selected.setting.attributes.map((a) => (
                    <option key={a.key}>{a.key}</option>
                  ))}
                </select>
              )}
              <label>
                属性名称
                <input
                  placeholder="如 身份、身体状态"
                  maxLength={48}
                  value={f.name || ""}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </label>
            </>
          )}
        </>
      )}
      {!initial && (
        <div className="rw-line">
          <select
            aria-label="生效阶段"
            value={f.phase || "after"}
            onChange={(e) => patch({ phase: e.target.value as Phase })}
          >
            {Object.entries(phaseText).map(([id, n]) => (
              <option key={id} value={id}>
                {n}生效
              </option>
            ))}
          </select>
          {known && (
            <label className="rw-check">
              <input
                type="checkbox"
                checked={!!f.ended}
                onChange={(e) => patch({ ended: e.target.checked })}
              />
              结束{categories[f.kind]}
            </label>
          )}
        </div>
      )}
      {prior != null && (
        <small>
          变化前　{prior || "未建立"}　<ArrowRight size={11} />　{f.ended ? "结束" : f.value || "未填写"}
        </small>
      )}
      {!f.ended && f.kind === "relation" && (
        <>
          <div className="rw-line">
            <select aria-label="常用关系" value="" onChange={(e) => assign(e.target.value)}>
              <option value="">常用关系…</option>
              {types.map((t) => (
                <option key={t.name}>{t.name}</option>
              ))}
            </select>
            <input
              aria-label="关系称谓"
              placeholder="也可直接填写"
              maxLength={48}
              value={f.value}
              onChange={(e) => assign(e.target.value)}
            />
          </div>
          <div className="rw-line">
            <select
              aria-label="关系方向"
              value={mode}
              onChange={(e) => {
                const m = e.target.value;
                setMode(m);
                patch({ reverse: m === "both" ? f.value : "" });
              }}
            >
              <option value="one">单向</option>
              <option value="both">双方相同</option>
              <option value="pair">双向不同称谓</option>
            </select>
            {mode === "pair" && (
              <input
                aria-label="反向称谓"
                placeholder="反向称谓"
                required
                maxLength={48}
                value={f.reverse || ""}
                onChange={(e) => patch({ reverse: e.target.value })}
              />
            )}
          </div>
        </>
      )}
      {!f.ended && f.kind === "attribute" && (
        <>
          <select
            aria-label="属性类型"
            value={format}
            disabled={!!definition}
            onChange={(e) =>
              patch({
                format: e.target.value as Change["format"],
                value: e.target.value === "boolean" ? "是" : "",
              })
            }
          >
            <option value="text">文字</option>
            <option value="number">数字</option>
            <option value="boolean">是 / 否</option>
            <option value="choice">单选</option>
          </select>
          {format === "choice" && (
            <input
              aria-label="可选值"
              placeholder="用顿号分隔，如 健康、受伤"
              value={choices?.join("、") || ""}
              readOnly={!!definition}
              onChange={(e) => patch({ options: e.target.value.split(/[、,，]/) })}
            />
          )}
          {format === "choice" || format === "boolean" ? (
            <select aria-label="属性值" value={f.value} onChange={(e) => patch({ value: e.target.value })}>
              <option value="">选择属性值</option>
              {(format === "boolean" ? ["是", "否"] : choices || []).map((v, i) => (
                <option key={i}>{v}</option>
              ))}
            </select>
          ) : (
            <input
              aria-label="属性值"
              type={format === "number" ? "number" : "text"}
              step="any"
              maxLength={240}
              placeholder="填写属性值"
              value={f.value}
              onChange={(e) => patch({ value: e.target.value })}
            />
          )}
        </>
      )}
      {!f.ended && f.kind === "knowledge" && (
        <select aria-label="知情程度" value={f.value} onChange={(e) => patch({ value: e.target.value })}>
          <option>知情</option>
          <option>线索</option>
        </select>
      )}
      {f.kind !== "knowledge" && (guard || f.reveal) && (
        <div className="rw-block">
          <small>
            {f.reveal
              ? "公开查询将读到这条资料。"
              : "受保护 · " + (secrets.find((s) => s.id === protectedBy)?.label || "关联秘密")}
          </small>
          <label className="rw-check">
            <input
              type="checkbox"
              checked={!!f.reveal}
              onChange={(e) =>
                patch({
                  reveal: e.target.checked || undefined,
                  secretId: e.target.checked ? undefined : guard,
                })
              }
            />
            {initial ? "解除初始资料的保护" : "从本次变化生效时解除保护"}
          </label>
          {!initial && f.reveal && <small>仅公开本次变化的值，不公开此前资料或秘密原文。</small>}
        </div>
      )}
      <details>
        <summary>{f.kind === "relation" ? "数值、属性与说明" : "补充说明"}</summary>
        {f.kind === "relation" && (
          <>
            <label>
              关系数值（可选）
              <input
                type="number"
                step="any"
                value={f.level ?? ""}
                onChange={(e) => patch({ level: e.target.value ? Number(e.target.value) : undefined })}
              />
            </label>
            <Properties fact={f} change={patch} />
          </>
        )}
        {f.kind !== "knowledge" && secrets.length > 0 && !f.reveal && (
          <>
            <span>关联秘密（限制 AI 读取）</span>
            <SearchSelect
              label="关联秘密"
              value={protectedBy || ""}
              empty={guard ? undefined : "无保密限制"}
              options={secrets}
              change={(secretId) => patch({ secretId, reveal: undefined })}
            />
          </>
        )}
        <textarea
          placeholder="变化原因或补充说明"
          maxLength={1000}
          value={f.note || ""}
          onChange={(e) => patch({ note: e.target.value })}
        />
      </details>
    </div>
  );
}
export function ChangeList({ board, docs, items }: Base & { items: Change[] }) {
  const names = labels(board, docs);
  return (
    <div className="rw-summary">
      {items.map((f, i) => (
        <div key={i}>
          <div className="rw-meta">
            <FactBadge kind={f.kind} />
            <small>{f.phase ? phaseText[f.phase] : "初始"}</small>
          </div>
          <b>{describe(f, names)}</b>
          {f.previous && <small>原为 {f.previous}</small>}
          {f.note && <span>{f.note}</span>}
          {Object.entries(f.properties || {}).map(([k, v]) => (
            <span key={k}>
              {k} · {v}
            </span>
          ))}
          {f.reveal && <small>此项已解除保护</small>}
          {f.secretId && <small>受保护 · {names.get(f.secretId)}</small>}
        </div>
      ))}
    </div>
  );
}
export function ChangesEditor({
  board,
  docs,
  event,
  onChange,
  focus = "",
  expanded = false,
  showError = true,
}: Base & {
  event: StoryEvent;
  focus?: string;
  onChange: (items: Change[]) => void;
  expanded?: boolean;
  showError?: boolean;
}) {
  const items = event.changes || [],
    w = worldOf(board),
    names = labels(board, docs);
  const validIds = new Set(docs.filter((d) => d.kind === "setting").map((d) => d.id));
  const preferred = [
    focus,
    ...(event.participantIds || []),
    event.placeId || "",
    ...event.documentIds,
  ].filter((id) => validIds.has(id));
  const options = useMemo(() => allFacts(board), [board])
    .slice()
    .sort((a, b) => Number(preferred.includes(b.subject)) - Number(preferred.includes(a.subject)));
  const [editing, edit] = useState(expanded ? 0 : -1);
  function add(f: Change) {
    edit(items.length);
    onChange([...items, f]);
  }
  const err = showError && changeError(bindFields(board, items));
  return (
    <section className="rw-changes">
      <div className="rw-line">
        <b>设定变化 · {items.length}</b>
        <button type="button" onClick={() => add(newFact(preferred[0]))}>
          <Plus size={14} /> 新建变化
        </button>
      </div>
      {!!options.length && (
        <SearchSelect
          label="改变已有关系或属性"
          value=""
          empty="选择已有关系或属性进行更改"
          options={options.map((f) => ({ id: f.id, label: describe(f, names) }))}
          change={(id) => {
            const f = options.find((o) => o.id === id);
            if (!f) return;
            const previous = event.id
              ? snapshot(board, [
                  { eventId: event.id, timelineId: event.timelineId, phase: "before" },
                ]).now.get(id)?.fact
              : undefined;
            add(nextFact(previous ?? w.initial.find((o) => o.id === id) ?? f));
          }}
        />
      )}
      {items.map((f, i) => (
        <div className="rw-item" data-fact-kind={f.kind} key={i}>
          <div className="rw-line">
            <button type="button" aria-expanded={editing === i} onClick={() => edit(editing === i ? -1 : i)}>
              {editing === i ? "▾" : "▸"}{" "}
              {f.ended || (f.value && f.subject) ? describe(f, names) : "填写" + categories[f.kind] + "变化"}
            </button>
            <button
              type="button"
              aria-label={"移除变化 " + (i + 1)}
              onClick={() => {
                edit(-1);
                onChange(items.filter((_, n) => n !== i));
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
          {editing === i && (
            <>
              <FactForm
                key={event.id + f.id}
                board={board}
                docs={docs}
                f={f}
                preferred={preferred}
                onChange={(v) => onChange(items.map((old, n) => (n === i ? v : old)))}
              />
              {f.kind === "knowledge" && f.target && !!event.participantIds?.some(Boolean) && (
                <button
                  type="button"
                  onClick={() => {
                    const ids = [...new Set(event.participantIds!.filter(Boolean))];
                    const missing = ids.filter(
                      (id) =>
                        !items.some(
                          (x) => x.kind === "knowledge" && x.target === f.target && x.subject === id,
                        ),
                    );
                    onChange([
                      ...items.filter((x) => x !== f || !!x.subject),
                      ...missing.map((subject) => ({ ...f, id: crypto.randomUUID(), subject })),
                    ]);
                    edit(-1);
                  }}
                >
                  添加全部已关联参与者为知情者
                </button>
              )}
            </>
          )}
        </div>
      ))}
      {err && <small role="alert">{err}</small>}
    </section>
  );
}
