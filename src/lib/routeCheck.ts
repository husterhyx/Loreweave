import type { Editor } from "@tiptap/core";
import type { Scope, Rule } from "./branches";
import { labels, worldOf, type Change, type Phase } from "./relations";
import type { Board } from "./timeline";
import type { ProjectDocument } from "./project-api";

export type Passage = { doc: Editor["state"]["doc"]; from: number; to: number };
type Status = "reached" | "blocked" | "unknown" | "pending";
export type Evidence = {
  kind: Rule["kind"] | "node" | "more";
  status?: Status;
  depth?: number;
  nodeId?: string;
  conditionId?: string;
  optionId?: string;
  actualId?: string;
  active?: boolean;
  eventId?: string;
  unconditional?: boolean;
  upstream?: boolean;
  label?: string;
  factId?: string;
  op?: string;
  expected?: string;
  values?: { eventId?: string; value: string; level?: number; ended: boolean; phase?: Phase }[];
  moreSources?: number;
};
export type RouteResult = {
  routeId: string;
  status: Status;
  reading: "visible" | "hidden" | "jump" | "unknown";
  evidence: Evidence[];
  jump?: { nodeId: string; optionId: string; documentId: string; targetId: string; pointId?: string; pointLabel?: string };
  unanswered?: string;
  warning?: string;
};
export type Report = {
  revision: string;
  scope: Scope;
  source: "document" | "scene" | "local" | "mixed";
  rows: RouteResult[];
};

function isPassageLeaf(node: Passage["doc"] | null) {
  return node?.isText || node?.type.name === "image";
}

// Inline prose uses marks. Block images and rules use node attributes.
export function localRouteAttrs(node: Passage["doc"] | null) {
  return node?.marks.find(m => m.type.name === "storyRoute")?.attrs ??
    (node?.attrs.storyScope ? node.attrs : undefined);
}

// A blank paragraph or Shift+Enter break has no scope of its own. An empty
// scene boundary, however, still changes the scene and must be checked.
export function isScopeItem(node: Passage["doc"]) {
  if (node.type.name === "hardBreak") return false;
  return node.isLeaf || node.isInline || (node.isTextblock && !node.childCount &&
    (node.type.name !== "paragraph" || !!node.attrs.sceneBoundary));
}

type EditorSelection = Editor["state"]["selection"];
type Bounds = Pick<Passage, "from" | "to">;
const selectionBounds = new WeakMap<EditorSelection, Bounds>();

// A landing point immediately before the opening clock names the same
// position. Never cross prose, choices or the end of this text block.
function openingPrefix(node: Passage["doc"] | null) {
  return node?.type.name === "hardBreak" || (node?.type.name === "storyCue" && node.attrs.kind === "point");
}
export function leadingContent(doc: Passage["doc"], at: number) {
  if (!openingPrefix(doc.nodeAt(at))) return at;
  const pos = doc.resolve(at);
  for (let i = 0; i < pos.index(); i++)
    if (!openingPrefix(pos.parent.child(i))) return at;
  let next = at;
  let point: number | undefined;
  for (let i = pos.index(); i < pos.parent.childCount; i++) {
    const node = pos.parent.child(i);
    if (node.type.name === "timeAnchor") return next;
    if (!openingPrefix(node)) return point ?? next;
    if (node.type.name === "storyCue") point ??= next;
    next += node.nodeSize;
  }
  return point ?? at;
}

// AllSelection includes the outer document, list and quote boundaries.
// Resolve its content once per immutable ProseMirror selection for all panels.
export function selectedContent(selection: EditorSelection): Bounds {
  const cached = selectionBounds.get(selection);
  if (cached) return cached;
  const { from, to, $from: { doc } } = selection;
  if (selection.empty) {
    const at = leadingContent(doc, from);
    if (at === from) return selection;
    const bounds = { from: at, to: at };
    selectionBounds.set(selection, bounds);
    return bounds;
  }
  if (doc.nodeAt(from)?.isText && doc.nodeAt(to - 1)?.isText) return selection;
  const bounds = contentBounds(doc, from, to);
  selectionBounds.set(selection, bounds);
  return bounds;
}

export function contentBounds(doc: Passage["doc"], from: number, to: number): Bounds {
  let start: number | undefined, end = to;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isScopeItem(node)) return;
    const inset = node.isTextblock ? 1 : 0;
    start ??= Math.max(from, pos + inset);
    end = Math.min(to, pos + node.nodeSize - inset);
  });
  return start == null ? { from, to } : { from: start, to: end };
}

// At the boundary of two runs, prefer the one starting here. At the end
// of a paragraph, keep the preceding run without crossing a block boundary.
export function passageCursor(doc: Passage["doc"], at: number) {
  at = leadingContent(doc, at);
  const pos = doc.resolve(at);
  const right = doc.nodeAt(at);
  if (isPassageLeaf(right)) return at - pos.textOffset;
  let left = pos.nodeBefore;
  // Soft breaks carry no passage scope. Stay inside this paragraph and
  // stop at a scene cue or time marker instead of using an earlier run.
  let index = pos.index();
  while (left?.type.name === "hardBreak") {
    at -= left.nodeSize;
    left = index > 1 ? pos.parent.child(index - 2) : null;
    index--;
  }
  return left && isPassageLeaf(left) ? at - left.nodeSize : undefined;
}

// Match leaves, not strings or character offsets. A partial text selection
// shares its leaf's route mark. Cues between runs can change the reading path.
export function passageTarget({ doc, from, to }: Passage) {
  if (from < 0 || from > to || to > doc.content.size) return { error: "原文位置已变化，请重新选择。" } as const;
  let ordinal = 0, first = -1, last = -1;
  let quote = "", crossesCue = false, crossesRule = false;
  const cursor = from === to;
  const cursorPos = cursor ? passageCursor(doc, from) : undefined;
  let previous: typeof doc | null = null;
  let breaks = 0;
  doc.descendants((n, pos, parent) => {
    if (pos > (cursorPos ?? to)) return false;
    if (n.type.name === "storyCue" && !cursor && pos >= from && pos < to) crossesCue = true;
    if (n.type.name === "horizontalRule" && pos >= from && pos < to) crossesRule = true;
    // Keep internal line breaks in the quote without assigning them leaf
    // numbers or including blank space at either end of a selection.
    if (n.type.name === "hardBreak" && !cursor && first !== -1 && pos < to) breaks++;
    if (!isPassageLeaf(n)) return;
    const index = ordinal++;
    const end = pos + n.nodeSize;
    if (cursor ? pos !== cursorPos : end <= from || pos >= to) return;
    if (first === -1) first = index;
    last = index;
    if (quote.length > 150) return;
    const raw = n.text ?? "〔图片〕";
    if (cursor) {
      let start = Math.max(0, from - pos - 48);
      if (start && /[\uDC00-\uDFFF]/.test(raw[start])) start--;
      quote = (start ? "…" : "") + raw.slice(start, start + 151);
    } else {
      const start = Math.max(from - pos, 0);
      if (breaks) quote += "\n".repeat(Math.min(breaks, 151 - quote.length));
      breaks = 0;
      if (previous && previous !== parent) quote += "\n";
      previous = parent;
      quote += n.isText ? raw.slice(start, Math.min(to - pos, start + 151)) : raw;
    }
  });
  if (crossesCue) return { error: "选区包含选择或定位点，请分段核对。" } as const;
  if (crossesRule) return { error: "选区包含分隔线，请分段核对。" } as const;
  if (first === -1) return { error: "请选中文字或图片，或把光标放在要核对的句子里。" } as const;
  if (quote.length > 150) quote = quote.slice(0, 150).replace(/[\uD800-\uDBFF]$/, "") + "…";
  return { first, last, quote } as const;
}

export function routeNames(board: Board, docs: ProjectDocument[]) {
  const names = labels(board, docs);
  const routes = new Map(board.branches?.routes.map(r => [r.id, r]));
  const nodes = new Map(board.branches?.nodes.map(n => [n.id, n]));
  const events = new Map(board.events.map(e => [e.id, e]));
  const facts = new Map<string, Change>();
  for (const f of worldOf(board).initial) facts.set(f.id, f);
  for (const e of board.events) for (const f of e.changes ?? []) facts.set(f.id, f);
  const event = (id?: string) => events.get(id ?? "")?.title || "事件已移除";
  const node = (id?: string) => {
    const n = nodes.get(id ?? "");
    return n?.title || (n?.eventId ? event(n.eventId) : "节点已移除");
  };
  const option = (id?: string, key?: string) =>
    nodes.get(id ?? "")?.options?.find(o => o.id === key)?.label ?? "选项已移除";
  const fact = (id?: string) => {
    const f = facts.get(id ?? "");
    if (!f) return "资料已移除";
    const label = f.name || names.get(f.target ?? "") || (f.kind === "knowledge" ? "知情记录" : "关系");
    return [names.get(f.subject), label].filter(Boolean).join(" · ");
  };
  function info(scope: Scope) {
    switch (scope.kind) {
      case "common": return "通用";
      case "pending": return "适用范围待确定";
      case "routes": return scope.ids.map(id => routes.get(id)?.name ?? "路线已移除").join("、") || "未指定路线";
      case "event": return "跟随「" + event(scope.id) + "」" +
        (events.get(scope.id)?.progress === "discarded" ? "（已废弃）" : "");
      case "node": return node(scope.id) + (scope.optionId ? " · 选择「" + option(scope.id, scope.optionId) + "」" : "");
    }
  }
  return { routes, nodes, names, events, node, event, fact, option, info };
}
export type Names = ReturnType<typeof routeNames>;

export function resultReason(row: RouteResult, scope: Scope, names: Names) {
  if (row.warning) return row.warning;
  if (row.unanswered) return "「" + names.node(row.unanswered) + "」的选择或前提未定，可能触发跳转";
  if (row.jump) return "选择「" + names.option(row.jump.nodeId, row.jump.optionId) + "」后跳过原文";
  if (scope.kind === "common") return "此处适用于所有路线";
  if (scope.kind === "pending") return "尚未指定此处的适用范围";
  if (scope.kind === "routes") return row.status === "reached" ? "已列入适用路线"
    : row.status === "blocked" ? "未列入适用路线" : "适用路线有缺失";
  const choice = row.evidence.find(e => e.kind === "choice" && e.active && e.status === row.status);
  if (choice) return names.node(choice.nodeId) + " · " + (choice.actualId ? "选择了「" +
    names.option(choice.nodeId, choice.actualId) + "」" : "尚未选择");
  if (!row.evidence.length) return "关联已失效，请核对适用范围";
  if (scope.kind === "event") return row.status === "reached" ?
    (row.evidence[0].unconditional ? "该事件未限定分支" : "路线经过所关联的事件") :
    row.status === "blocked" ? "路线未经过所关联的事件" : "事件能否发生尚未确定";
  return row.status === "reached" ? "符合此处的适用条件" :
    row.status === "blocked" ? "前置路线或条件不符" : "前置选择或条件尚未确定";
}
