import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, GripVertical, MoveRight, PanelsTopLeft, Pencil, Plus, Search, X } from "lucide-react";
import type { ProjectDocument } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import {
  arrange,
  chapterScenes,
  freshScene,
  manuscript,
  routeOf,
  sceneStages,
  sceneTitle,
  updateScene,
  views,
  type Scene,
  type SceneMutation,
} from "../lib/scenes";
import { scopeTitle } from "./PassageTools";
import SearchSelect, { documentChoice } from "./SearchSelect";
import SceneForm from "./SceneForm";
import { povProblem } from "../lib/settings";
import { scopeFromAttrs } from "../lib/branches";

type Card = { scene: Scene; doc?: ProjectDocument; index: number; count?: number };
type Placement = { card: Card; docId: string; before: string };
type Props = {
  docs: ProjectDocument[];
  chapters: ProjectDocument[];
  activeId: string | null;
  plans: Scene[];
  board?: Board;
  save: (data: SceneMutation) => Promise<void>;
  jump: (doc: string, id: string) => void;
  close: () => void;
  ready: boolean;
  error: string;
};
export default function SceneBoard({
  docs,
  chapters,
  plans,
  board,
  save,
  jump,
  close,
  activeId,
  ready,
  error,
}: Props) {
  const el = useRef<HTMLDialogElement>(null);
  const [section, select] = useState("");
  const [search, find] = useState("");
  const [status, filter] = useState("");
  const [draft, edit] = useState<Card & { create?: boolean }>();
  const [move, to] = useState<Placement>();
  const [preserve, keep] = useState(true);
  const [busy, wait] = useState(false);
  const [warning, fail] = useState("");
  const [notice, say] = useState("");
  const drag = useRef<Card | undefined>(undefined);
  const [drop, highlight] = useState("");
  useEffect(() => {
    const dialog = el.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);
  const rows = useMemo(
    () =>
      chapters.map((doc) => ({
        doc,
        cards: chapterScenes(doc).map(({ scene, start, end }, index) => ({
          scene,
          index,
          doc,
          count: end - start,
        })),
      })),
    [chapters],
  );
  const total = rows.reduce((a, r) => a + r.cards.length, 0);
  const name = (id?: string) => (id ? (byId.get(id)?.title ?? "设定已移除") : "");
  const details = (s: Scene) =>
    [
      name(s.place),
      s.view === "limited" ? name(s.pov) + "视角" : s.view && s.view !== "unset" ? views[s.view] : "",
      s.view === "limited" && povProblem(byId.get(s.pov ?? "")) ? "视角资料待核对" : "",
    ].filter(Boolean);
  const route = (card: Card) =>
    scopeTitle(card.doc ? routeOf(card.doc, card.scene) : card.scene.storyScope, board);
  function matches(c: Card) {
    const s = c.scene;
    return (
      (!status || status === s.stage) &&
      [
        sceneTitle(s, c.index),
        ...details(s),
        route(c),
        s.summary,
        s.purpose,
        c.doc?.title,
        ...(s.cast?.map(name) ?? []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    );
  }
  const dest = chapters.find((d) => d.id === move?.docId);
  const origin = move?.card.doc;
  const oldScope = origin && move ? routeOf(origin, move.card.scene) : undefined;
  const changed =
    dest &&
    oldScope &&
    !move?.card.scene.storyScope &&
    JSON.stringify(oldScope) !== JSON.stringify(scopeFromAttrs(manuscript(dest.content).attrs));
  const pick = (
    card: Card,
    docId = card.doc?.id ?? chapters.find((d) => d.id === activeId)?.id ?? chapters[0]?.id ?? "",
    before = "",
  ) => {
    to({ card, docId, before });
    keep(true);
    fail("");
    say("");
  };
  async function applyMove() {
    if (!move || !dest || busy) return;
    const s = move.card.scene;
    wait(true);
    try {
      if (origin && !chapters.some((d) => d.id === origin.id && d.revision === origin.revision))
        throw Error("原正文已更新，请重新选择");
      await save(
        arrange({
          scene: s,
          from: origin,
          to: dest,
          before: move.before,
          override: changed && preserve ? { ...s, storyScope: oldScope } : undefined,
        }),
      );
      to(undefined);
      select(dest.id);
      filter("");
      find("");
      fail("");
      say(
        origin
          ? "场景已移动。请核对继承时间、事件原文来源、跳转和伏笔。"
          : "已安排到《" + dest.title + "》，点击场景开始写作。",
      );
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  function zone(doc: ProjectDocument, before = "") {
    const key = doc.id + "-" + before;
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!drag.current || drag.current.scene.id === before) return;
        e.preventDefault();
        e.stopPropagation();
        highlight(key);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (drag.current && drag.current.scene.id !== before) pick(drag.current, doc.id, before);
        drag.current = undefined;
        highlight("");
      },
      "data-drop": drop === key,
    };
  }
  function tile(card: Card) {
    const { scene: s, index, doc, count } = card;
    const title = sceneTitle(s, index);
    return (
      <article
        className="sc-tile"
        key={s.id}
        draggable={!busy}
        onDragStart={(e) => {
          drag.current = card;
          e.dataTransfer.setData("text/plain", s.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => {
          drag.current = undefined;
          highlight("");
        }}
        {...(doc ? zone(doc, s.id) : {})}
      >
        <div className="sc-card-line">
          <GripVertical size={14} />
          <small>{doc ? String(index + 1).padStart(2, "0") + " · " + count + " 段" : "待安排"}</small>
          <span data-stage={s.stage}>{sceneStages[s.stage]}</span>
        </div>
        <button
          className="sc-card-main"
          title={doc ? "打开正文" : "编辑计划"}
          onClick={() => (doc ? jump(doc.id, s.id) : edit(card))}
        >
          <b>
            {title}
            {doc && <ArrowUpRight size={13} />}
          </b>
          {details(s).length > 0 && <small>{details(s).join(" · ")}</small>}
          <p>{s.summary || s.purpose || (doc ? "打开正文查看" : "可拖到正文或选择安排位置")}</p>
        </button>
        <div className="sc-card-line">
          <small>{route(card) || "随正文"}</small>
          <button title={"编辑 · " + title} onClick={() => edit(card)}>
            <Pencil size={13} />
            编辑
          </button>
          <button title={"安排位置 · " + title} onClick={() => pick(card)}>
            <MoveRight size={14} />
            {doc ? "移动" : "安排"}
          </button>
        </div>
      </article>
    );
  }
  const shown = rows
    .filter((g) => !section || section === g.doc.id)
    .map((g) => ({ ...g, cards: g.cards.filter(matches) }))
    .filter((g) => g.cards.length || (!status && !search && section === g.doc.id));
  const pool = plans.map((scene, index) => ({ scene, index })).filter(matches);
  const unplaced = (!section || section === "plans") && pool.length > 0;
  return (
    <dialog
      ref={el}
      className="sc-board"
      aria-label="场景板"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !draft) {
          if (move) to(undefined);
          else close();
        }
      }}
    >
      <div className="sc-shell lw-setup">
        <header>
          <PanelsTopLeft size={19} />
          <b>场景板</b>
          <small>
            {total} 场 · {plans.length} 待安排
          </small>
          <button
            className="sc-primary"
            onClick={() =>
              edit({ scene: { ...freshScene(), stage: "idea" }, index: plans.length, create: true })
            }
          >
            <Plus size={14} />
            新建计划
          </button>
          <button title="关闭场景板" disabled={busy} onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="sc-board-body">
          <nav aria-label="场景分组">
            <button aria-pressed={section === ""} onClick={() => select("")}>
              全部场景<small>{total + plans.length}</small>
            </button>
            <button aria-pressed={section === "plans"} onClick={() => select("plans")}>
              待安排<small>{plans.length}</small>
            </button>
            <strong>正文顺序</strong>
            {rows.map((g) => (
              <button
                key={g.doc.id}
                aria-pressed={section === g.doc.id}
                {...zone(g.doc)}
                onClick={() => select(g.doc.id)}
              >
                <span>{g.doc.title}</span>
                <small>{g.cards.length}</small>
              </button>
            ))}
          </nav>
          <div className="sc-main">
            <div className="sc-search">
              <label>
                <Search size={15} />
                <input
                  type="search"
                  aria-label="搜索场景"
                  placeholder="搜索场景、地点、人物或路线"
                  value={search}
                  onChange={(e) => find(e.target.value)}
                />
              </label>
              <select aria-label="按场景进度筛选" value={status} onChange={(e) => filter(e.target.value)}>
                <option value="">全部进度</option>
                {Object.entries(sceneStages).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="sc-groups">
              {error && <p role="alert">{error}</p>}
              {!ready && !error && <p>正在读取场景计划…</p>}
              {notice && <p role="status">{notice}</p>}
              {unplaced && (
                <section>
                  <h3>
                    待安排 <small>仅作为计划，不参与试读和剧情计算</small>
                  </h3>
                  <div className="sc-grid">{pool.map(tile)}</div>
                </section>
              )}
              {shown.map((g) => (
                <section key={g.doc.id} {...zone(g.doc)}>
                  <h3>
                    {g.doc.title}
                    <small>{g.cards.length} 场</small>
                  </h3>
                  <div className="sc-grid">{g.cards.map(tile)}</div>
                  {!g.cards.length && <p>本篇还没有场景。可将计划拖到这里，或在正文中标记已有段落。</p>}
                </section>
              ))}
              {!unplaced && !shown.length && (
                <div className="sc-no-data">
                  <PanelsTopLeft size={30} />
                  <b>
                    {search || status
                      ? "没有符合条件的场景"
                      : section === "plans"
                        ? "还没有待安排的计划"
                        : "从一个场景开始"}
                  </b>
                  <p>
                    {search || status
                      ? "请调整搜索词或进度。"
                      : "可以先写一张计划卡，或在正文中选中段落，点击「标记场景」。"}
                  </p>
                  {!search && !status && (
                    <button
                      className="sc-primary"
                      onClick={() =>
                        edit({ scene: { ...freshScene(), stage: "idea" }, index: plans.length, create: true })
                      }
                    >
                      ＋ 新建场景计划
                    </button>
                  )}
                </div>
              )}
            </div>
            <small>
              拖到卡片前或左侧篇名上，也可以使用「移动」。调整叙述顺序会带走原段落与标记，时间线中的事件顺序保持不变。
            </small>
          </div>
        </div>
      </div>
      {draft && (
        <SceneForm
          initial={draft.scene}
          board={board}
          docs={docs}
          plan={!draft.doc}
          create={draft.create}
          hint={draft.doc ? draft.doc.title : "计划独立保存在项目内，安排到正文后再开始写。"}
          close={() => edit(undefined)}
          save={async (s) => {
            await save(
              draft.doc
                ? updateScene(draft.doc, s)
                : { changes: [], plan: { before: draft.create ? undefined : draft.scene, after: s } },
            );
            if (!draft.doc) {
              select("plans");
              find("");
              filter("");
            }
            say("场景已保存");
          }}
          remove={
            !draft.doc && !draft.create
              ? async () => {
                  await save({ changes: [], plan: { before: draft.scene } });
                  say("计划已移除");
                }
              : undefined
          }
        />
      )}
      {move && (
        <div className="overlay lw-setup sc-layer">
          <section className="sc-dialog" role="dialog" aria-label="安排位置">
            <header>
              <b>{origin ? "移动场景" : "安排到正文"}</b>
              <small>{sceneTitle(move.card.scene, move.card.index)}</small>
            </header>
            <div className="sc-fields">
              <div>
                <span>目标正文</span>
                <SearchSelect
                  label="目标正文"
                  value={move.docId}
                  options={chapters.map(documentChoice)}
                  empty="选择正文"
                  change={(docId) => to({ ...move, docId, before: "" })}
                />
              </div>
              {dest && (
                <div>
                  <span>插入位置</span>
                  <SearchSelect
                    label="插入位置"
                    value={move.before}
                    empty="篇末"
                    change={(before) => to({ ...move, before })}
                    options={chapterScenes(dest).flatMap(({ scene }, i) =>
                      scene.id === move.card.scene.id
                        ? []
                        : [{ id: scene.id, label: "在「" + sceneTitle(scene, i) + "」之前" }],
                    )}
                  />
                </div>
              )}
              {!chapters.length && <p>请先新建一篇正文。</p>}
              {changed && (
                <label className="sc-preserve">
                  <input type="checkbox" checked={preserve} onChange={(e) => keep(e.target.checked)} />
                  保留原路线「{scopeTitle(oldScope, board)}」。取消后沿用目标篇的路线。
                </label>
              )}
              <small>
                {origin
                  ? "移动全部 " +
                    move.card.count +
                    " 段。开场继承时间、伏笔顺序与跳转位置可能变化，文档级来源和批注留在原篇。"
                  : "将在目标位置插入一个空段落，保留计划中的资料和标识。"}
              </small>
              {warning && <p role="alert">{warning}</p>}
            </div>
            <footer>
              <button disabled={busy} onClick={() => to(undefined)}>
                取消
              </button>
              <button className="sc-primary" disabled={!dest || busy} onClick={() => void applyMove()}>
                {origin ? "确认移动" : "确认安排"}
              </button>
            </footer>
          </section>
        </div>
      )}
    </dialog>
  );
}
