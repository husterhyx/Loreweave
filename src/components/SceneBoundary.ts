import { Extension, type Editor } from "@tiptap/core";
import { isHistoryTransaction, closeHistory } from "@tiptap/pm/history";
import { Mapping } from "@tiptap/pm/transform";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";
import {
  sceneAt,
  sceneIndex,
  sceneTitle,
  starts,
  type Boundary,
  type Scene,
  type SceneRange,
} from "../lib/scenes";
import type { Board } from "../lib/timeline";
import { scopeTitle } from "./PassageTools";

// Mark the first top-level block, never a text offset. Splits, clipboard text,
// word counts, MCP block numbers and the author's paragraph styles stay intact.
export const SceneBoundary = Extension.create({
  name: "scenes",
  addGlobalAttributes() {
    return [
      {
        types: [
          "paragraph",
          "heading",
          "blockquote",
          "codeBlock",
          "bulletList",
          "orderedList",
          "callout",
          "image",
          "horizontalRule",
        ],
        attributes: {
          sceneBoundary: { default: null, keepOnSplit: false, rendered: false, parseHTML: () => null },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    // Wrapping a paragraph in a list/quote can move the start inside a wrapper.
    // Keep one boundary on the outer block. Do not merge two scenes in a list.
    return [
      new Plugin({
        filterTransaction(tr) {
          if (!tr.docChanged) return true;
          let valid = true;
          tr.doc.forEach((n) => {
            if (n.isLeaf || n.inlineContent) return;
            // A nested boundary can move to the wrapper only if it was
            // already at its very start. A single later end is just as
            // dangerous as two starts: lifting it changes the first lines.
            let seen = !!n.attrs.sceneBoundary;
            function check(parent: Node, leading: boolean) {
              parent.forEach((child, _, index) => {
                if (!valid) return;
                const first = leading && index === 0;
                if (child.attrs.sceneBoundary) {
                  if (seen || !first) valid = false;
                  seen = true;
                }
                if (child.isBlock && !child.isLeaf && !child.inlineContent) check(child, first);
              });
            }
            check(n, true);
          });
          return valid;
        },
        appendTransaction(transactions, old, next) {
          if (!transactions.some((t) => t.docChanged)) return null;
          const tr = next.tr;
          const seen = new Set<string>();
          next.doc.forEach((node, pos) => {
            // Some ProseMirror splits copy the whole node, including attributes
            // that Tiptap marks as keepOnSplit:false.
            const boundary = node.attrs.sceneBoundary;
            if (starts(boundary)) {
              if (seen.has(boundary.id)) tr.setNodeAttribute(pos, "sceneBoundary", null);
              else seen.add(boundary.id);
            }
            if (node.inlineContent || node.isLeaf) return;
            node.descendants((child, relative) => {
              const b = child.attrs.sceneBoundary;
              if (b) {
                if (!starts(b) || !seen.has(b.id)) tr.setNodeAttribute(pos, "sceneBoundary", b);
                if (starts(b)) seen.add(b.id);
                tr.setNodeAttribute(pos + relative + 1, "sceneBoundary", null);
              }
              return !child.inlineContent;
            });
          });
          // Changing a block type or unwrapping a list may replace both outer
          // tokens. Map the inside of the original block, never a deleted range.
          if (
            !transactions.some(
              (t) => t.getMeta("sceneEdit") || t.getMeta("preventUpdate") || isHistoryTransaction(t),
            )
          ) {
            const mapping = new Mapping();
            for (const t of transactions) mapping.appendMapping(t.mapping);
            old.doc.forEach((node, pos) => {
              const b = node.attrs.sceneBoundary;
              if (!b || node.isLeaf || seen.has(b.id)) return;
              let inside = pos + 1;
              for (let first = node.firstChild; first?.isBlock && !first.isLeaf; first = first.firstChild)
                inside++;
              const at = mapping.mapResult(inside, 1);
              if (at.deletedAcross) return;
              const index = next.doc.resolve(at.pos).index(0);
              const current = tr.doc.maybeChild(index);
              if (!current || current.attrs.sceneBoundary || !("sceneBoundary" in current.attrs)) return;
              setBoundary(tr, index, b);
            });
          }
          // A split in the first paragraph outside a scene can copy its end.
          // Keep an end only when it actually closes an open scene.
          let open = false;
          tr.doc.forEach((block, pos) => {
            const b = block.attrs.sceneBoundary;
            if (!b) return;
            if (b.end && !open) tr.setNodeAttribute(pos, "sceneBoundary", null);
            open = starts(b);
          });
          return tr.steps.length ? tr : null;
        },
      }),
    ];
  },
});

function setBoundary(tr: Transaction, index: number, boundary: Boundary | null) {
  const pos = sceneIndex(tr.doc).positions[index];
  const block = tr.doc.maybeChild(index);
  if (!block || !("sceneBoundary" in block.attrs)) throw Error("请在普通正文段落中设置场景");
  tr.setMeta("sceneEdit", true).setNodeAttribute(pos, "sceneBoundary", boundary);
}
export function selectionBlocks(editor: Editor) {
  const { doc, selection } = editor.state;
  const start = Math.min(selection.$from.index(0), doc.childCount - 1);
  const last = selection.empty ? start : doc.resolve(Math.max(selection.from, selection.to - 1)).index(0);
  return { start, end: Math.min(last + 1, doc.childCount), selected: !selection.empty };
}
export function crossesSceneBoundary(editor: Editor) {
  const { start, end } = selectionBlocks(editor);
  const { doc } = editor.state;
  for (let i = start + 1; i < end; i++) {
    if (doc.child(i).attrs.sceneBoundary) return true;
  }
  return false;
}
export function insertScene(editor: Editor, scene: Scene) {
  const { doc, tr } = editor.state;
  const { start, end, selected } = selectionBlocks(editor);
  if (starts(doc.child(start).attrs.sceneBoundary)) throw Error("此段已有场景，请编辑现有场景");
  if (selected) {
    for (let i = start + 1; i < end; i++)
      if (doc.child(i).attrs.sceneBoundary) throw Error("选区跨越场景边界，请分开设置");
    if (end < doc.childCount && !doc.child(end).attrs.sceneBoundary) setBoundary(tr, end, { end: true });
  }
  setBoundary(tr, start, scene);
  editor.view.dispatch(closeHistory(tr));
}
export function reviseScene(editor: Editor, id: string, next: Scene | null) {
  const { tr, doc } = editor.state;
  const range = sceneIndex(doc).ranges.find((r) => r.scene.id === id);
  if (!range) throw Error("场景已变化，请重新选择");
  const prior = range.start > 0 && sceneIndex(doc).ranges.some((r) => r.end === range.start);
  setBoundary(tr, range.start, next ?? (prior ? { end: true } : null));
  if (!next && range.end < doc.childCount && doc.child(range.end).attrs.sceneBoundary?.end)
    setBoundary(tr, range.end, null);
  editor.view.dispatch(closeHistory(tr));
}
export function endScene(editor: Editor, range: SceneRange) {
  const { doc, tr } = editor.state;
  const after = selectionBlocks(editor).end;
  if (after < range.end) setBoundary(tr, after, { end: true });
  else if (after === doc.childCount)
    tr.insert(doc.content.size, editor.schema.nodes.paragraph.create({ sceneBoundary: { end: true } }));
  else return;
  editor.view.dispatch(closeHistory(tr));
}

type ViewState = { folded: Set<string>; hidden: boolean; decorations: DecorationSet };
export const sceneKey = new PluginKey<ViewState>("scene-headers");
export const dispatchScene = (editor: Editor, id = "") =>
  editor.view.dom.dispatchEvent(new CustomEvent("lw-scene-edit", { detail: id }));
export function sceneHeaders(board?: Board, preview = false) {
  function build(doc: Node, folded: Set<string>, hidden: boolean) {
    if (hidden) return DecorationSet.empty;
    const { ranges, positions } = sceneIndex(doc);
    const list: Decoration[] = [];
    ranges.forEach(({ start, end, scene }, i) => {
      const collapsed = folded.has(scene.id);
      const label = sceneTitle(scene, i);
      const route = scopeTitle(scene.storyScope, board);
      list.push(
        Decoration.widget(
          positions[start],
          (view) => {
            const row = document.createElement("div");
            row.className = "sc-header";
            row.dataset.sceneId = scene.id;
            row.contentEditable = "false";
            const fold = document.createElement("button");
            fold.type = "button";
            fold.title = collapsed ? "展开场景" : "折叠场景";
            fold.textContent = collapsed ? "▸" : "▾";
            fold.setAttribute("aria-expanded", String(!collapsed));
            fold.onclick = () => view.dispatch(view.state.tr.setMeta(sceneKey, { toggle: scene.id }));
            const title = document.createElement("button");
            title.type = "button";
            title.textContent = label;
            title.title = preview ? label : "编辑场景 · " + label;
            title.disabled = preview;
            title.onclick = () =>
              view.dom.dispatchEvent(new CustomEvent("lw-scene-edit", { detail: scene.id }));
            row.onmousedown = (e) => e.preventDefault();
            row.append(fold, title);
            if (route || collapsed) {
              const detail = document.createElement("span");
              detail.textContent = [route, collapsed ? end - start + " 段" : ""].filter(Boolean).join(" · ");
              row.append(detail);
            }
            return row;
          },
          {
            side: -1,
            key: JSON.stringify([scene.id, label, route, collapsed, end - start, preview]),
            stopEvent: () => true,
            ignoreSelection: true,
          },
        ),
      );
      if (collapsed)
        for (let j = start; j < end; j++)
          list.push(Decoration.node(positions[j], positions[j + 1], { class: "sc-folded" }));
      if (doc.maybeChild(end)?.attrs.sceneBoundary?.end)
        list.push(
          Decoration.widget(
            positions[end],
            () => {
              const line = document.createElement("div");
              line.className = "sc-end";
              line.title = "场景结束";
              return line;
            },
            { side: -1, key: "end-" + scene.id },
          ),
        );
    });
    return DecorationSet.create(doc, list);
  }
  return new Plugin<ViewState>({
    key: sceneKey,
    state: {
      init(_, state) {
        return { folded: new Set(), hidden: false, decorations: build(state.doc, new Set(), false) };
      },
      apply(tr, state) {
        const action = tr.getMeta(sceneKey);
        if (!action && !tr.docChanged && (!state.folded.size || !tr.selectionSet)) return state;
        const folded = new Set(state.folded);
        if (action?.toggle) {
          if (!folded.delete(action.toggle)) folded.add(action.toggle);
        } else if (folded.size) {
          const here = sceneAt(tr.doc, tr.selection.from);
          if (here) folded.delete(here.scene.id);
        }
        const hidden = action?.hidden ?? state.hidden;
        return { folded, hidden, decorations: build(tr.doc, folded, hidden) };
      },
    },
    props: {
      decorations(state) {
        return sceneKey.getState(state)?.decorations;
      },
    },
  });
}
export function goToScene(editor: Editor, id: string) {
  const { doc, tr } = editor.state;
  const { ranges, positions } = sceneIndex(doc);
  const range = ranges.find((r) => r.scene.id === id);
  if (!range) return false;
  const pos = positions[range.start];
  tr.setSelection(TextSelection.near(doc.resolve(pos), 1)).setMeta(sceneKey, { hidden: false });
  editor.view.dispatch(tr);
  const row = Array.from(editor.view.dom.querySelectorAll<HTMLElement>(".sc-header")).find(
    (n) => n.dataset.sceneId === id,
  );
  row?.scrollIntoView?.({ block: "center" });
  return true;
}
