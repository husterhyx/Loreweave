import { Node, type Editor, type JSONContent } from "@tiptap/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, MapPin, Trash2, X } from "lucide-react";
import { uid, emptyStory, type Scope } from "../lib/branches";
import { localRouteAttrs, selectedContent } from "../lib/routeCheck";
import type { Board } from "../lib/timeline";
import type { ProjectDocument } from "../lib/project-api";
import SearchSelect from "./SearchSelect";
import RouteCheck from "./RouteCheck";
import "../styles/reading.css";

export type { Scope } from "../lib/branches";
type Jump = { documentId: string; pointId?: string };
type Cue = {
  kind: "choice" | "point";
  id: string;
  label: string;
  nodeId: string;
  jumps: Record<string, Jump>;
};
type Action = "scope" | "change" | "inspect" | Cue["kind"];
type Request = { action: Action; from: number; to: number; doc: Editor["state"]["doc"]; cue?: Cue; localFrom?: number };
type Props = {
  editor?: Editor;
  board?: Board;
  activeId?: string | null;
  docs: ProjectDocument[];
  projectId?: string;
  settings?: ProjectDocument[];
  refresh?: () => void;
  openEvent?: (id: string) => void;
  openBranches: (seed?: import("../lib/audit").AuditPreview) => void;
};

export const StoryCue = Node.create({
  name: "storyCue",
  inline: true,
  group: "inline",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: "" },
      label: { default: "" },
      kind: { default: "choice" },
      nodeId: { default: "" },
      jumps: { default: {} },
    };
  },
  renderHTML({ node }) {
    const a = node.attrs;
    return [
      "span",
      {
        "data-story-cue": a.id,
        "data-kind": a.kind,
        contenteditable: "false",
        title: "点击编辑" + (a.kind === "point" ? "定位点" : "选择节点"),
      },
      (a.kind === "point" ? "⚑ " : "◇ ") + a.label,
    ];
  },
  renderText() {
    return "";
  },
});

export function scopeDetails(s: Scope, b?: Board) {
  if (s.kind === "routes" && s.ids.length) {
    const names = s.ids.map((id) => b?.branches?.routes.find((r) => r.id === id)?.name);
    return { label: names.map((n) => n ?? "路线已移除").join("、"), warning: names.includes(undefined) };
  }
  if (s.kind === "event") {
    const event = b?.events.find((e) => e.id === s.id);
    return { label: "跟随 · " + (event?.title ?? "事件已移除"), warning: !event };
  }
  if (s.kind === "node") {
    const n = b?.branches?.nodes.find((n) => n.id === s.id);
    if (!n) return { label: "条件已移除", warning: true };
    if (!s.optionId) return { label: n.title, warning: false };
    const option = n.options?.find((o) => o.id === s.optionId);
    return { label: option?.label ?? "选项已移除", warning: !option };
  }
  return s.kind === "common" ? { label: "通用", warning: false } : { label: "待确定", warning: true };
}

export function scopeTitle(s: Scope | undefined, b?: Board) {
  return s ? scopeDetails(s, b).label : "";
}

export function applyScope(editor: Editor, local: boolean, scope?: Scope | string) {
  const { state } = editor;
  const { from, to } = state.selection;
  const extra = typeof scope === "object" ? scope : null;
  const routeId = typeof scope === "string" ? scope : "";
  const tr = state.tr;
  if (local) {
    if (from === to) return;
    const type = state.schema.marks.storyRoute;
    tr.removeMark(from, to, type);
    if (scope !== undefined) tr.addMark(from, to, type.create({ routeId, storyScope: extra }));
    // Block images and rules cannot carry inline marks.
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!["image", "horizontalRule"].includes(node.type.name)) return;
      const storyScope =
        extra ??
        (scope === undefined
          ? null
          : routeId === "?"
            ? { kind: "pending" }
            : routeId
              ? { kind: "routes", ids: [routeId] }
              : { kind: "common" });
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, storyScope });
    });
  } else {
    tr.setDocAttribute("routeId", routeId || null).setDocAttribute("storyScope", extra);
  }
  editor.view.dispatch(tr);
}

const requestName = "loreweave-passage";
export function openPassage(editor: Editor, action: Action, pos?: number) {
  const { doc, selection } = editor.state;
  const from = pos ?? selection.from;
  const cue = action === "change" ? doc.nodeAt(from) : undefined;
  if (action === "change" && cue?.type.name !== "storyCue") return;
  // Read the first selected content, keeping the original range for the
  // selection check and the actual edit (including an AllSelection).
  const localFrom = action === "scope" ? selectedContent(selection).from : undefined;
  editor.view.dom.dispatchEvent(
    new CustomEvent(requestName, {
      detail: { action, from, to: cue ? from + 1 : selection.to, doc, cue: cue?.attrs, localFrom },
    }),
  );
}
export function PassageTools(props: Props) {
  const [draft, set] = useState<Request>();
  const editor = props.editor;
  useEffect(() => {
    set(undefined);
    if (!editor || editor.isDestroyed) return;
    const el = editor.view.dom;
    const show = (e: Event) => set((e as CustomEvent<Request>).detail);
    el.addEventListener(requestName, show);
    return () => el.removeEventListener(requestName, show);
  }, [editor, props.activeId]);
  if (draft?.action === "inspect" && editor && props.board && props.activeId && props.projectId) {
    return <RouteCheck {...props} editor={editor} draft={draft} board={props.board} projectId={props.projectId}
      activeId={props.activeId} close={() => set(undefined)} />;
  }
  return draft && editor && props.board ? (
    <PassageDialog
      {...props}
      editor={editor}
      board={props.board}
      draft={draft}
      close={() => set(undefined)}
    />
  ) : null;
}

function PassageDialog({
  editor,
  board,
  activeId,
  docs,
  draft,
  close,
  openBranches,
}: Props & { editor: Editor; board: Board; draft: Request; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const { action, from, to, doc, cue } = draft;
  const kind = cue?.kind ?? action;
  const story = board.branches ?? emptyStory;
  const [local, setLocal] = useState(from !== to);
  const original = (part: boolean): Scope => {
    const attrs = part ? localRouteAttrs(doc.nodeAt(draft.localFrom ?? from)) : doc.attrs;
    return (
      attrs?.storyScope ?? {
        kind: "routes",
        ids: attrs?.routeId && attrs.routeId !== "?" ? [attrs.routeId] : [],
      }
    );
  };
  const [scope, setScope] = useState<Scope>(() => original(local));
  const [name, setName] = useState(cue?.label ?? "");
  const [nodeId, choose] = useState(cue?.nodeId ?? "");
  const [jumps, setJumps] = useState<Record<string, Jump>>(cue?.jumps ?? {});
  const [error, fail] = useState("");
  const node = story.nodes.find((n) => n.kind === "choice" && n.id === nodeId);
  const choices = story.nodes
    .filter((n) => n.kind === "choice")
    .map((n) => ({ id: n.id, label: n.title, detail: story.groups.find((g) => g.id === n.groupId)?.name }));
  const destinations = useMemo(() => {
    const start = docs.findIndex((d) => d.id === activeId);
    if (start < 0 || kind !== "choice") return [];
    return docs.slice(start).flatMap((d, i) => {
      const result: { id: string; label: string; detail?: string; jump: Jump }[] = [];
      if (i > 0) result.push({ id: d.id, label: d.title, detail: "篇首", jump: { documentId: d.id } });
      function point(a: Record<string, any>) {
        if (a.kind === "point" && a.id)
          result.push({
            id: JSON.stringify([d.id, a.id]),
            label: a.label,
            detail: i === 0 ? "本文" : d.title,
            jump: { documentId: d.id, pointId: a.id },
          });
      }
      if (!i)
        doc.descendants((n, p) => {
          if (p >= to && n.type.name === "storyCue") point(n.attrs);
        });
      else if (d.content.includes('"storyCue"')) {
        function visit(n: JSONContent) {
          if (n.type === "storyCue" && n.attrs) point(n.attrs);
          n.content?.forEach(visit);
        }
        try {
          visit(JSON.parse(d.content));
        } catch {
          /* Legacy plain text has no destination markers. */
        }
      }
      return result;
    });
  }, [docs, activeId, doc, to, kind]);
  const valid =
    kind === "scope"
      ? scope.kind === "routes"
        ? scope.ids.length > 0
        : "id" in scope && !!scope.id
      : kind === "point"
        ? !!name.trim()
        : !!node;
  function commit(remove = false) {
    if (editor.isDestroyed || !doc.eq(editor.state.doc)) return fail("正文已经变化，请重新定位。");
    if (kind === "scope") {
      if (local && (editor.state.selection.from !== from || editor.state.selection.to !== to))
        return fail("选区已改变，请重新选择。");
      applyScope(editor, local, scope.kind === "routes" && scope.ids.length === 1 ? scope.ids[0] : scope);
    } else {
      const tr = editor.state.tr;
      if (remove) tr.delete(from, to);
      else {
        if (!doc.resolve(from).parent.inlineContent) return fail("请将光标放在正文段落里。");
        const attrs = { kind, id: cue?.id || uid(), label: node?.title ?? name.trim(), nodeId, jumps };
        if (cue) tr.setNodeMarkup(from, undefined, attrs);
        else
          tr.insert(
            from,
            editor.schema.nodes.storyCue.create(
              attrs,
              null,
              doc
                .resolve(from)
                .marks()
                .filter((m) => m.type.name === "storyRoute"),
            ),
          );
      }
      editor.view.dispatch(tr.scrollIntoView());
    }
    close();
  }
  const conditions = story.nodes.flatMap((n) =>
    n.kind === "choice"
      ? (n.options ?? []).map((o) => ({
          label: o.label,
          detail: n.title,
          id: JSON.stringify([n.id, o.id]),
          node: n.id,
          option: o.id,
        }))
      : n.kind === "condition"
        ? [{ label: n.title, detail: "条件成立", id: JSON.stringify([n.id, ""]), node: n.id, option: "" }]
        : [],
  );
  return (
    <dialog className="memory-center passage-modal" ref={dialog} onCancel={close} aria-label="正文剧情设置">
      <header>
        {kind === "point" ? <MapPin size={18} /> : <GitBranch size={18} />}
        <strong>
          {kind === "scope"
            ? "正文适用范围"
            : (cue ? "编辑" : "插入") + (kind === "point" ? "定位点" : "选择节点")}
        </strong>
        <span />
        <button aria-label="关闭" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="passage-fields">
        {kind === "scope" && (
          <>
            <div className="reading-tabs">
              {[false, true].map((part) => (
                <button
                  key={String(part)}
                  aria-pressed={local === part}
                  disabled={part && from === to}
                  onClick={() => {
                    setLocal(part);
                    setScope(original(part));
                  }}
                >
                  {part ? "仅选中内容" : "整篇正文"}
                </button>
              ))}
            </div>
            <div className="reading-tabs">
              <button
                aria-pressed={scope.kind === "routes"}
                onClick={() => setScope({ kind: "routes", ids: [] })}
              >
                指定路线
              </button>
              <button
                aria-pressed={scope.kind === "event"}
                onClick={() => setScope({ kind: "event", id: "" })}
              >
                跟随事件
              </button>
              <button aria-pressed={scope.kind === "node"} onClick={() => setScope({ kind: "node", id: "" })}>
                满足条件
              </button>
            </div>
            {scope.kind === "routes" && (
              <div className="passage-checks">
                {story.routes.length ? (
                  story.routes.map((r) => (
                    <label key={r.id}>
                      <input
                        type="checkbox"
                        checked={scope.ids.includes(r.id)}
                        onChange={(e) =>
                          setScope({
                            kind: "routes",
                            ids: e.target.checked
                              ? [...scope.ids, r.id]
                              : scope.ids.filter((i) => i !== r.id),
                          })
                        }
                      />
                      {r.name}
                    </label>
                  ))
                ) : (
                  <small>尚未保存路线，可先使用事件或条件。</small>
                )}
              </div>
            )}
            {scope.kind === "event" && (
              <SearchSelect
                label="适用事件"
                empty="选择经过的事件"
                options={board.events
                  .filter((e) => e.progress !== "discarded")
                  .map((e) => ({ id: e.id, label: e.title }))}
                value={scope.id}
                change={(id) => setScope({ kind: "event", id })}
              />
            )}
            {scope.kind === "node" && (
              <SearchSelect
                label="适用条件"
                empty="选择已有条件或选项"
                options={conditions}
                value={scope.id ? JSON.stringify([scope.id, scope.optionId || ""]) : ""}
                change={(id) => {
                  const c = conditions.find((c) => c.id === id);
                  setScope({ kind: "node", id: c?.node ?? "", optionId: c?.option || undefined });
                }}
              />
            )}
            <small>局部设置优先。仅在路线预览和互动试读中隐藏不适用的内容。</small>
          </>
        )}
        {kind === "point" && (
          <label>
            定位点名称
            <input
              autoFocus
              maxLength={80}
              value={name}
              placeholder="如　暴风雪后的清晨"
              onChange={(e) => setName(e.target.value)}
            />
            <small>可从前文的选择节点跳到这里。改名会保留已有跳转。</small>
          </label>
        )}
        {kind === "choice" && (
          <>
            <b>关联剧情结构中的选择</b>
            {choices.length ? (
              <SearchSelect
                label="关联选择"
                empty="选择一个剧情问题"
                value={nodeId}
                options={choices}
                change={(id) => {
                  choose(id);
                  setJumps({});
                }}
              />
            ) : (
              <button
                onClick={() => {
                  close();
                  openBranches();
                }}
              >
                前往剧情结构添加选择 ↗
              </button>
            )}
            {node && (
              <>
                <div className="passage-options">
                  {node.options?.map((o) => <span key={o.id}>{o.label}</span>)}
                </div>
                <small>试读时停在此处，选定后自动接到下一段适用的正文。</small>
                <details open={Object.keys(jumps).length > 0 || undefined}>
                  <summary>指定跳转 · {Object.keys(jumps).length} 项</summary>
                  {node.options?.map((o) => {
                    const dest = jumps[o.id];
                    return (
                      <div key={o.id} className="passage-target">
                        <b>{o.label}</b>
                        <SearchSelect
                          label={o.label + "的去向"}
                          value={
                            dest?.pointId
                              ? JSON.stringify([dest.documentId, dest.pointId])
                              : (dest?.documentId ?? "")
                          }
                          empty="自动推进"
                          missing="目标失效，请重新选择"
                          options={destinations}
                          change={(id) => {
                            const next = { ...jumps },
                              target = destinations.find((d) => d.id === id);
                            if (target) next[o.id] = target.jump;
                            else delete next[o.id];
                            setJumps(next);
                          }}
                        />
                      </div>
                    );
                  })}
                  <small>只能跳至后续正文或后文定位点。</small>
                </details>
              </>
            )}
          </>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
      <footer>
        {cue && (
          <button className="passage-remove" onClick={() => commit(true)}>
            <Trash2 size={14} />
            移除此处标记
          </button>
        )}
        <button onClick={close}>取消</button>
        <button className="memory-primary" disabled={!valid} onClick={() => commit()}>
          {cue ? "保存修改" : kind === "scope" ? "应用范围" : "插入正文"}
        </button>
      </footer>
    </dialog>
  );
}
