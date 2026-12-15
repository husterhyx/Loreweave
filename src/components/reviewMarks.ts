import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";
import type { Review } from "../lib/reviews";

export const reviewKey = new PluginKey<DecorationSet>("reviewMarks");
export function textMap(doc: Node) {
  let text = "";
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && text) {
      text += "\n";
      positions.push(pos);
    }
    const value =
      node.text ??
      (node.type.name === "hardBreak"
        ? "\n"
        : node.type.name === "flagToken"
          ? (node.attrs.title ?? "Flag")
          : node.type.name === "image"
            ? "[图片]"
            : "");
    text += value;
    for (let i = 0; i < value.length; i++) positions.push(node.isText ? pos + i : pos);
  });
  return { text, positions };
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
