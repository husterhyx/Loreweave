import { Mark, Node, mergeAttributes } from "@tiptap/core";

export type FlagTarget = {
  id: string;
  title: string;
};

type ContentNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: ContentNode[];
  [key: string]: unknown;
};

export type FlagReferenceOccurrence = {
  targetId: string;
  phase: "setup" | "payoff";
  tokenId: string | null;
};

export type FlagReferenceContext = FlagReferenceOccurrence & {
  context: string;
};

// Retained so documents created by the first Flag prototype remain readable.
export const FlagReference = Mark.create({
  name: "flagReference",
  inclusive: false,
  addAttributes() {
    return {
      targetId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-target-id"),
        renderHTML: (attributes) => attributes.targetId ? { "data-target-id": attributes.targetId } : {},
      },
    };
  },
  parseHTML() { return [{ tag: "span[data-flag-reference]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { "data-flag-reference": "", class: "flag-reference is-legacy" }), 0]; },
});

export const FlagToken = Node.create({
  name: "flagToken",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      targetId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-target-id"),
        renderHTML: (attributes) =>
          attributes.targetId ? { "data-target-id": attributes.targetId } : {},
      },
      tokenId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-flag-token-id"),
        renderHTML: (attributes) => attributes.tokenId ? { "data-flag-token-id": attributes.tokenId } : {},
      },
      title: {
        default: "Flag",
        parseHTML: (element) => element.getAttribute("data-flag-title") ?? "Flag",
        renderHTML: (attributes) => ({ "data-flag-title": attributes.title }),
      },
      phase: {
        default: "setup",
        parseHTML: (element) => element.getAttribute("data-flag-phase") ?? "setup",
        renderHTML: (attributes) => ({ "data-flag-phase": attributes.phase }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-flag-token]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-flag-token": "",
        class: `flag-reference is-${node.attrs.phase}`,
      }),
      `⚑ ${node.attrs.phase === "payoff" ? "回收" : "铺垫"} · ${node.attrs.title}`,
    ];
  },
});

export function extractFlagReferenceCounts(content: string): Map<string, number> {
  const counts = new Map<string, number>();
  extractFlagReferences(content).forEach(({ targetId }) => counts.set(targetId, (counts.get(targetId) ?? 0) + 1));
  return counts;
}

export function extractFlagReferences(content: string): FlagReferenceOccurrence[] {
  const occurrences: FlagReferenceOccurrence[] = [];
  try {
    const visit = (node: ContentNode) => {
      if (node.type === "flagToken") {
        const targetId = node.attrs?.targetId;
        const phase = node.attrs?.phase === "payoff" ? "payoff" : "setup";
        if (typeof targetId === "string") occurrences.push({ targetId, phase, tokenId: typeof node.attrs?.tokenId === "string" ? node.attrs.tokenId : null });
      }
      node.marks?.forEach((mark) => {
        if (mark.type === "flagReference" && typeof mark.attrs?.targetId === "string") {
          occurrences.push({ targetId: mark.attrs.targetId, phase: "setup", tokenId: null });
        }
      });
      node.content?.forEach(visit);
    };
    visit(JSON.parse(content));
  } catch {
    // Invalid legacy plain text has no structured Flag references.
  }
  return occurrences;
}

function textOf(node: ContentNode): string {
  if (node.type === "flagToken") return "⚑";
  if (typeof node.text === "string") return node.text;
  return node.content?.map(textOf).join("") ?? "";
}

function paragraphPreview(text: string, characterLimit: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) return "所在段落";
  return compact.length > characterLimit ? `${compact.slice(0, characterLimit)}…` : compact;
}

export function extractFlagReferenceContexts(content: string, characterLimit = 180): FlagReferenceContext[] {
  const references: FlagReferenceContext[] = [];
  try {
    const visit = (node: ContentNode) => {
      const children = node.content ?? [];
      if (children.some((child) => child.type === "flagToken")) {
        const paragraphText = children.map(textOf).join("");
        children.forEach((child) => {
          if (child.type === "flagToken" && typeof child.attrs?.targetId === "string") {
            references.push({
              targetId: child.attrs.targetId,
              phase: child.attrs?.phase === "payoff" ? "payoff" : "setup",
              tokenId: typeof child.attrs?.tokenId === "string" ? child.attrs.tokenId : null,
              context: paragraphPreview(paragraphText, characterLimit),
            });
          }
        });
      }
      children.forEach(visit);
    };
    visit(JSON.parse(content));
  } catch {
    // Invalid legacy plain text has no structured Flag references.
  }
  return references;
}

export function removeFlagReferences(content: string, flagId: string): string {
  try {
    const transform = (node: ContentNode): ContentNode | null => {
      if (node.type === "flagToken" && node.attrs?.targetId === flagId) return null;
      const marks = node.marks?.filter((mark) => !(mark.type === "flagReference" && mark.attrs?.targetId === flagId));
      const children = node.content?.map(transform).filter((child): child is ContentNode => child !== null);
      return { ...node, ...(marks ? { marks } : {}), ...(children ? { content: children } : {}) };
    };
    return JSON.stringify(transform(JSON.parse(content)));
  } catch {
    return content;
  }
}

export function renameFlagTokenTitles(content: string, flagId: string, title: string): string {
  if (!extractFlagReferences(content).some((reference) => reference.targetId === flagId)) return content;
  try {
    const transform = (node: ContentNode): ContentNode => {
      const attrs = node.type === "flagToken" && node.attrs?.targetId === flagId
        ? { ...node.attrs, title }
        : node.attrs;
      const children = node.content?.map(transform);
      return { ...node, ...(attrs ? { attrs } : {}), ...(children ? { content: children } : {}) };
    };
    return JSON.stringify(transform(JSON.parse(content)));
  } catch {
    return content;
  }
}

export function removeFlagSetupAndPayoffs(content: string, flagId: string, setupTokenId: string | null, removeFirstLegacySetup = false, removePayoffs = false): string {
  try {
    let removedLegacySetup = false;
    const transform = (node: ContentNode): ContentNode | null => {
      const isMatchingToken = node.type === "flagToken" && node.attrs?.targetId === flagId;
      const removeLegacySetup = isMatchingToken && !setupTokenId && removeFirstLegacySetup && !removedLegacySetup && node.attrs?.phase !== "payoff";
      if (removeLegacySetup) removedLegacySetup = true;
      const matchesSpecificSetup = setupTokenId !== null && node.attrs?.tokenId === setupTokenId;
      if (isMatchingToken && ((removePayoffs && node.attrs?.phase === "payoff") || matchesSpecificSetup || removeLegacySetup)) return null;
      const children = node.content?.map(transform).filter((child): child is ContentNode => child !== null);
      return { ...node, ...(children ? { content: children } : {}) };
    };
    return JSON.stringify(transform(JSON.parse(content)));
  } catch {
    return content;
  }
}
