import { Node, type Editor } from "@tiptap/core";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { stampLabel, type Stamp } from "../lib/storyTime";

export function pastedTime(slice: Slice, body: boolean) {
  const ids = new Map<string, string>();
  slice.content.descendants((n) => {
    if (n.type.name === "timeAnchor" && n.attrs.stamp) ids.set(n.attrs.stamp.id, crypto.randomUUID());
  });
  if (!ids.size) return slice;
  function map(f: Fragment): Fragment {
    const nodes: PMNode[] = [];
    f.forEach((n) => {
      if (n.type.name !== "timeAnchor") nodes.push(n.isLeaf ? n : n.copy(map(n.content)));
      else if (body && n.attrs.stamp) {
        const s: Stamp = n.attrs.stamp;
        const stamp = {
          ...s,
          id: ids.get(s.id),
          ...(s.endOf ? { endOf: ids.get(s.endOf) ?? crypto.randomUUID() } : {}),
        };
        nodes.push(n.type.create({ stamp }));
      }
    });
    return Fragment.fromArray(nodes);
  }
  return new Slice(map(slice.content), slice.openStart, slice.openEnd);
}
// Preserve identity for the first paste of a cut within the same project,
// provided the original tokens have not been restored by undo.
let cut: { project: string; ids: string[] } | undefined;
const projectIds = new WeakMap<HTMLElement, () => Set<string>>();
export function trackTimeIds(el: HTMLElement, get: () => Set<string>) {
  projectIds.set(el, get);
}
function stampIds(slice: Slice) {
  const ids: string[] = [];
  slice.content.descendants((n) => {
    if (n.type.name === "timeAnchor" && n.attrs.stamp?.id) ids.push(n.attrs.stamp.id);
  });
  return ids;
}
export const TimeAnchor = Node.create({
  name: "timeAnchor",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addGlobalAttributes() {
    return [{ types: ["doc"], attributes: { timeMode: { default: null, rendered: false } } }];
  },
  addAttributes() {
    return { stamp: { default: null, rendered: false } };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-time-anchor]",
        getAttrs: (el) => {
          try {
            const s = JSON.parse(el.getAttribute("data-time-anchor") ?? "");
            if (
              !s ||
              typeof s !== "object" ||
              Object.values(s).some((v) => typeof v !== "string" && typeof v !== "boolean") ||
              !s.id ||
              !s.timelineId ||
              typeof s.value !== "string"
            )
              return false;
            return { stamp: s };
          } catch {
            return false;
          }
        },
      },
    ];
  },
  renderHTML({ node }) {
    const s: Stamp = node.attrs.stamp;
    if (!s) return ["span", {}, "时间标记无效"];
    return [
      "span",
      {
        "data-time-anchor": JSON.stringify(s),
        "data-time-id": s.id,
        class: "story-stamp" + (s.inline ? " is-inline" : ""),
        contenteditable: "false",
      },
      s.name + " · " + stampLabel(s) + (s.detail ? " · " + s.detail : ""),
    ];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      const s: Stamp = node.attrs.stamp;
      dom.contentEditable = "false";
      dom.dataset.timeId = s?.id ?? "";
      dom.className = "story-stamp" + (s?.inline ? " is-inline" : "");
      dom.textContent = s ? s.name + " · " + stampLabel(s) : "时间标记无效";
      return { dom, ignoreMutation: () => true };
    };
  },
  renderText() {
    return "";
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            cut(view) {
              const ids = stampIds(view.state.selection.content());
              const project = view.dom.dataset.timeProject;
              cut = project && ids.length ? { project, ids } : undefined;
              return false;
            },
            copy() {
              cut = undefined;
              return false;
            },
          },
          transformPasted(slice, view) {
            const body = view.dom.dataset.timeBody === "true";
            if (body && cut && cut.project === view.dom.dataset.timeProject) {
              const ids = stampIds(slice);
              if (ids.length === cut.ids.length && cut.ids.every((id, i) => id === ids[i])) {
                cut = undefined;
                const existing = projectIds.get(view.dom)?.();
                if (existing && ids.every((id) => !existing.has(id))) return slice;
              }
            }
            return pastedTime(slice, body);
          },
        },
      }),
    ];
  },
});

export function endStamp(start: Stamp): Stamp {
  const { timelineId, name, mode, inline } = start;
  return { id: crypto.randomUUID(), timelineId, name, mode, inline, endOf: start.id, value: "" };
}
export function canInsertTime(editor: Editor, from: number, to: number) {
  const { doc, schema } = editor.state;
  return [from, to].every((pos) => {
    if (pos < 0 || pos > doc.content.size) return false;
    const resolved = doc.resolve(pos);
    return (
      resolved.parent.inlineContent &&
      resolved.parent.canReplaceWith(resolved.index(), resolved.index(), schema.nodes.timeAnchor)
    );
  });
}
export function insertTime(editor: Editor, from: number, to: number, stamps: Stamp[]) {
  const { schema, tr } = editor.state;
  if (!canInsertTime(editor, from, to)) return false;
  const node = (stamp: Stamp) => schema.nodes.timeAnchor.create({ stamp });
  if (from < to)
    tr.insert(
      to,
      stamps.map((s) => node(endStamp(s))),
    );
  tr.insert(
    from,
    stamps.map((s) => node(from === to ? s : { ...s, paired: true })),
  );
  tr.setSelection(TextSelection.create(tr.doc, from + stamps.length));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}
