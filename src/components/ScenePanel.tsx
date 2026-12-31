import { type ReactNode, useId, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronRight, Eye, EyeOff, Plus, PanelsTopLeft, Pencil } from "lucide-react";
import type { Editor, EditorEvents } from "@tiptap/core";
import { autoReferenceMeta } from "./DocumentReference";
import { scopeFromAttrs } from "../lib/branches";
import { leadingContent, selectedContent } from "../lib/routeCheck";
import type { Node } from "@tiptap/pm/model";
import type { ProjectDocument } from "../lib/project-api";
import {
  chapterScenes,
  freshScene,
  sceneAt,
  sceneIndex,
  sceneStages,
  sceneTitle,
  views,
  type Scene,
  type SceneRange,
} from "../lib/scenes";
import {
  dispatchScene,
  endScene,
  goToScene,
  insertScene,
  reviseScene,
  sceneKey,
  selectionBlocks,
} from "./SceneBoundary";
import { sceneDetails } from "../lib/sceneContext";
import { povProblem } from "../lib/settings";
import Perspective from "./Perspective";
import { recallSelection, recallSpans, type RecallRequest } from "./recall";
import SceneForm from "./SceneForm";
import type { StoryModel } from "./StoryTime";
import { isSharedTimeKey, timeScopeKey, timesAt, type Times } from "../lib/storyTime";
import { scopeTitle } from "./PassageTools";
import type { Review } from "../lib/reviews";
import "../styles/scenes.css";

type Inputs = { story: StoryModel; docs: ProjectDocument[]; doc: ProjectDocument; preview: boolean };
export function SceneEditor({ story, docs, doc, preview }: Inputs) {
  const { editor } = story;
  const [draft, set] = useState<{
    scene: Scene;
    node: Node;
    start: number;
    end: number;
    selected: boolean;
    create: boolean;
  }>();
  const [message, warn] = useState("");
  useEffect(() => {
    if (!editor || editor.isDestroyed || preview) return;
    function request(event: Event) {
      if (!editor || editor.isDestroyed || !editor.isEditable) return;
      const node = editor.state.doc;
      const id = (event as CustomEvent<string>).detail;
      const range = selectionBlocks(editor);
      const existing = sceneIndex(node).ranges.find((r) => (id ? r.scene.id === id : r.start === range.start));
      if (id && !existing) return;
      if (!id && existing && range.selected && range.end > existing.end) {
        warn("选区跨越场景边界，请分开设置");
        return;
      }
      set({ scene: existing?.scene ?? freshScene(), node, ...range, create: !existing });
    }
    const el = editor.view.dom;
    // Blurring into the form runs automatic linking. Follow only that
    // mark-only transaction, never rebase over intervening text edits.
    function linked({ transaction: tr }: EditorEvents["transaction"]) {
      if (tr.getMeta(autoReferenceMeta)) set((d) => (d && d.node === tr.before ? { ...d, node: tr.doc } : d));
    }
    editor.on("transaction", linked);
    el.addEventListener("lw-scene-edit", request);
    return () => {
      editor.off("transaction", linked);
      el.removeEventListener("lw-scene-edit", request);
    };
  }, [editor, preview]);
  if (!editor || editor.isDestroyed || preview) return null;
  if (message)
    return (
      <div className="overlay lw-setup">
        <section>
          <p>{message}</p>
          <button onClick={() => warn("")}>知道了</button>
        </section>
      </div>
    );
  if (!draft) return null;
  const verify = () => {
    if (!editor.isEditable || editor.state.doc !== draft.node) throw Error("正文已更新，请重新选择场景");
    if (draft.create) {
      const now = selectionBlocks(editor);
      if (now.start !== draft.start || now.end !== draft.end || now.selected !== draft.selected)
        throw Error("选区有变化，请重新选择段落");
    }
  };
  return (
    <SceneForm
      initial={draft.scene}
      docs={docs}
      board={story.board}
      create={draft.create}
      hint={
        draft.create
          ? draft.selected
            ? "按完整段落标记第 " + (draft.start + 1) + " 至 " + draft.end + " 段。"
            : "从当前段开始，直到下一场、手动结束或篇末。"
          : doc.title + " · 不会改动正文和时间锚点"
      }
      close={() => set(undefined)}
      save={(s) => {
        verify();
        if (draft.create) insertScene(editor, s);
        else reviseScene(editor, s.id, s);
      }}
      remove={
        draft.create
          ? undefined
          : () => {
              verify();
              reviseScene(editor, draft.scene.id, null);
            }
      }
    />
  );
}
export function SceneTree({ doc, projectId, jump, children }: {
  doc: ProjectDocument; projectId: string; jump: (id: string) => void; children: ReactNode;
}) {
  const ranges = chapterScenes(doc);
  const id = useId();
  const key = `loreweave.scene-open.${projectId}.${doc.id}`;
  const [expanded, toggle] = useState(() => {
    try { return !!ranges.length && localStorage.getItem(key) === "1"; }
    catch { return false; }
  });
  function flip() {
    toggle(!expanded);
    try {
      if (expanded) localStorage.removeItem(key);
      else localStorage.setItem(key, "1");
    } catch { /* Expansion also works when storage is unavailable. */ }
  }
  return (
    <div className="sc-chapter">
      <div className="sc-row-head">
        {ranges.length ? (
          <button className="sc-toggle" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
            aria-label={`${expanded ? "收起" : "展开"}《${doc.title}》的 ${ranges.length} 个场景`}
            title={`共 ${ranges.length} 个场景`} onClick={flip}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ) : <i className="sc-spacer" aria-hidden="true" />}
        {children}
      </div>
      {expanded && ranges.length > 0 && (
        <div className="sc-side" id={id}>
          {ranges.map(({ scene }, i) => (
            <button key={scene.id} title={sceneTitle(scene, i)} onClick={() => jump(scene.id)}>
              {sceneTitle(scene, i)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
type PanelProps = Inputs & {
  editSetting: (doc: ProjectDocument) => void;
  relations: (id: string, routeId: string, stamp: import("../lib/storyTime").Stamp) => void;
  recall?: RecallRequest;
  consumed: () => void;
  open: () => void;
  event: (id: string) => void;
  review: (id: string) => void;
  ask: (id: string) => void;
  prepareWriting?: (seed: import("../lib/writingContext").WritingSeed) => void;
  link: (id: string) => void;
  threads: Review[];
};
function labels(times?: Times, empty = "未指定") {
  return [...(times?.values() ?? [])].map((t) => t.point.warning || t.point.label).join("、") || empty;
}
function Current({ r, editor, props, more, expand, source }: {
  source?: RecallRequest;
  r: SceneRange; editor: Editor; props: PanelProps; more: boolean; expand: (v: boolean) => void;
}) {
  const { story: m, doc, docs, preview, threads } = props;
  const s = r.scene;
  const { positions, ranges } = sceneIndex(editor.state.doc);
  const finish = positions[r.end];
  // Descend only through the leading block chain. A marker in the second
  // paragraph, or after ordinary text, is not the scene's opening marker.
  let start = positions[r.start];
  let node = editor.state.doc.child(r.start);
  while (node.firstChild) {
    start++;
    node = node.firstChild;
  }
  start = leadingContent(editor.state.doc, start);
  const sceneRoute = timeScopeKey(s.storyScope ?? scopeFromAttrs(editor.state.doc.attrs));
  const chapter = m.chapterForRoute(sceneRoute);
  // All projections retain the physical markers. Keep the same edit target
  // even while the scene's route has not finished loading.
  const first = (chapter ?? m.chapter)?.points.find((p) => p.pos === start);
  const times = (pos: number) => (chapter ? timesAt(chapter, pos) : undefined);
  const empty = isSharedTimeKey(sceneRoute) ? "时间待确定" : "未指定";
  const opening = chapter ? labels(times(start + (first ? 1 : 0)), empty) : "待核对场景路线",
    last = chapter ? labels(times(finish), empty) : opening;
  const info = useMemo(
    () => (more ? sceneDetails(doc, r, m.board, threads) : null),
    [more, doc, r, m.board, threads],
  );
  const problem = s.view === "limited" ? povProblem(docs.find(d => d.id === s.pov)) : undefined;
  const name = (id?: string) => (id ? (docs.find((d) => d.id === id)?.title ?? "设定已失效") : "");
  const cast = info ? docs.filter((d) => d.kind === "setting" && info.mentions.has(d.id)) : [];
  return (
    <div className="sc-current">
      <div className="sc-row">
        <button title="定位场景开头" className="sc-name" onClick={() => goToScene(editor, s.id)}>
          {sceneTitle(s, ranges.indexOf(r))}
        </button>
        <small>{sceneStages[s.stage]}</small>
        {!preview && (
          <button title="编辑场景资料" onClick={() => dispatchScene(editor, s.id)}>
            <Pencil size={13} />
          </button>
        )}
      </div>
      {(s.place || (s.view && s.view !== "unset")) && (
        <p>
          {[
            name(s.place),
            s.view === "limited" ? name(s.pov) + " · 限知" : s.view && s.view !== "unset" ? views[s.view] : "",
          ]
            .filter(Boolean)
            .join("　")}
        </p>
      )}
      {s.storyScope && <p>{scopeTitle(s.storyScope, m.board)}</p>}
      {s.summary && <p className="sc-summary">{s.summary}</p>}
      {!more && problem && <small className="sc-caution">{problem} 请打开本场资料。</small>}
      <div className="sc-tabs" role="group" aria-label="资料范围">
        <button aria-pressed={!more} onClick={() => expand(false)}>
          全文资料
        </button>
        <button className="sc-more" aria-pressed={more} onClick={() => expand(true)}>
          本场资料
        </button>
      </div>
      {info && (
        <div className="sc-context">
          <strong>开场 · {opening}</strong>
          {opening !== last && <span>最后已知 · {last}</span>}
          {!preview && (
            <button
              disabled={!m.board}
              onClick={() => {
                if (first) m.openAnchor(first.stamp.id);
                else if (goToScene(editor, s.id)) m.open();
              }}
            >
              {first ? "编辑" : "指定"}开场时间
            </button>
          )}
          {s.purpose && <span>目的 · {s.purpose}</span>}
          {s.mood && <span>氛围 · {s.mood}</span>}
          {s.fields?.map((f, i) => (
            <span key={i}>
              {f.name} · {f.value}
            </span>
          ))}
          {!!s.cast?.length && <span>计划出场 · {s.cast.map(name).join("、")}</span>}
          {!!cast.length && <span>文中提及 · {cast.map((d) => d.title).join("、")}</span>}
          {info.events.map((e) => (
            <button key={e.id} onClick={() => props.event(e.id)}>
              {e.via} · {e.title} ↗
            </button>
          ))}
          {info.flags.map((f, i) => (
            <button key={i} onClick={() => props.link(f.id)}>
              {f.phase} · {name(f.id)} ↗
            </button>
          ))}
          {info.threads.map((t) => (
            <button key={t.id} onClick={() => props.review(t.id)}>
              批注 · {t.text.slice(0, 36)} ↗
            </button>
          ))}
          <Perspective {...props} editor={editor} source={source} range={r} edit={preview ? undefined : props.editSetting}
            prepareWriting={preview ? undefined : props.prepareWriting} />
          {s.view === "limited" && !preview &&
            <button disabled={!!problem} title={problem} onClick={() => props.ask(s.id)}>请求本场视角审阅 ↗</button>}
          {!preview && (
            <button
              disabled={selectionBlocks(editor).end === r.end && r.end < editor.state.doc.childCount}
              onClick={() => endScene(editor, r)}
            >
              在当前段后结束场景
            </button>
          )}
        </div>
      )}
    </div>
  );
}
export function ScenePanel(props: PanelProps) {
  const {
    story: { editor },
    preview,
  } = props;
  const subscribe = useCallback(
    (f: () => void) => {
      if (!editor || editor.isDestroyed) return () => {};
      editor.on("transaction", f);
      return () => {
        editor.off("transaction", f);
      };
    },
    [editor],
  );
  const state = useSyncExternalStore(subscribe, () => (editor && !editor.isDestroyed ? editor.state : null));
  const [more, expand] = useState(false);
  const [inspection, resetInspection] = useState(0);
  const [pin, setPin] = useState<{ request: RecallRequest; doc: Node; selection: Editor["state"]["selection"] }>();
  const source = pin && state?.doc === pin.doc && state.selection.eq(pin.selection) ? pin.request : undefined;
  useEffect(() => {
    if (pin && !source) setPin(undefined);
  }, [pin, source]);
  const [notice, setNotice] = useState("");
  const { recall, consumed, story: { board, timelineStatus } } = props;
  const waiting = !!recall && board?.revision !== recall.revision;
  useEffect(() => {
    if (!recall || waiting || !editor || editor.isDestroyed || !board || props.preview) return;
    const target = recallSpans(editor.state.doc, recall.documentId, board)
      .find(s => s.eventId === recall.eventId && s.excerpt === recall.excerpt);
    const selection = target && recallSelection(editor.state.doc, target);
    consumed();
    if (!selection) {
      setPin(undefined);
      setNotice("回忆已变化或无法唯一定位，请重新关联原文。");
      expand(false);
      return;
    }
    setNotice("");
    editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
    setPin({ request: recall, doc: editor.state.doc, selection: editor.state.selection });
    resetInspection(n => n + 1);
    expand(true);
  }, [recall, waiting, consumed, editor, board, props.preview]);
  if (!editor || !state) return null;
  const r = sceneAt(state.doc, selectedContent(state.selection).from);
  const count = sceneIndex(state.doc).ranges.length;
  const hidden = sceneKey.getState(state)?.hidden;
  if (!count && preview) return null;
  return (
    <div className="sc-panel">
      <div className="sc-row">
        <b>
          {r ? "当前场景" : "本文场景"}
          {!r && count ? " · " + count : ""}
        </b>
        {!!count && (
          <button
            title={hidden ? "显示场景标记" : "隐藏场景标记"}
            onClick={() => editor.view.dispatch(editor.state.tr.setMeta(sceneKey, { hidden: !hidden }))}
          >
            {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        )}
        <button title="打开场景板" onClick={props.open}>
          <PanelsTopLeft size={15} />
        </button>
        {!preview && (
          <button className="sc-add" title="从本段开始或标记选中段落" onClick={() => dispatchScene(editor)}>
            <Plus size={14} />
            标记场景
          </button>
        )}
      </div>
      {waiting && <div role="status" className="sc-caution">
        {timelineStatus === "failed" ? "时间线读取失败，尚未核对原文。" :
          timelineStatus === "ready" ? "时间线版本已变化，请返回时间线重新核对。" : "正在同步回忆来源…"}
        {timelineStatus === "failed" && <button onClick={props.story.refresh}>重新读取</button>}
        {timelineStatus === "ready" && <button onClick={() => { consumed(); props.event(recall.eventId); }}>返回时间线</button>}
        <button onClick={consumed}>取消核对</button>
      </div>}
      {!waiting && notice && <p className="sc-caution" role="status">{notice}<button onClick={() => setNotice("")}>知道了</button></p>}
      {!waiting && r && <Current key={r.scene.id + ":" + inspection} r={r} editor={editor} props={props} source={source} more={more} expand={expand} />}
      {!waiting && !r && !preview && <button aria-expanded={more} onClick={() => expand(!more)}>
        {more ? "收起视角核对" : "核对此处视角"}
      </button>}
      {!waiting && !r && more && <Perspective key={inspection} {...props} editor={editor} source={source} edit={preview ? undefined : props.editSetting} />}
      {!!count && !r && (
        <button onClick={() => goToScene(editor, sceneIndex(state.doc).ranges[0].scene.id)}>定位首场 ↗</button>
      )}
    </div>
  );
}
