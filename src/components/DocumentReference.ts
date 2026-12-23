import { Mark, mergeAttributes } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

export type ReferenceTarget = { id: string; title: string; aliases?: {name:string;auto:boolean}[]; description?:string; card?:import("../lib/settings").SettingCardData; preview: string; previewParts?: { type: "text" | "image"; value: string }[] };
type ContentNode = { type?: string; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: ContentNode[]; [key: string]: unknown };

export const DocumentReference = Mark.create({
  name: "documentReference",
  inclusive: false,
  addAttributes() { return { targetId: { default: null, parseHTML: (element) => element.getAttribute("data-target-id"), renderHTML: (attributes) => ({ "data-target-id": attributes.targetId }) } }; },
  parseHTML() { return [{ tag: "span[data-document-reference]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { "data-document-reference": "", class: "document-reference" }), 0]; },
});

// Persist opt-out only on the selected text, never on the whole name.
export const IgnoreReference = Mark.create({
  name:"ignoreReference", inclusive:false,
  parseHTML(){return [{tag:"span[data-ignore-reference]"}]},
  renderHTML(){return ["span",{"data-ignore-reference":""},0]},
});

function escapeExpression(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function referenceMatcher(targets: ReferenceTarget[]) {
  // Imported or externally edited data may predate uniqueness checks.
  const targetByTitle = new Map<string,ReferenceTarget|null>();
  for (const target of targets) {
    for (const a of [{name:target.title,auto:true},...target.aliases??[]]) {
      if(!a.name.trim())continue;
      targetByTitle.set(a.name,a.auto&&!targetByTitle.has(a.name)?target:null);
    }
  }
  const words=[...targetByTitle.keys()].filter(k=>targetByTitle.get(k)).sort((a,b)=>b.length-a.length);
  if (!words.length) return null;
  const expression = new RegExp(words.map(escapeExpression).join("|"),"g");
  return function* matches(text: string, marks?: readonly { type: string | { name: string } }[]) {
    if (marks?.some(mark => {
      const type = typeof mark.type === "string" ? mark.type : mark.type.name;
      return type === "documentReference" || type === "manualLink" || type === "ignoreReference"
        || type === "link" || type === "code" || type === "flagReference";
    })) return;
    for (const match of text.matchAll(expression)) {
      const target = targetByTitle.get(match[0]);
      if (target) yield { from: match.index, to: match.index + match[0].length, targetId: target.id };
    }
  };
}

export const autoReferenceMeta = "loreweaveAutoReferences";

// ProseMirror nodes are immutable and unchanged blocks are shared across edits.
// Drop the cache when the setting list changes. Never keep old chapters alive.
const referenceScans = new WeakMap<EditorView, {
  targets: ReferenceTarget[];
  matches: ReturnType<typeof referenceMatcher>;
  checked: WeakSet<ProseMirrorNode>;
}>();

// A reference is derived formatting. Keep document positions, selection,
// typing marks and pending asynchronous edits intact.
export function markDocumentReferences(view: EditorView, targets: ReferenceTarget[], range?: { from: number; to: number }) {
  let scan = referenceScans.get(view);
  if (scan?.targets !== targets) {
    scan = { targets, matches: referenceMatcher(targets), checked: new WeakSet() };
    referenceScans.set(view, scan);
  }
  const { matches, checked } = scan;
  if (!matches) return;
  const { doc, schema, tr, storedMarks } = view.state;
  const reference = schema.marks.documentReference;
  doc.nodesBetween(range?.from ?? 0, range?.to ?? doc.content.size, (block, pos) => {
    if (!block.isTextblock) return;
    if (checked.has(block) || !block.type.allowsMarkType(reference)) return false;
    const before = tr.steps.length;
    block.forEach((node, offset) => {
      if (!node.isText || !node.text) return;
      const start = pos + 1 + offset;
      if (range && (start + node.nodeSize <= range.from || start >= range.to)) return;
      for (const { from, to, targetId } of matches(node.text, node.marks)) {
        if (range && (start + to <= range.from || start + from >= range.to)) continue;
        tr.addMark(start + from, start + to, reference.create({ targetId }));
      }
    });
    // A partial pass or a changed block must be checked again on Enter / blur.
    if (!range && tr.steps.length === before) checked.add(block);
    return false;
  });
  if (!tr.docChanged) return;
  if (storedMarks) tr.setStoredMarks(storedMarks);
  view.dispatch(tr.setMeta(autoReferenceMeta, true).setMeta("addToHistory", false));
}

export function addDocumentReferences(content: ContentNode, targets: ReferenceTarget[], allowed?: Record<string, string[]>): ContentNode {
  const matches = referenceMatcher(targets);
  if (!matches) return content;
  const transform = (node: ContentNode): ContentNode[] => {
    if (node.type === "codeBlock") return [node];
    if (node.type === "text" && node.text) {
      const parts: ContentNode[] = [];
      let cursor = 0;
      for (const { from, to, targetId } of matches(node.text, node.marks)) {
        // Competing longer titles still take precedence, including titles
        // outside this batch. Only emit links from the verified transitions.
        if (allowed && (!Array.isArray(allowed[targetId]) || !allowed[targetId].includes(node.text.slice(from, to)))) continue;
        if (from > cursor) parts.push({ ...node, text: node.text.slice(cursor, from) });
        parts.push({ ...node, text: node.text.slice(from, to), marks: [...(node.marks ?? []), { type: "documentReference", attrs: { targetId } }] });
        cursor = to;
      }
      if (!parts.length) return [node];
      if (cursor < node.text.length) parts.push({ ...node, text: node.text.slice(cursor) });
      return parts;
    }
    if (node.content) return [{ ...node, content: node.content.flatMap(transform) }];
    return [node];
  };
  return transform(content)[0];
}

export function extractReferenceIds(content: string): string[] {
  try {
    const ids = new Set<string>();
    const visit = (node: ContentNode) => { node.marks?.forEach((mark) => { if (mark.type === "documentReference" && typeof mark.attrs?.targetId === "string") ids.add(mark.attrs.targetId); }); node.content?.forEach(visit); };
    visit(JSON.parse(content));
    return [...ids];
  } catch { return []; }
}

export function countReferenceOccurrences(content: string, targetId: string): number {
  try {
    let count = 0;
    const visit = (node: ContentNode) => {
      node.marks?.forEach((mark) => {
        if (mark.type === "documentReference" && mark.attrs?.targetId === targetId) count += 1;
      });
      node.content?.forEach(visit);
    };
    visit(JSON.parse(content));
    return count;
  } catch {
    return 0;
  }
}

export function removeDocumentReferences(content: string, targetId: string): string {
  try {
    const transform = (node: ContentNode): ContentNode => {
      const marks = node.marks?.filter((mark) => !(mark.type === "documentReference" && mark.attrs?.targetId === targetId));
      const children = node.content?.map(transform);
      return { ...node, ...(marks ? { marks } : {}), ...(children ? { content: children } : {}) };
    };
    return JSON.stringify(transform(JSON.parse(content)));
  } catch {
    return content;
  }
}
