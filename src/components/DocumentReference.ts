import { Mark, mergeAttributes } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";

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
      return type === "documentReference" || type === "manualLink" || type === "ignoreReference";
    })) return;
    for (const match of text.matchAll(expression)) {
      const target = targetByTitle.get(match[0]);
      if (target) yield { from: match.index, to: match.index + match[0].length, targetId: target.id };
    }
  };
}

export const autoReferenceMeta = "loreweaveAutoReferences";

// A reference is derived formatting. Keep document positions, selection,
// typing marks and pending asynchronous edits intact.
export function markDocumentReferences(view: EditorView, targets: ReferenceTarget[]) {
  const matches = referenceMatcher(targets);
  if (!matches) return;
  const { doc, schema, tr, storedMarks } = view.state;
  const reference = schema.marks.documentReference;
  doc.descendants((node, pos, parent) => {
    if (!node.isText || !node.text || !parent?.type.allowsMarkType(reference)) return;
    for (const { from, to, targetId } of matches(node.text, node.marks)) {
      tr.addMark(pos + from, pos + to, reference.create({ targetId }));
    }
  });
  if (!tr.docChanged) return;
  if (storedMarks) tr.setStoredMarks(storedMarks);
  view.dispatch(tr.setMeta(autoReferenceMeta, true).setMeta("addToHistory", false));
}

export function addDocumentReferences(content: ContentNode, targets: ReferenceTarget[]): ContentNode {
  const matches = referenceMatcher(targets);
  if (!matches) return content;
  const transform = (node: ContentNode): ContentNode[] => {
    if (node.type === "text" && node.text) {
      const parts: ContentNode[] = [];
      let cursor = 0;
      for (const { from, to, targetId } of matches(node.text, node.marks)) {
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
