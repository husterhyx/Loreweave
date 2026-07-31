import { Mark, mergeAttributes } from "@tiptap/core";

export type ReferenceTarget = { id: string; title: string; preview: string };
type ContentNode = { type?: string; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: ContentNode[]; [key: string]: unknown };

export const DocumentReference = Mark.create({
  name: "documentReference",
  inclusive: false,
  addAttributes() { return { targetId: { default: null, parseHTML: (element) => element.getAttribute("data-target-id"), renderHTML: (attributes) => ({ "data-target-id": attributes.targetId }) } }; },
  parseHTML() { return [{ tag: "span[data-document-reference]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { "data-document-reference": "", class: "document-reference" }), 0]; },
});

function escapeExpression(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export function addDocumentReferences(content: ContentNode, targets: ReferenceTarget[]): ContentNode {
  const usableTargets = targets.filter((target) => target.title.trim()).sort((left, right) => right.title.length - left.title.length);
  if (!usableTargets.length) return content;
  const targetByTitle = new Map(usableTargets.map((target) => [target.title, target]));
  const expression = new RegExp(usableTargets.map((target) => escapeExpression(target.title)).join("|"), "g");
  const transform = (node: ContentNode): ContentNode[] => {
    if (node.type === "text" && node.text && !node.marks?.some((mark) => mark.type === "documentReference" || mark.type === "manualLink")) {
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
