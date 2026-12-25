import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";
import type { Review } from "../lib/reviews";
import { sourceBreak, sourceValue } from "../lib/sourceText";

export const reviewKey = new PluginKey<DecorationSet>("reviewMarks");
export function textMap(doc: Node, from = 0, to = doc.content.size) {
  let text = "";
  const positions: number[] = [];
  doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (pos >= from && sourceBreak(index, node.type.name, parent === doc)) {
      text += "\n";
      positions.push(pos);
    }
    const start = Math.max(from, pos);
    const value = node.isText ? node.text!.slice(start - pos, to - pos) :
      sourceValue(node.type.name, node.text, node.attrs.title);
    text += value;
    for (let i = 0; i < value.length; i++) positions.push(node.isText ? start + i : pos);
  });
  return { text, positions };
}
export function selectionSource(doc: Node, from: number, to: number) {
  return from === to ? "" : textMap(doc, from, to).text.trim();
}
export function reviewPlugin(threads: Review[], open: (id: string) => void) {
  return new Plugin({
    key: reviewKey,
    state: {
      init(_, state) {
        const { text, positions } = textMap(state.doc);
        const marks: Decoration[] = [];
        for (const t of threads) {
          const start = text.indexOf(t.excerpt);
          if (!t.excerpt || start < 0 || text.lastIndexOf(t.excerpt) !== start) continue;
          marks.push(
            Decoration.inline(positions[start], positions[start + t.excerpt.length - 1] + 1, {
              class: "review-mark",
              "data-review": t.id,
              title: "查看批注",
            }),
          );
        }
        return DecorationSet.create(state.doc, marks);
      },
      apply(tr, old) {
        return tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
      },
    },
    props: {
      decorations(state) {
        return reviewKey.getState(state);
      },
      handleClick(_view, _pos, event) {
        const id = (event.target as HTMLElement)?.closest<HTMLElement>("[data-review]")?.dataset.review;
        if (!id) return false;
        open(id);
        return true;
      },
    },
  });
}
