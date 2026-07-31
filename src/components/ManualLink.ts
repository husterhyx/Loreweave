import { Mark, mergeAttributes } from "@tiptap/core";

export type ManualLinkTarget = {
  id: string;
  title: string;
  kind: "body" | "note";
  preview: string;
};

type ContentNode = {
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: ContentNode[];
};

export const ManualLink = Mark.create({
  name: "manualLink",
  inclusive: false,

  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-href"),
        renderHTML: (attributes) =>
          attributes.href ? { "data-href": attributes.href } : {},
      },
      targetId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-target-id"),
        renderHTML: (attributes) =>
          attributes.targetId ? { "data-target-id": attributes.targetId } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-manual-link]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-manual-link": "",
        class: "manual-link",
      }),
      0,
    ];
  },
});

export function extractManualDocumentLinkIds(content: string): string[] {
  try {
    const ids = new Set<string>();
    const visit = (node: ContentNode) => {
      node.marks?.forEach((mark) => {
        if (mark.type === "manualLink" && typeof mark.attrs?.targetId === "string") {
          ids.add(mark.attrs.targetId);
        }
      });
      node.content?.forEach(visit);
    };
    visit(JSON.parse(content));
    return [...ids];
  } catch {
    return [];
  }
}
