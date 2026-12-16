import { Mark, mergeAttributes } from "@tiptap/core";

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

export function addDocumentReferences(content: ContentNode, targets: ReferenceTarget[]): ContentNode {
  // Imported or externally edited data may predate uniqueness checks.
  const targetByTitle = new Map<string,ReferenceTarget|null>();
  for (const target of targets) {
    for (const a of [{name:target.title,auto:true},...target.aliases??[]]) {
      if(!a.name.trim())continue;
      targetByTitle.set(a.name,a.auto&&!targetByTitle.has(a.name)?target:null);
    }
  }
  const words=[...targetByTitle.keys()].filter(k=>targetByTitle.get(k)).sort((a,b)=>b.length-a.length);
  if(!words.length)return content;
  const expression = new RegExp(words.map(escapeExpression).join("|"),"g");
  const transform = (node: ContentNode): ContentNode[] => {
    if (node.type === "text" && node.text && !node.marks?.some((mark) => mark.type === "documentReference" || mark.type === "manualLink" || mark.type === "ignoreReference")) {
      const parts: ContentNode[] = []; let cursor = 0; let match: RegExpExecArray | null;
      while ((match = expression.exec(node.text)) !== null) {
        if (match.index > cursor) parts.push({ ...node, text: node.text.slice(cursor, match.index) });
        const target = targetByTitle.get(match[0]);
        parts.push({ ...node, text: match[0], marks: [...(node.marks ?? []), { type: "documentReference", attrs: { targetId: target?.id } }] });
        cursor = match.index + match[0].length;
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
