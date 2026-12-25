import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { Scope } from "../lib/branches";
import { sceneAt } from "../lib/scenes";
import { type Board } from "../lib/timeline";
import { scopeAt } from "./RouteScope";
import { textMap } from "./reviewMarks";

export type RecallRequest = {
  projectId: string; documentId: string; eventId: string; excerpt: string; revision: string;
};
export type Span = { from: number; to: number };

export function uniqueSpan(map: ReturnType<typeof textMap>, excerpt: string): Span | undefined {
  if (!excerpt.trim()) return;
  const start = map.text.indexOf(excerpt);
  if (start < 0 || start !== map.text.lastIndexOf(excerpt)) return;
  return { from: map.positions[start], to: map.positions[start + excerpt.length - 1] + 1 };
}

// TextSelection endpoints must be inside inline content. If the quote
// starts on a block image, select that image without drifting to a nearby
// paragraph. The whole source range is still checked for scope changes.
export function recallSelection(doc: Node, { from, to }: Span) {
  const start = doc.resolve(from), end = doc.resolve(to);
  if (!start.parent.inlineContent) {
    const block = start.nodeAfter;
    return block && NodeSelection.isSelectable(block) && from + block.nodeSize <= to
      ? NodeSelection.create(doc, from) : undefined;
  }
  const last = end.parent.inlineContent ? to : Selection.findFrom(end, -1, true)?.to;
  if (last !== undefined && last > from) return TextSelection.create(doc, from, last);
}

// Build once per immutable editor document/board, never per cursor movement.
export function recallSpans(doc: Node, documentId: string, board: Board) {
  const spans: (Span & { eventId: string; excerpt: string })[] = [];
  let map: ReturnType<typeof textMap> | undefined;
  for (const event of board.events) {
    if (event.progress === "discarded") continue;
    for (const s of event.sources) {
      if (s.documentId !== documentId || s.role !== "recall" || s.state !== "current" || !s.excerpt) continue;
      const span = uniqueSpan(map ??= textMap(doc), s.excerpt);
      if (span) spans.push({ ...span, eventId: event.id, excerpt: s.excerpt });
    }
  }
  return spans;
}

// A range can leave a scope and enter it again. Comparing its endpoints
// alone would miss a local route or a temporary clock in the middle.
export function selectionProblem(editor: Editor, { from, to }: Span = editor.state.selection) {
  const { doc } = editor.state;
  if (from === to) return;
  const scene = sceneAt(doc, from)?.scene.id;
  const scope = JSON.stringify(scopeAt(editor, from));
  let problem: string | undefined;
  doc.nodesBetween(from, to, (node, pos) => {
    if (problem) return false;
    if (pos > from && node.type.name === "timeAnchor") problem = "选区跨过时间锚点";
    // Block leaves (images and rules) carry their own scope and can start
    // a scene. No inline child will visit their position for us.
    if (node.isTextblock || node.isInline || node.isLeaf) {
      const at = Math.max(from, node.isTextblock ? pos + 1 : pos);
      if (sceneAt(doc, at)?.scene.id !== scene) problem = "选区跨过场景边界";
      else if (at < to && JSON.stringify(scopeAt(editor, at)) !== scope) problem = "选区含不同路线";
    }
  });
  return problem;
}

export function routeProblem(scope: Scope, board: Board): string | undefined {
  if (scope.kind === "pending") return "这段文字的路线待确定";
  if (scope.kind === "routes" && !scope.ids.includes(board.projectedRoute ?? "")) return "本段不在这条路线上";
  if (scope.kind === "event") {
    if (board.uncertainEvents?.includes(scope.id)) return "所跟随事件的条件未定";
    if (board.excludedEvents?.includes(scope.id)) return "本路线不经过所跟随的事件";
    if (!board.events.some(e => e.id === scope.id && e.progress !== "discarded")) return "所跟随的事件已失效";
  }
  if (scope.kind === "node") {
    const run = board.projectedNodes;
    const status = run?.status[scope.id];
    if (!run || !status || status === "unknown" || status === "pending") return "本段条件待确定";
    if (scope.optionId && !run.choices[scope.id] && status === "reached") return "本段所需选项尚未确定";
    if (status !== "reached" || (scope.optionId && run.choices[scope.id] !== scope.optionId))
      return "本段不在这条路线上";
  }
}
