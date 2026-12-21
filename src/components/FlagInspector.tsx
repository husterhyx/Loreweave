import { useEffect, useState, useMemo, useRef, useLayoutEffect, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { createPortal } from "react-dom";
import { Flag, Plus, X, Pencil, ArrowUpRight, GitBranch, ChevronRight } from "lucide-react";
import type { ProjectDocument as Doc } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import { scopeTitle } from "./PassageTools";
import { sceneAt } from "../lib/scenes";
import {
  flagReport,
  replaceMarker,
  rememberFlagRoute,
  flagRoute,
  markers,
  readPlans,
  planTitle,
  phaseName,
  savePlan,
  newId,
  insertMarker,
  type Plan,
  type Hit,
  type Report,
  type Reports,
  type Phase,
  type Token,
} from "../lib/flagPlans";
import "../styles/flag-plans.css";

type Props = {
  projectId: string;
  active: Doc;
  docs: Doc[];
  chapters: Doc[];
  board?: Board;
  editor?: Editor | null;
  saved: number;
  navigate: (documentId: string, tokenId: string | null, targetId?: string, index?: number) => void;
  focus: (id: string, tokenId: string | null, index: number) => void;
};
type Choice = { id: string; title: string; short?: string };
const statusText = {
  absent: "本路线未出现",
  open: "待交代",
  review: "待核对",
  resolved: "已回收",
  stage: "阶段回收",
  incomplete: "路线待确定",
  deferred: "有意留白",
};
const label = (p: Plan) => phaseName(p) + " · " + planTitle(p);
const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id]);
const matches = (text: string, q: string) => text.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase());

function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog
      className={"fp fp-dialog" + (wide ? " fp-wide" : "")}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <strong>
          <Flag size={16} />
          {title}
        </strong>
        <button aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  );
}

function Multi({
  options,
  ids,
  change,
  name,
}: {
  options: Choice[];
  ids: string[];
  change: (ids: string[]) => void;
  name: string;
}) {
  const [q, search] = useState("");
  const list = [
    ...options,
    ...ids.filter((id) => !options.some((o) => o.id === id)).map((id) => ({ id, title: "已失效 · " + id })),
  ].filter((o) => matches(o.title, q));
  return (
    <div className="fp-multi">
      {options.length > 6 && (
        <input type="search" placeholder={"搜索" + name} value={q} onChange={(e) => search(e.target.value)} />
      )}
      <div>
        {list.map((o) => (
          <label key={o.id} className="fp-check">
            <input type="checkbox" checked={ids.includes(o.id)} onChange={() => change(toggle(ids, o.id))} />
            {o.title}
          </label>
        ))}
        {!list.length && <small>没有匹配的{name}</small>}
      </div>
    </div>
  );
}
function One({
  options,
  id,
  change,
  name,
}: {
  options: Choice[];
  id?: string;
  change: (s: string) => void;
  name: string;
}) {
  const [q, search] = useState("");
  return (
    <label>
      {name}
      {options.length > 6 && (
        <input type="search" placeholder={"搜索" + name} value={q} onChange={(e) => search(e.target.value)} />
      )}
      <select aria-label={name} value={id || ""} onChange={(e) => change(e.target.value)}>
        <option value="">未关联</option>
        {id && !options.some((o) => o.id === id) && <option value={id}>关联已失效</option>}
        {options
          .filter((o) => o.id === id || matches(o.title, q))
          .map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
      </select>
    </label>
  );
}
function Binding({
  options,
  value,
  change,
}: {
  options: Choice[];
  value: Pick<Plan, "setupIds" | "stage">;
  change: (patch: Partial<Plan>) => void;
}) {
  const ids = value.setupIds;
  return (
    <>
      <label>
        回收程度
        <select
          value={value.stage ? "stage" : "final"}
          onChange={(e) => change({ stage: e.target.value === "stage" })}
        >
          <option value="final">最终回收</option>
          <option value="stage">阶段回收 · 后续仍需交代</option>
        </select>
      </label>
      <div className="fp-line">
        <b>对应铺垫</b>
        <button onClick={() => change({ setupIds: null })} aria-pressed={ids == null}>
          自动
        </button>
        {options.length > 0 && (
          <button onClick={() => change({ setupIds: options.map((o) => o.id) })}>全部选择</button>
        )}
        <button aria-pressed={ids?.length === 0} onClick={() => change({ setupIds: [] })}>
          稍后指定
        </button>
      </div>
      {ids == null && <small>按阅读顺序自动匹配唯一待回收的铺垫。多个候选会提示核对。</small>}
      {(!!options.length || !!ids?.length) && (
        <Multi name="铺垫" options={options} ids={ids ?? []} change={(setupIds) => change({ setupIds })} />
      )}
    </>
  );
}
function Leave({
  plan,
  routes,
  current,
  save,
  close,
}: {
  plan: Plan;
  routes: Choice[];
  current: string;
  save: (p: Plan) => void;
  close: () => void;
}) {
  const old = plan.leaves ?? [];
  const existing = old.find((l) => l.routeId === current || l.routeId === "*");
  const [mode, set] = useState(existing?.routeId === "*" || !routes.length ? "all" : "one");
  const [ids, select] = useState(current ? [current] : []);
  const [reason, note] = useState(existing?.reason ?? "");
  const selected = mode === "all" ? ["*"] : mode === "one" ? [current] : ids;
  function apply(clear: boolean) {
    let rest = old.filter((l) => !selected.includes(l.routeId));
    if (mode === "all") rest = [];
    else if (old.some((l) => l.routeId === "*"))
      rest = routes
        .filter((r) => !selected.includes(r.id))
        .map((r) => ({ routeId: r.id, reason: old[0].reason }));
    save({
      ...plan,
      leaves: clear ? rest : [...rest, ...selected.map((routeId) => ({ routeId, reason: reason.trim() }))],
    });
  }
  return (
    <Modal title="有意留白" close={close}>
      <div className="fp-content">
        <strong>{planTitle(plan)}</strong>
        {routes.length > 0 && (
          <label>
            适用范围
            <select value={mode} onChange={(e) => set(e.target.value)}>
              <option value="one">仅当前路线 · {routes.find((r) => r.id === current)?.title}</option>
              <option value="some">指定多条路线</option>
              <option value="all">全部路线（含未来新增）</option>
            </select>
          </label>
        )}
        {mode === "some" && <Multi name="路线" options={routes} ids={ids} change={select} />}
        <label>
          留白原因（可选）
          <textarea
            maxLength={500}
            value={reason}
            onChange={(e) => note(e.target.value)}
            placeholder="希望读者在这个结局中保留什么疑问？"
          />
        </label>
        {old.length > 0 && (
          <small>
            已留白 ·{" "}
            {old
              .map((l) =>
                l.routeId === "*"
                  ? "全部路线"
                  : (routes.find((r) => r.id === l.routeId)?.title ?? "失效路线"),
              )
              .join("、")}
          </small>
        )}
        {mode !== "all" && old.some((l) => l.routeId === "*") && (
          <small>改为按现有路线分别保留，未来新增路线需单独指定。</small>
        )}
      </div>
      <footer>
        {old.length > 0 && (
          <button className="fp-danger" disabled={!selected.length} onClick={() => apply(true)}>
            撤销所选留白
          </button>
        )}
        <button onClick={close}>取消</button>
        <button className="fp-primary" disabled={!selected.length} onClick={() => apply(false)}>
          确认留白
        </button>
      </footer>
    </Modal>
  );
}

export function setupOptions(plans: Plan[], hits: Hit[], docs: Doc[]) {
  const options = new Map<string, Choice>();
  const byId = new Map(plans.map((p) => [p.id, p]));
  const chapters = new Map(docs.map((d) => [d.id, d.title]));
  const counts = new Map<string, number>();
  for (const h of hits) {
    if (h.phase !== "setup") continue;
    const key = h.planId || h.tokenId;
    if (!key || options.has(key)) continue;
    const plan = byId.get(key);
    const chapter = chapters.get(h.documentId) ?? "正文";
    const number = (counts.get(h.documentId) ?? 0) + 1;
    counts.set(h.documentId, number);
    const short = plan ? planTitle(plan) : chapter + " · 铺垫 " + number;
    options.set(key, { id: key, short, title: (plan ? short + " · " : "") + chapter + "　" + h.excerpt });
  }
  for (const p of plans) {
    if (p.phase === "setup" && !options.has(p.id)) {
      options.set(p.id, { id: p.id, short: planTitle(p), title: planTitle(p) + " · 尚未写入" });
    }
  }
  return [...options.values()];
}

function PlanForm({
  initial,
  existing,
  options,
  routes,
  docs,
  board,
  save,
  close,
}: {
  initial: Plan;
  existing: boolean;
  options: Choice[];
  routes: Choice[];
  docs: Doc[];
  board?: Board;
  save: (p: Plan) => void;
  close: () => void;
}) {
  const [p, set] = useState(initial);
  const change = (patch: Partial<Plan>) => set((prev) => ({ ...prev, ...patch }));
  return (
    <Modal
      title={(existing ? "编辑" : "添加") + (p.phase === "setup" ? "铺垫" : "回收") + "计划"}
      close={close}
    >
      <div className="fp-content">
        <label>
          短标题
          <input
            value={p.title ?? ""}
            autoFocus
            maxLength={100}
            onChange={(e) => change({ title: e.target.value })}
            placeholder={p.phase === "setup" ? "例如 钥匙上的两道刻痕" : "例如 打开七号房"}
          />
        </label>
        <label>
          构思（可选）
          <textarea
            value={p.note ?? ""}
            maxLength={2000}
            onChange={(e) => change({ note: e.target.value })}
            placeholder="写下这次出现的场景或意图"
          />
        </label>
        {p.phase === "payoff" && <Binding options={options} value={p} change={change} />}
        {(routes.length > 0 || !!p.routeIds?.length) && (
          <details>
            <summary>计划路线 · {p.routeIds?.length ? p.routeIds.length + " 条" : "通用"}</summary>
            <small>不选即通用。实际可见范围取决于正文，范围不一致会提示核对。</small>
            <Multi
              name="路线"
              options={routes}
              ids={p.routeIds ?? []}
              change={(routeIds) => change({ routeIds })}
            />
          </details>
        )}
        <details>
          <summary>
            关联设定、事件与秘密 · {[p.settingId, p.eventId, p.secretId].filter(Boolean).length}
          </summary>
          <One
            options={docs.filter((d) => d.kind === "setting")}
            id={p.settingId}
            name="人物或设定"
            change={(settingId) => change({ settingId })}
          />
          <One
            options={board?.events ?? []}
            id={p.eventId}
            name="正式事件"
            change={(eventId) => change({ eventId })}
          />
          <One
            options={board?.world?.secrets ?? []}
            id={p.secretId}
            name="秘密"
            change={(secretId) => change({ secretId })}
          />
          <small>关联不会改变事件时间或角色知情状态。</small>
        </details>
      </div>
      <footer>
        <button onClick={close}>取消</button>
        <button className="fp-primary" onClick={() => save(p)}>
          {existing ? "保存修改" : "插入计划块"}
        </button>
      </footer>
    </Modal>
  );
}

function Matrix({
  routes,
  plans,
  options,
  select,
  close,
  request,
}: {
  routes: Choice[];
  plans: Plan[];
  options: Choice[];
  select: (id: string) => void;
  close: () => void;
  request: (routeId: string) => Promise<Reports>;
}) {
  const [q, search] = useState("");
  const [columns, set] = useState<Record<string, Report>>({});
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const r of routes) {
        if (!live) return;
        try {
          const data = await request(r.id);
          if (live) set((prev) => ({ ...prev, [r.id]: Object.values(data.reports)[0] }));
        } catch (e) {
          if (live) fail(String(e));
          break;
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [request]);
  const shown = routes.filter((r) => matches(r.title, q));
  return (
    <Modal title="路线对照" wide close={close}>
      <div className="fp-content">
        <div className="fp-line">
          <small>
            已核对 {Object.keys(columns).length} / {routes.length} 条命名路线
          </small>
          <small>
            待核对{" "}
            {Object.values(columns).filter((c) => c.status === "review" || c.status === "incomplete").length}{" "}
            条
          </small>
          {routes.length > 4 && (
            <input type="search" value={q} placeholder="搜索路线" onChange={(e) => search(e.target.value)} />
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="fp-table">
          <table>
            <thead>
              <tr>
                <th>铺垫</th>
                {shown.map((r) => (
                  <th key={r.id}>
                    <button onClick={() => select(r.id)}>{r.title} ↗</button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {options.map((o) => (
                <tr key={o.id}>
                  <th>{plans.find((p) => p.id === o.id)?.title || o.title}</th>
                  {shown.map((r) => {
                    const col = columns[r.id],
                      row = col?.items.find((v) => v.phase === "setup" && v.key === o.id);
                    const key = col?.status === "incomplete" ? "incomplete" : row?.status;
                    return (
                      <td key={r.id}>
                        <button data-phase={key} onClick={() => select(r.id)}>
                          {!col ? "…" : key ? statusText[key] : "—"}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!options.length && <small>先在计划或正文中添加一处铺垫。</small>}
        <small>— 表示本路线未读到这处铺垫。点路线名或状态可核对原文。</small>
      </div>
    </Modal>
  );
}

function BodyPicker({
  editor,
  board,
  docs,
  chapters,
  edit,
  close,
}: {
  editor: Editor;
  board?: Board;
  docs: Doc[];
  chapters: Doc[];
  edit?: Hit;
  close: () => void;
}) {
  const [target, choose] = useState(edit?.targetId ?? "");
  const [q, search] = useState("");
  const [pay, setPay] = useState<Pick<Plan, "setupIds" | "stage"> | null>(
    edit?.phase === "payoff" && !edit.planId ? { setupIds: edit.setupIds, stage: edit.stage } : null,
  );
  const flags = docs.filter((d) => d.kind === "flag");
  const doc = flags.find((d) => d.id === target);
  const plans = readPlans(doc?.content ?? "");
  const hits = markers(chapters, target);
  const options = setupOptions(plans, hits, docs);
  const [error, fail] = useState("");
  const sel = editor.state.selection.$from;
  const scope = sceneAt(editor.state.doc, sel.pos)?.scene.storyScope;
  const inherited = scope ? "沿用本场 · " + scopeTitle(scope, board) : "沿用整篇";
  function mark(side: "left" | "right") {
    return (side === "left" ? sel.nodeBefore : sel.nodeAfter)?.marks.find((m) => m.type.name === "storyRoute")
      ?.attrs;
  }
  function title(a: ReturnType<typeof mark>) {
    if (!a) return inherited;
    if (a.storyScope) return scopeTitle(a.storyScope, board);
    return board?.branches?.routes.find((r) => r.id === a.routeId)?.name ?? (a.routeId ? "待核对" : "通用");
  }
  const left = mark("left"),
    right = mark("right");
  const [side, pick] = useState<"left" | "right" | "chapter">(
    left ? "left" : right && !sel.nodeBefore ? "right" : "chapter",
  );
  function apply(phase: Phase, p?: Plan) {
    if (!doc || editor.isDestroyed) return;
    const attrs: Token = {
      title: doc.title,
      phase,
      targetId: doc.id,
      planId: p?.id ?? null,
      tokenId: edit?.tokenId || newId(),
      stage: !p && phase === "payoff" && !!pay?.stage,
      setupIds: !p && phase === "payoff" ? (pay?.setupIds ?? null) : null,
    };
    if (edit) {
      if (edit.tokenId && hits.filter((h) => h.tokenId === edit.tokenId).length > 1) attrs.tokenId = newId();
      if (!replaceMarker(editor, edit, attrs)) {
        fail("标记位置已经变化，请重新打开。");
        return;
      }
    } else if (!insertMarker(editor, attrs, side)) {
      fail("请先将光标移到正文段落。");
      return;
    }
    close();
  }
  return (
    <Modal title={edit ? "修改正文标记" : "插入伏笔"} close={close}>
      <div className="fp-content">
        {!doc ? (
          <>
            <input
              type="search"
              placeholder="搜索伏笔名称"
              value={q}
              autoFocus
              onChange={(e) => search(e.target.value)}
            />
            {flags
              .filter((f) => matches(f.title, q))
              .map((f) => (
                <button
                  className="fp-pick"
                  key={f.id}
                  onClick={() => {
                    choose(f.id);
                    search("");
                  }}
                >
                  <Flag size={14} />
                  {f.title}
                  <ChevronRight size={15} />
                </button>
              ))}
            {!flags.some((f) => matches(f.title, q)) && <small>没有匹配的伏笔。</small>}
          </>
        ) : (
          <>
            <div className="fp-line">
              {(!edit || pay) && (
                <button
                  onClick={() => {
                    if (pay) setPay(null);
                    else choose("");
                    search("");
                  }}
                >
                  ‹ 返回
                </button>
              )}
              <strong>{doc.title}</strong>
            </div>
            {edit && !edit.tokenId && <small>这是旧版标记。确认后将保留原文，为这处标记单独编号。</small>}
            {!edit && (left || right) && (
              <label>
                标记适用范围
                <select value={side} onChange={(e) => pick(e.target.value as typeof side)}>
                  {left && <option value="left">随前文 · {title(left)}</option>}
                  {right && <option value="right">随后文 · {title(right)}</option>}
                  <option value="chapter">{inherited}</option>
                </select>
              </label>
            )}
            {pay ? (
              <Binding options={options} value={pay} change={(patch) => setPay({ ...pay, ...patch })} />
            ) : (
              <>
                <div className="fp-pair">
                  <button data-phase="open" onClick={() => apply("setup")}>
                    作为铺垫
                  </button>
                  <button
                    data-phase="resolved"
                    onClick={() => (options.length > 1 ? setPay({}) : apply("payoff"))}
                  >
                    作为回收
                  </button>
                </div>
                <button onClick={() => setPay({})}>指定对应铺垫或阶段回收…</button>
              </>
            )}
            {plans.length > 0 && (
              <>
                <b>沿用计划</b>
                {plans.length > 6 && (
                  <input
                    type="search"
                    placeholder="搜索计划"
                    value={q}
                    onChange={(e) => search(e.target.value)}
                  />
                )}
                {plans
                  .filter((p) => matches(label(p), q))
                  .map((p) => {
                    const count = hits.filter((h) => (h.planId || h.tokenId) === p.id).length;
                    return (
                      <button key={p.id} className="fp-pick" onClick={() => apply(p.phase, p)}>
                        <span data-phase={p.phase === "setup" ? "open" : "resolved"}>{phaseName(p)}</span>
                        <span>
                          {planTitle(p)}
                          {p.routeIds?.length ? (
                            <small>
                              {p.routeIds
                                .map(
                                  (id) =>
                                    board?.branches?.routes.find((r) => r.id === id)?.name ?? "失效路线",
                                )
                                .join("、")}
                            </small>
                          ) : null}
                        </span>
                        <small>{count ? "已出现 " + count + " 次" : "未写入"}</small>
                      </button>
                    );
                  })}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      {pay && doc && (
        <footer>
          <button onClick={close}>取消</button>
          <button className="fp-primary" onClick={() => apply("payoff")}>
            {edit ? "保存对应" : "插入回收"}
          </button>
        </footer>
      )}
    </Modal>
  );
}

function BodyPanel(props: Props) {
  const { active, editor, docs } = props;
  const [edit, set] = useState<Hit | null | undefined>();
  const hits = useMemo(() => markers([active]), [active]);
  const flags = docs.filter((d) => d.kind === "flag");
  return (
    <section className="fp fp-panel">
      <h2>伏笔（Flag） · {hits.length}</h2>
      <button className="fp-add" disabled={!flags.length || !editor} onClick={() => set(null)}>
        <Plus size={14} /> 插入伏笔
      </button>
      {!flags.length && <small>先新建一篇伏笔文档，即可在此插入标记。</small>}
      {hits.map((h, i) => {
        const d = flags.find((f) => f.id === h.targetId);
        const p = d && readPlans(d.content).find((p) => p.id === (h.planId || h.tokenId));
        return (
          <div key={i} className="fp-hit">
            <button onClick={() => props.focus(h.targetId, h.tokenId || null, h.index)}>
              <small data-phase={h.phase === "setup" ? "open" : "resolved"}>
                {phaseName(p ?? h)} · {d?.title ?? "伏笔已删除"}
              </small>
              {p ? planTitle(p) : h.planId ? "计划已移除" : h.excerpt}
            </button>
            {d && (
              <button aria-label="修改正文标记" onClick={() => set(h)}>
                <Pencil size={13} />
              </button>
            )}
            {d && (
              <button aria-label="打开伏笔文档" onClick={() => props.navigate(d.id, null)}>
                <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        );
      })}
      {edit !== undefined && editor && (
        <BodyPicker {...props} editor={editor} edit={edit ?? undefined} close={() => set(undefined)} />
      )}
    </section>
  );
}
type Panel = { kind: "form" | "leave"; plan: Plan } | { kind: "matrix" };
function Notebook({ active, projectId, board, editor, chapters, docs, navigate, saved }: Props) {
  const [panel, open] = useState<Panel>();
  const [error, fail] = useState("");
  const [data, set] = useState<{ result: Reports; key: string }>();
  const plans = useMemo(() => readPlans(active.content), [active.content]);
  const hits = useMemo(() => markers(chapters, active.id), [chapters, active.id]);
  const routes = useMemo(
    () => (board?.branches?.routes ?? []).map((r) => ({ id: r.id, title: r.name })),
    [board],
  );
  const [route, select] = useState(flagRoute(projectId, active.id));
  const current = routes.find((r) => r.id === route)?.id ?? routes[0]?.id ?? "";
  const [q, search] = useState("");
  const change = (id: string) => {
    rememberFlagRoute(projectId, active.id, id);
    select(id);
    search("");
    open(undefined);
  };
  // Free-form notes have no bearing on a route check.
  const draft = JSON.stringify({ type: "doc", content: plans.map((attrs) => ({ type: "flagPlan", attrs })) });
  const request = useMemo(
    () => (routeId: string) =>
      flagReport(projectId, {
        documentId: active.id,
        draft,
        ...(routeId ? { routeId } : {}),
      }),
    [projectId, active.id, draft, saved, board?.revision],
  );
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      request(current)
        .then((result) => {
          if (live) {
            set({ result, key: current });
            fail("");
          }
        })
        .catch((e) => {
          if (live) fail(String(e));
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [current, request]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const click = (e: MouseEvent) => {
      const id = (e.target as Element).closest<HTMLElement>("[data-flag-plan]")?.dataset.flagPlan;
      const p = plans.find((p) => p.id === id);
      if (p) open({ kind: "form", plan: p });
    };
    dom.addEventListener("click", click);
    return () => dom.removeEventListener("click", click);
  }, [editor, plans]);
  const hitsByDoc = useMemo(() => {
    const grouped = new Map<string, Map<string, Hit | null>>();
    for (const h of hits) {
      const doc = grouped.get(h.documentId) ?? new Map<string, Hit | null>();
      doc.set(h.tokenId, doc.has(h.tokenId) ? null : h);
      grouped.set(h.documentId, doc);
    }
    return grouped;
  }, [hits]);
  const report = data?.key === current ? data.result.reports[active.id] : undefined;
  const options = setupOptions(plans, hits, docs);
  const existing = (p: Plan) => plans.some((a) => a.id === p.id);
  const add = (phase: Phase) => open({ kind: "form", plan: { phase, title: "", id: newId() } });
  const save = (p: Plan) => {
    if (!editor || editor.isDestroyed || !savePlan(editor, p, existing(p))) {
      fail("计划位置已变化，请重新打开。");
      return;
    }
    open(undefined);
  };
  function leave(key: string) {
    const p = plans.find((p) => p.id === key) ?? {
      id: key,
      phase: "setup" as const,
      title: hits.find((h) => h.tokenId === key)?.excerpt.slice(0, 48) || "正文铺垫",
    };
    open({ kind: "leave", plan: p });
  }
  const close = () => open(undefined);
  const seen = new Set<string>();
  return (
    <section className="fp fp-panel">
      <h2>伏笔设计 · {plans.length}</h2>
      <div className="fp-pair">
        <button data-phase="open" disabled={!editor} onClick={() => add("setup")}>
          <Plus size={14} />
          铺垫
        </button>
        <button data-phase="resolved" disabled={!editor} onClick={() => add("payoff")}>
          <Plus size={14} />
          回收
        </button>
      </div>
      {!!plans.length && (
        <div>
          {plans.map((p, i) => {
            const used = hits.filter((h) => (h.planId || h.tokenId) === p.id);
            const setupNames = p.setupIds?.map(
              (id) => options.find((o) => o.id === id)?.short ?? "原铺垫已移除",
            );
            return (
              <div className="fp-planned" key={p.id + i}>
                <button className="fp-plan" onClick={() => open({ kind: "form", plan: p })}>
                  <small>
                    <span data-phase={p.phase === "setup" ? "open" : "resolved"}>{phaseName(p)}</span>　
                    {used.length ? "已出现 " + used.length + " 次" : "尚未写入"}
                  </small>
                  <b>{planTitle(p)}</b>
                  {p.phase === "payoff" && (
                    <small>
                      {setupNames == null
                        ? "自动对应"
                        : setupNames.length
                          ? "回应 " + setupNames.join("、")
                          : "待指定铺垫"}
                    </small>
                  )}
                  {p.leaves?.length ? (
                    <small>
                      有意留白 ·{" "}
                      {p.leaves
                        .map((l) =>
                          l.routeId === "*"
                            ? "全部路线"
                            : (routes.find((r) => r.id === l.routeId)?.title ?? "路线已失效"),
                        )
                        .join("、")}
                    </small>
                  ) : null}
                  {p.settingId && (
                    <small>设定 · {docs.find((d) => d.id === p.settingId)?.title ?? "已失效"}</small>
                  )}
                  {p.eventId && (
                    <small>事件 · {board?.events.find((e) => e.id === p.eventId)?.title ?? "已失效"}</small>
                  )}
                  {p.secretId && (
                    <small>
                      秘密 · {board?.world?.secrets.find((s) => s.id === p.secretId)?.title ?? "已失效"}
                    </small>
                  )}
                </button>
                {p.phase === "setup" &&
                  (!used.length ||
                    (!report?.items.some((row) => row.key === p.id) && !!p.leaves?.length)) && (
                    <button className="fp-leave" onClick={() => leave(p.id)}>
                      {p.leaves?.length ? "管理留白" : "预设留白"}
                    </button>
                  )}
              </div>
            );
          })}
        </div>
      )}
      <h2>回收情况</h2>
      {!!routes.length && (
        <>
          {routes.length > 6 && (
            <input placeholder="搜索路线" type="search" value={q} onChange={(e) => search(e.target.value)} />
          )}
          <select aria-label="核对路线" value={current} onChange={(e) => change(e.target.value)}>
            {routes
              .filter((r) => r.id === current || matches(r.title, q))
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
          </select>
          <button className="fp-add" onClick={() => open({ kind: "matrix" })}>
            <GitBranch size={14} />
            路线对照
          </button>
        </>
      )}
      {error ? (
        <small role="alert">{error}</small>
      ) : report ? (
        <div className="fp-summary">
          <strong data-phase={report.status}>{statusText[report.status]}</strong>
          <small>
            已回收 {report.resolved} · 待交代 {report.pending} · 留白 {report.deferred}
          </small>
        </div>
      ) : (
        <small>正在核对阅读顺序…</small>
      )}
      {data?.key === current && data.result.incomplete && (
        <small>有选择或条件尚未确定，暂只统计可见标记。</small>
      )}
      {report?.items.map((row, i) => {
        const h = hitsByDoc.get(row.documentId)?.get(row.tokenId);
        const p = plans.find((p) => p.id === row.key);
        const first = !seen.has(row.key);
        seen.add(row.key);
        return (
          <div key={i} className="fp-source">
            <button onClick={() => navigate(row.documentId, h?.tokenId || null, active.id, h?.index)}>
              <small data-phase={row.issue ? "review" : row.phase === "setup" ? "open" : "resolved"}>
                {row.phase === "setup"
                  ? row.repeat
                    ? "再次铺垫"
                    : "铺垫"
                  : row.stage
                    ? "阶段回收"
                    : "最终回收"}{" "}
                · {docs.find((d) => d.id === row.documentId)?.title} ↗
              </small>
              {p && <b>{planTitle(p)}</b>}
              {h?.excerpt}
            </button>
            {row.setupIds?.length ? (
              <small>
                {row.automatic ? "自动对应" : "回应"} ·{" "}
                {row.setupIds.map((k) => options.find((o) => o.id === k)?.short).join("、")}
              </small>
            ) : null}
            {row.issue && <small data-phase="review">{row.issue}</small>}
            {row.status && first && (
              <div className="fp-line">
                <small data-phase={row.status}>{statusText[row.status]}</small>
                {!!row.key &&
                  !!h &&
                  (!row.issue || !!p?.leaves?.length) &&
                  (row.status !== "resolved" || p?.leaves?.length) && (
                    <button onClick={() => leave(row.key)}>
                      {p?.leaves?.length ? "管理留白" : "有意留白"}
                    </button>
                  )}
              </div>
            )}
            {row.reason && <small>{row.reason}</small>}
          </div>
        );
      })}
      {panel?.kind === "form" && (
        <PlanForm
          docs={docs}
          board={board}
          routes={routes}
          options={options}
          initial={panel.plan}
          existing={existing(panel.plan)}
          save={save}
          close={close}
        />
      )}
      {panel?.kind === "leave" && (
        <Leave plan={panel.plan} routes={routes} current={current} save={save} close={close} />
      )}
      {panel?.kind === "matrix" && (
        <Matrix
          routes={routes}
          plans={plans}
          options={options}
          select={change}
          close={close}
          request={request}
        />
      )}
    </section>
  );
}
export function FlagInspector(props: Props) {
  return props.active.kind === "flag" ? <Notebook {...props} /> : <BodyPanel {...props} />;
}
