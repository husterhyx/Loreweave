import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Slice, type Node } from "@tiptap/pm/model";
import { NodeSelection, Selection, type Transaction } from "@tiptap/pm/state";
import { autoReferenceMeta } from "../components/DocumentReference";
import type { ImportedImage } from "./project-api";

export type ImageAttrs = Omit<ImportedImage, "assetId"> & { assetId: string | null };
export type ImageInsertion = ImageAttrs[] | Slice;
type Ticket = { images?: ImageInsertion };
const insertion = "loreweaveImageInsertion";

// Each user action is one history event, including a multi-file paste.
// Close both boundaries so nearby typing cannot merge with the image.
function insertImages(editor: Editor, range: { from: number; to: number }, images: ImageInsertion, group: symbol) {
  const selection = editor.state.selection;
  const updateSelection = selection.from === range.from && selection.to === range.to;
  if (images instanceof Slice) {
    const tr = closeHistory(editor.state.tr).setMeta(insertion, group);
    if (updateSelection) tr.replaceSelection(images);
    else tr.replaceRange(range.from, range.to, images);
    if (!tr.docChanged) return;
    editor.view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste"));
  } else {
    editor.chain().insertContentAt(range, images.map(attrs => ({ type: "image", attrs })), { updateSelection }).command(({ tr }) => {
      closeHistory(tr).setMeta(insertion, group);
      return true;
    }).run();
  }
  // At the end of a document Tiptap selects the new image before the
  // trailing paragraph exists. Leave a caret there for the next paste.
  const boundary = closeHistory(editor.state.tr);
  const next = boundary.selection;
  if (updateSelection && next instanceof NodeSelection && next.node.type.name === "image") {
    const caret = Selection.findFrom(next.$to, 1, true);
    if (caret) boundary.setSelection(caret);
  }
  editor.view.dispatch(boundary);
}

// Track an insertion without placing a temporary node in the saved document.
export function imageTarget(doc: Node, from: number, to = from) {
  let original = doc.slice(from, to);
  const group = Symbol();
  const pending: Ticket[] = [];
  return {
    group, pending,
    map(tr: Transaction) {
      if (!tr.docChanged) return true;
      if (tr.getMeta(insertion) === group) {
        // Inserting a block can split a paragraph or replace an empty one.
        // Follow the actual image boundary, not a guessed offset or the caret.
        let after: number | undefined;
        tr.mapping.maps.at(-1)?.forEach((_start, _end, start, end) => {
          // A rich paste may have more paragraphs after its last image.
          if (tr.getMeta("paste")) { after = end; return; }
          tr.doc.nodesBetween(start, end, (node, pos) => {
            if (node.type.name === "image") after = pos + node.nodeSize;
          });
        });
        if (after === undefined) return false;
        from = to = after;
        original = Slice.empty;
        return true;
      }
      for (const step of tr.mapping.maps) {
        let touched = false;
        step.forEach((start, end) => {
          if (start < to && end > from) touched = true;
        });
        if (touched) return false;
        // Exclude text inserted at either boundary. At a caret there is
        // never a replacement range, even when the author keeps typing.
        const empty = from === to;
        from = step.map(from, empty ? -1 : 1);
        to = empty ? from : step.map(to, -1);
      }
      // A scan may link a name inside this selection. Only that derived
      // formatting can update the snapshot. Manual formatting still cancels.
      const current = tr.doc.slice(from, to);
      if (tr.getMeta(autoReferenceMeta)) original = current;
      return original.eq(current);
    },
    matches(start: number, end: number) { return from === start && to === end; },
    range() { return { from, to }; },
  };
}

// Imports run concurrently. Only requests at the same mapped range wait
// for one another, and a failed import releases the next request.
export function imageTransfers() {
  type Target = ReturnType<typeof imageTarget>;
  const targets = new Set<Target>();
  let resumeTimer: number | undefined;

  function drain(editor: Editor, target: Target) {
    if (!targets.has(target)) return false;
    if (editor.isDestroyed || !editor.isEditable || !editor.view.editable) {
      targets.delete(target);
      return false;
    }
    // Keep completed tickets in place while the IME owns the DOM. Mapping
    // continues, so a rewrite of the original selection still invalidates it.
    if (editor.view.composing || resumeTimer !== undefined) return true;
    while (targets.has(target) && target.pending[0]?.images) {
      const ready = target.pending[0].images;
      target.pending.shift();
      if (ready instanceof Slice || ready.length) insertImages(editor, target.range(), ready, target.group);
    }
    if (!target.pending.length) targets.delete(target);
    return true;
  }

  return {
    reserve(doc: Node, from: number, to: number) {
      const target = [...targets].find(t => t.matches(from, to))
        ?? imageTarget(doc, from, to);
      targets.add(target);
      const ticket: Ticket = {};
      target.pending.push(ticket);
      return (editor: Editor, images: ImageInsertion) => {
        ticket.images = images;
        return drain(editor, target);
      };
    },
    afterComposition(editor: Editor) {
      if (!targets.size || resumeTimer !== undefined) return;
      // handleDOMEvents runs before ProseMirror commits the final input.
      // Let the DOM observer apply it before checking the mapped ranges.
      resumeTimer = window.setTimeout(() => {
        resumeTimer = undefined;
        for (const target of targets) drain(editor, target);
      }, 0);
    },
    map(tr: Transaction) {
      for (const target of targets) {
        if (!target.map(tr)) targets.delete(target);
      }
    },
    clear() {
      if (resumeTimer !== undefined) window.clearTimeout(resumeTimer);
      resumeTimer = undefined;
      targets.clear();
    },
  };
}
