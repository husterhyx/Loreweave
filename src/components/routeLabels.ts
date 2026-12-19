import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Board } from "../lib/timeline";
import { scopeDetails, type Scope } from "./PassageTools";

export const routeLabelKey = new PluginKey<DecorationSet>("localRouteLabels");

// Only explicit local scopes start a label. A common passage inside a
// route-specific chapter is different from a passage inheriting that chapter.
function localScope(node: Node): Scope | undefined {
  const mark = node.marks.find((m) => m.type.name === "storyRoute");
  return mark ? scopeFromAttrs(mark.attrs) : node.attrs.storyScope ?? undefined;
}

export function scopeFromAttrs(attrs?: { storyScope?: Scope; routeId?: string | null }): Scope {
  if (attrs?.storyScope) return attrs.storyScope;
  const id = attrs?.routeId;
  if (id === "?") return { kind: "pending" };
  return id ? { kind: "routes", ids: [id] } : { kind: "common" };
}

export function scopeKey(scope: Scope) {
  switch (scope.kind) {
    case "routes":
      return JSON.stringify(["routes", ...scope.ids.slice().sort()]);
    case "node":
      return JSON.stringify(["node", scope.id, scope.optionId]);
    case "event":
      return JSON.stringify(["event", scope.id]);
    default:
      return scope.kind;
  }
}

function routeLabels(doc: Node, board: Board) {
  const labels: Decoration[] = [];
  let previous: string | undefined;
  doc.descendants((node, pos, parent, index) => {
    if (node.childCount) return;
    const scope = localScope(node);
    if (!scope) {
      previous = undefined;
      return;
    }
    // Formatting, setting links, Flag tokens and paragraph boundaries can
    // split one continuous passage into many separate ProseMirror nodes.
    const key = scopeKey(scope);
    if (key === previous) return;
    previous = key;
    const line = !parent?.inlineContent || index === 0;
    const { label: name, warning } = scopeDetails(scope, board);
    labels.push(
      Decoration.widget(
        pos,
        () => {
          const label = document.createElement("span");
          label.className = line ? "route-label is-line" : "route-label";
          label.dataset.routeLabel = name;
          label.dataset.typeColor = warning ? "amber" : scope.kind === "common" ? "slate" : "violet";
          label.title = "局部剧情路线 · " + name;
          label.setAttribute("role", "note");
          label.setAttribute("aria-label", label.title);
          return label;
        },
        { key: JSON.stringify([key, name, warning, line]), side: -1, marks: [] },
      ),
    );
  });
  return DecorationSet.create(doc, labels);
}

// View-only widgets never enter the document, selection, clipboard or history.
export function routeLabelPlugin(board: Board) {
  return new Plugin({
    key: routeLabelKey,
    state: {
      init: (_, state) => routeLabels(state.doc, board),
      apply: (tr, previous) => (tr.docChanged ? routeLabels(tr.doc, board) : previous),
    },
    props: { decorations: (state) => routeLabelKey.getState(state) },
  });
}
