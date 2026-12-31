import { Mark, type Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";
import { hasRouteStructure, previewRoute, type Projection, scopeFromAttrs } from "../lib/branches";
import { sceneAt, singleRoute } from "../lib/scenes";
import { localRouteAttrs, passageCursor, selectedContent } from "../lib/routeCheck";
import { bodyTime, sharedChapter, storyTime, timeScopeKey } from "../lib/storyTime";
import type { ProjectDocument } from "../lib/project-api";
import type { Board } from "../lib/timeline";
import { applyScope, openPassage, scopeTitle, type Scope } from "./PassageTools";
import { GitBranch, MapPin, SlidersHorizontal } from "lucide-react";

export const StoryRoute = Mark.create({
  name: "storyRoute",
  inclusive: false,
  addAttributes() {
    return { routeId: { default: null, rendered: false }, storyScope: { default: null, rendered: false } };
  },
  addGlobalAttributes() {
    return [
      { types: ["doc"], attributes: { routeId: { default: null, rendered: false } } },
      {
        types: ["doc", "image", "horizontalRule"],
        attributes: { storyScope: { default: null, rendered: false } },
      },
    ];
  },
  parseHTML() {
    return [
      {
        tag: "span[data-story-route]",
        getAttrs: (e) => {
          try {
            return {
              routeId: e.getAttribute("data-story-route"),
              storyScope: JSON.parse(e.getAttribute("data-story-scope") || "null"),
            };
          } catch {
            return false;
          }
        },
      },
    ];
  },
  renderHTML({ mark }) {
    return [
      "span",
      {
        "data-story-route": mark.attrs.routeId ?? "",
        "data-story-scope": mark.attrs.storyScope ? JSON.stringify(mark.attrs.storyScope) : null,
      },
      0,
    ];
  },
});
function routePosition(editor: Editor, pos?: number) {
  const { doc, selection } = editor.state;
  if (pos == null && !selection.empty) return selectedContent(selection).from;
  const at = Math.max(0, Math.min(pos ?? selectedContent(selection).from, doc.content.size));
  // Explicit positions can refer to a time anchor or another non-text node.
  if ((pos == null && selection.empty) || !doc.nodeAt(at)) return passageCursor(doc, at) ?? at;
  return at;
}
export function scopeAt(editor?: Editor, pos?: number): Scope {
  if (!editor || editor.isDestroyed) return { kind: "common" };
  const { doc } = editor.state;
  const at = routePosition(editor, pos);
  const attrs = localRouteAttrs(doc.nodeAt(at));
  if (attrs) return scopeFromAttrs(attrs);
  return sceneAt(doc,at)?.scene.storyScope ?? scopeFromAttrs(doc.attrs);
}
export function atRoute(editor?: Editor, pos?: number) {
  return singleRoute(scopeAt(editor, pos));
}
export function timeKeyAt(editor?: Editor, pos?: number) {
  return timeScopeKey(scopeAt(editor, pos));
}
export function BodyRoute({ editor, board }: { editor?: Editor; board?: Board }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const refresh = () => tick((n) => n + 1);
    editor.on("transaction", refresh);
    return () => {
      editor.off("transaction", refresh);
    };
  }, [editor]);
  const routes = board?.branches?.routes;
  if (
    !editor ||
    editor.isDestroyed ||
    !routes ||
    (!routes.length &&
      !board?.branches?.nodes.length &&
      !editor.state.doc.attrs.routeId &&
      !editor.state.doc.attrs.storyScope &&
      !editor.isActive("storyRoute"))
  )
    return null;
  const { doc, selection } = editor.state;
  const whole = doc.attrs.routeId ?? "";
  const local = localRouteAttrs(doc.nodeAt(routePosition(editor)));
  const mark = local?.routeId;
  const wholeScope: Scope | undefined = doc.attrs.storyScope;
  const selectedScope: Scope | undefined = local?.storyScope;
  // The inherit option has no persisted route ID, including in imported projects.
  let inherit = "-";
  while (routes.some((r) => r.id === inherit)) inherit += "-";
  let advanced = inherit + "-";
  while (routes.some((r) => r.id === advanced)) advanced += "-";
  const options = routes.map((r) => (
    <option key={r.id} value={r.id}>
      {r.name}
    </option>
  ));
  return (
    <details className="body-route">
      <summary>剧情路线 · {scopeTitle(scopeAt(editor), board)}</summary>
      <label>
        整篇正文
        <select
          aria-label="整篇剧情路线"
          value={wholeScope ? advanced : whole}
          onChange={(e) => applyScope(editor, false, e.target.value)}
        >
          {wholeScope && <option value={advanced}>{scopeTitle(wholeScope, board)}</option>}
          {whole && whole !== "?" && !routes.some((r) => r.id === whole) && (
            <option value={whole}>路线已移除</option>
          )}
          <option value="">通用</option>
          {options}
          <option value="?">待确定</option>
        </select>
      </label>
      <label>
        选中文字
        <select
          aria-label="局部剧情路线"
          disabled={selection.empty}
          value={selectedScope ? advanced : (mark ?? inherit)}
          onChange={(e) => {
            const id = e.target.value;
            applyScope(editor, true, id === inherit ? undefined : id);
          }}
        >
          {selectedScope && <option value={advanced}>{scopeTitle(selectedScope, board)}</option>}
          {mark && mark !== "?" && !routes.some((r) => r.id === mark) && (
            <option value={mark}>路线已移除</option>
          )}
          <option value={inherit}>沿用整篇</option>
          <option value="">通用</option>
          {options}
          <option value="?">待确定</option>
        </select>
      </label>
      <button className="passage-more" onClick={() => openPassage(editor, "scope")}>
        <SlidersHorizontal size={14} />
        多条路线、事件与条件
      </button>
      {hasRouteStructure(board?.branches) && (
        <button className="passage-more" onClick={() => openPassage(editor, "inspect")}>
          <GitBranch size={14} />
          路线核对
        </button>
      )}
      <small>选中文字或图片可单独设置。标签标明路线，虚线标出文字范围。</small>
      <div className="passage-insert">
        <button onClick={() => openPassage(editor, "choice")}>
          <GitBranch size={14} />
          插入选择
        </button>
        <button onClick={() => openPassage(editor, "point")}>
          <MapPin size={14} />
          定位点
        </button>
      </div>
    </details>
  );
}
export function RouteSelector({
  board,
  id,
  set,
  disabled,
}: {
  board?: Board;
  id: string;
  set: (id: string) => void;
  disabled: boolean;
}) {
  const routes = board?.branches?.routes ?? [];
  if (!board || (!routes.length && !id)) return null;
  return (
    <select
      aria-label="按剧情路线查看"
      style={{ width: "min(160px,18vw)" }}
      disabled={disabled}
      value={id}
      onChange={(e) => set(e.target.value)}
    >
      {id && !routes.some(r => r.id === id) && <option value={id} disabled>路线已失效</option>}
      <option value="">全部路线</option>
      {routes.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  );
}
export function useRouteView(projectId: string, board: Board | undefined, initial = "") {
  // "?" is an unresolved passage condition, never a saved route ID.
  const [id, set] = useState(initial === "?" ? "" : initial);
  const [view, show] = useState<{ id: string; result: Projection }>();
  const [error, fail] = useState("");
  const routeId = board?.branches?.routes.some((r) => r.id === id) ? id : "";
  useEffect(() => {
    fail("");
    if (!routeId || !board) return;
    let valid = true;
    previewRoute(projectId, routeId)
      .then((result) => {
        if (valid) {
          if (result.board.revision !== board.revision) fail("资料已变化，请刷新后重新选择路线。");
          else show({ id: routeId, result });
        }
      })
      .catch((e) => {
        if (valid) fail(String(e));
      });
    return () => {
      valid = false;
    };
  }, [routeId, board, projectId]);
  const result =
    routeId && view?.id === routeId && view.result.board.revision === board?.revision
      ? view.result
      : undefined;
  // A deleted route must not silently opt the author into all routes.
  const missing = !!board && !!id && !routeId;
  return {
    id, set, result, missing, waiting: !!id && !result,
    error: missing ? "所选剧情路线已失效，请重新选择路线或切换到「全部路线」。" : error,
  };
}

// The current chapter needs the full preview for hover and cursor queries.
// Warm only the neighboring chapter bindings, without scanning their stories again.
export function useBodyRoutes(
  projectId: string | undefined,
  board: Board | undefined,
  docs: ProjectDocument[],
  activeId?: string | null,
) {
  const revision = board?.revision;
  // The inspector can review a shared/conditional passage on one named
  // route without changing the editor's actual binding or saved decisions.
  const [inspected, inspectRoute] = useState("");
  const plan = useMemo(() => {
    const i = docs.findIndex((d) => d.id === activeId);
    const branch = board?.branches;
    if (i < 0 || !branch || !hasRouteStructure(branch)) return "";
    const { routeId, localRoutes, groups } = bodyTime(docs[i]);
    const active = new Set([routeId, ...localRoutes]);
    if (inspected && branch.routes.some(r => r.id === inspected)) active.add(inspected);
    active.delete("?");
    const load = new Set(active);
    for (const neighbor of [docs[i - 1], docs[i + 1]]) {
      if (neighbor) load.add(bodyTime(neighbor).routeId);
    }
    load.delete("?");
    return JSON.stringify({ active: [...active], load: [...load], groups: [...groups] });
  }, [board, docs, activeId, inspected]);

  // Only a confirmed change to AI write preferences can keep this key
  // across revisions. New previews still check the full server revision.
  const storyRevision = board?.storyRevision ?? revision;
  type Preview = { revision: string; request: Promise<Board | null>; ready: boolean };
  const pool = useMemo(() => new Map<string, Preview>(), [projectId, storyRevision]);
  const [cache, update] = useState({ pool, boards: new Map<string, Board | null>() });
  const boards = cache.pool === pool ? cache.boards : undefined;
  useEffect(() => {
    if (!projectId || !plan || !revision) return;
    const { load }: { load: string[] } = JSON.parse(plan);
    let valid = true;
    for (const id of load) {
      let entry = pool.get(id);
      // An unfinished request might already see the newly saved revision.
      if (!entry || (!entry.ready && entry.revision !== revision)) {
        const request = previewRoute(projectId, id)
          .then(({ board, run }) =>
            board.revision === revision ? { ...board, projectedRoute: id, projectedNodes: run } : null,
          )
          .catch(() => null);
        entry = { revision, request, ready: false };
      }
      pool.delete(id);
      pool.set(id, entry);
      entry.request.then((result) => {
        if (!valid) return;
        if (result) entry.ready = true;
        else pool.delete(id);
        update((previous) => {
          if (previous.pool === pool && previous.boards.get(id) === result) return previous;
          const next = new Map(previous.pool === pool ? previous.boards : []);
          for (const key of next.keys()) if (!pool.has(key) && !load.includes(key)) next.delete(key);
          next.set(id, result);
          return { pool, boards: next };
        });
      });
    }
    // Bound the number of full boards retained while browsing a large project.
    while (pool.size > Math.max(6, load.length)) pool.delete(pool.keys().next().value!);
    return () => {
      valid = false;
    };
  }, [projectId, revision, plan, pool]);

  // A neighbor finishing its preview must not recompute or repaint the
  // current chapter. Reuse the time index only while the manuscript is unchanged.
  const indexed = useMemo(() => {
    const byBoard = new WeakMap<Board, ReturnType<typeof storyTime>>();
    return (view: Board) => {
      let chapters = byBoard.get(view);
      if (!chapters) {
        chapters = storyTime(docs, view);
        byBoard.set(view, chapters);
      }
      return chapters;
    };
  }, [docs]);
  const groups = useMemo(() => new Map<string, string[]>(plan ? JSON.parse(plan).groups : []), [plan]);
  const routes = useMemo(() => {
    const routes = new Map<string, { board: Board; chapters: ReturnType<typeof storyTime> }>();
    if (!plan || !boards) return routes;
    const { active }: { active: string[] } = JSON.parse(plan);
    for (const id of active) {
      const projected = boards.get(id);
      if (projected) routes.set(id, { board: projected, chapters: indexed(projected) });
    }
    const common = routes.get("");
    if (activeId && common) {
      const base = common.chapters.get(activeId);
      for (const [key, ids] of groups) {
        const paths = ids.flatMap(id => routes.get(id)?.chapters.get(activeId) ?? []);
        if (!base || paths.length !== ids.length) continue;
        const chapters = new Map(common.chapters);
        chapters.set(activeId, sharedChapter(base, paths));
        routes.set(key, { board: common.board, chapters });
      }
    }
    return routes;
  }, [boards, indexed, plan, groups, activeId]);
  function loading(id: string) {
    const ids = groups.get(id);
    return !!plan && id !== "?" && (ids ? ["", ...ids] : [id]).some(key => !boards?.has(key));
  }
  return { routes, loading, inspectRoute };
}
