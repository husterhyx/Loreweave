import { useState } from "react";
import { ChevronRight, X } from "lucide-react";
import type { ProjectDocument } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import type { Scope } from "../lib/branches";
import { sceneStages, views, type Scene } from "../lib/scenes";
import { povProblem } from "../lib/settings";
import SearchSelect, { documentChoice, type Choice } from "./SearchSelect";
import { scopeTitle } from "./PassageTools";

function Many({
  label,
  choices,
  picked,
  set,
}: {
  label: string;
  choices: Choice[];
  picked: string[];
  set: (ids: string[]) => void;
}) {
  return (
    <div className="sc-many">
      <span>{label}</span>
      {picked.map((id) => (
        <button key={id} title="移除" onClick={() => set(picked.filter((x) => x !== id))}>
          {choices.find((c) => c.id === id)?.label ?? "已失效"}
          <X size={12} />
        </button>
      ))}
      <SearchSelect
        label={label}
        options={choices.filter((c) => !picked.includes(c.id))}
        value=""
        empty={"＋ 选择" + label}
        change={(id) => {
          if (id) set([...picked, id]);
        }}
      />
    </div>
  );
}
function SceneScope({
  board,
  value,
  set,
  events,
}: {
  board?: Board;
  value?: Scope;
  set: (s?: Scope) => void;
  events: Choice[];
}) {
  const routes = board?.branches?.routes ?? [];
  const conditions =
    board?.branches?.nodes.flatMap((n) =>
      n.kind === "choice"
        ? (n.options ?? []).map((o) => ({
            id: JSON.stringify([n.id, o.id]),
            detail: n.title,
            label: o.label,
          }))
        : n.kind === "condition"
          ? [{ id: JSON.stringify([n.id, ""]), label: n.title, detail: "条件成立" }]
          : [],
    ) ?? [];
  return (
    <>
      <label>
        场景适用范围
        <select
          value={value?.kind ?? ""}
          onChange={(e) => {
            const kind = e.target.value as Scope["kind"] | "";
            set(
              !kind
                ? undefined
                : kind === "routes"
                  ? { kind, ids: [] }
                  : kind === "event" || kind === "node"
                    ? { kind, id: "" }
                    : { kind },
            );
          }}
        >
          <option value="">沿用整篇正文</option>
          <option value="common">通用</option>
          <option value="routes">指定路线</option>
          <option value="event">跟随事件</option>
          <option value="node">满足条件</option>
          <option value="pending">待确定</option>
        </select>
      </label>
      {value?.kind === "routes" && (
        <Many
          label="适用路线"
          choices={routes.map((r) => ({ id: r.id, label: r.name }))}
          picked={value.ids}
          set={(ids) => set({ kind: "routes", ids })}
        />
      )}
      {value?.kind === "event" && (
        <SearchSelect
          label="适用事件"
          empty="选择事件"
          options={events}
          value={value.id}
          change={(id) => set({ kind: "event", id })}
        />
      )}
      {value?.kind === "node" && (
        <SearchSelect
          label="适用条件"
          empty="选择条件或选项"
          options={conditions}
          value={value.id ? JSON.stringify([value.id, value.optionId ?? ""]) : ""}
          change={(key) => {
            const [id, optionId] = key ? JSON.parse(key) : ["", ""];
            set({ kind: "node", id, optionId: optionId || undefined });
          }}
        />
      )}
      <small>局部文字的路线优先于场景。改变场景范围不会改写事件或时间锚点。</small>
    </>
  );
}
type Props = {
  initial: Scene;
  board?: Board;
  docs: ProjectDocument[];
  plan?: boolean;
  create?: boolean;
  hint?: string;
  close: () => void;
  save: (s: Scene) => void | Promise<void>;
  remove?: () => void | Promise<void>;
};
export default function SceneForm({ initial, board, docs, plan, create, hint, close, save, remove }: Props) {
  const [s, edit] = useState(initial);
  const [busy, wait] = useState(false);
  const [confirm, ask] = useState(false);
  const [error, fail] = useState("");
  const patch = (diff: Partial<Scene>) => edit({ ...s, ...diff });
  const settings = docs.filter((d) => d.kind === "setting");
  const people = settings.filter((d) => !d.setting || !povProblem(d)).map(documentChoice);
  const viewer = settings.find((d) => d.id === s.pov);
  const problem = s.pov ? povProblem(viewer) : undefined;
  const cast = settings
    .filter((d) => ["character", "group"].includes(d.setting?.base ?? "character"))
    .map(documentChoice);
  const places = settings.filter((d) => d.setting?.base === "place" || !d.setting).map(documentChoice);
  const events =
    board?.events.filter((e) => e.progress !== "discarded").map((e) => ({ id: e.id, label: e.title })) ?? [];
  const fields = s.fields ?? [];
  const scope = s.storyScope;
  const invalid =
    s.view === "limited" && !s.pov
      ? "请选择限知人物"
      : scope?.kind === "routes" && !scope.ids.length
        ? "请至少选择一条路线"
        : (scope?.kind === "event" || scope?.kind === "node") && !scope.id
          ? "请补全场景的适用范围"
          : "";
  async function submit(deleting = false) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      if (deleting) await remove?.();
      else
        await save({
          ...s,
          title: s.title.trim(),
          fields: fields.filter((f) => f.name.trim() || f.value.trim()),
        });
      close();
    } catch (e) {
      fail(String(e));
      wait(false);
    }
  }
  return (
    <div
      className="overlay lw-setup sc-layer"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="场景资料"
        className="sc-dialog"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header>
          <b>{create ? (plan ? "新建场景计划" : "标记场景") : "编辑场景"}</b>
          <small>{plan ? "待安排" : "正文场景"}</small>
          <button title="关闭场景资料" disabled={busy} onClick={close}>
            ×
          </button>
        </header>
        <div className="sc-fields">
          {hint && <small>{hint}</small>}
          <div className="sc-pair">
            <label>
              场景名称
              <input
                autoFocus
                maxLength={80}
                value={s.title}
                placeholder="可留空，按顺序编号"
                onChange={(e) => patch({ title: e.target.value })}
              />
            </label>
            <label>
              进度
              <select value={s.stage} onChange={(e) => patch({ stage: e.target.value as Scene["stage"] })}>
                {Object.entries(sceneStages).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="sc-pair">
            <div>
              <span>主要地点</span>
              <SearchSelect
                label="主要地点"
                options={places}
                value={s.place ?? ""}
                empty="未指定"
                change={(place) => patch({ place })}
              />
            </div>
            <label>
              叙事视角
              <select
                aria-label="叙事视角"
                value={s.view ?? "unset"}
                onChange={(e) => patch({ view: e.target.value as Scene["view"], pov: undefined })}
              >
                {Object.entries(views).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {s.view === "limited" && (
            <div>
              <SearchSelect
                label="限知人物"
                options={people}
                empty="选择视角人物"
                value={s.pov ?? ""}
                missing={viewer?.title ?? "原视角设定已失效"}
                change={(pov) => patch({ pov })}
              />
              {problem ? (
                <small className="sc-caution" role="status">{problem} 可先保存{plan ? "计划" : "场景"}，暂不核对知情。</small>
              ) : !s.pov && (
                <small>找不到人物？请检查设定的主类型是否为人物或继承人物的自定义类型。</small>
              )}
            </div>
          )}
          <label>
            场景摘要
            <textarea
              rows={2}
              maxLength={1500}
              placeholder="这一场发生了什么？"
              value={s.summary ?? ""}
              onChange={(e) => patch({ summary: e.target.value })}
            />
          </label>
          <details>
            <summary>
              <ChevronRight size={14} />
              剧情路线 <small>{scopeTitle(scope, board) || "沿用整篇正文"}</small>
            </summary>
            <SceneScope
              board={board}
              value={scope}
              events={events}
              set={(storyScope) => patch({ storyScope })}
            />
          </details>
          <details>
            <summary>
              <ChevronRight size={14} />
              出场与事件计划{" "}
              <small>
                {s.cast?.length ?? 0} 人 · {s.events?.length ?? 0} 个事件
              </small>
            </summary>
            <Many label="计划出场" choices={cast} picked={s.cast ?? []} set={(ids) => patch({ cast: ids })} />
            <Many
              label="计划事件"
              choices={events}
              picked={s.events ?? []}
              set={(ids) => patch({ events: ids })}
            />
            <small>计划仅供写作参考。正式事件仍由时间线管理，人物状态仍由事件变化决定。</small>
          </details>
          <details>
            <summary>
              <ChevronRight size={14} />
              写作意图、氛围与自定义资料
            </summary>
            <label>
              场景目的
              <input value={s.purpose ?? ""} onChange={(e) => patch({ purpose: e.target.value })} />
            </label>
            <label>
              氛围
              <input value={s.mood ?? ""} onChange={(e) => patch({ mood: e.target.value })} />
            </label>
            {fields.map((f, i) => (
              <div className="sc-field" key={i}>
                <input
                  placeholder="属性名"
                  value={f.name}
                  onChange={(e) =>
                    patch({ fields: fields.map((v, j) => (i === j ? { ...v, name: e.target.value } : v)) })
                  }
                />
                <input
                  placeholder="内容"
                  value={f.value}
                  onChange={(e) =>
                    patch({ fields: fields.map((v, j) => (i === j ? { ...v, value: e.target.value } : v)) })
                  }
                />
                <button title="删除属性" onClick={() => patch({ fields: fields.filter((_, j) => j !== i) })}>
                  ×
                </button>
              </div>
            ))}
            <button onClick={() => patch({ fields: [...fields, { name: "", value: "" }] })}>＋ 添加属性</button>
          </details>
        </div>
        {(invalid || error) && <p role="alert">{error || invalid}</p>}
        {confirm ? (
          <footer>
            <span>{plan ? "删除这份场景计划？" : "仅移除场景标记和资料，保留全部正文？"}</span>
            <button onClick={() => ask(false)}>取消</button>
            <button className="sc-danger" disabled={busy} onClick={() => void submit(true)}>
              确认移除
            </button>
          </footer>
        ) : (
          <footer>
            {remove && (
              <button className="sc-danger" disabled={busy} onClick={() => ask(true)}>
                {plan ? "删除计划" : "移除标记"}
              </button>
            )}
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button disabled={busy || !!invalid} className="sc-primary" onClick={() => void submit()}>
              {create ? (plan ? "保存计划" : "标记场景") : "保存场景"}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}
