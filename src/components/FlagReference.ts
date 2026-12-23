import { Mark, Node, mergeAttributes } from "@tiptap/core";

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
  renderHTML({ HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { "data-flag-reference": "", title: "", class: "flag-reference is-legacy" }), 0]; },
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
      planId: { default: null, parseHTML: el => el.dataset.planId ?? null, renderHTML: a => a.planId ? {"data-plan-id":a.planId}:{} },
      setupIds: { default: null, parseHTML: el => { try { const ids=JSON.parse(el.dataset.setupIds??"null");return Array.isArray(ids)?ids:null } catch {return null} }, renderHTML:a=>a.setupIds ? {"data-setup-ids":JSON.stringify(a.setupIds)}:{} },
      stageExplicit: {
        default: false, parseHTML: el => el.dataset.stageExplicit === "true",
        renderHTML: a => a.stageExplicit ? { "data-stage-explicit": "true" } : {},
      },
      stage: { default: false, parseHTML:el=>el.dataset.stage==="true", renderHTML:a=>a.stage?{"data-stage":"true"}:{} },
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
        // Suppress a containing route's native tooltip over the Flag card.
        title: "",
        class: `flag-reference is-${node.attrs.phase}`,
      }),
      `⚑ ${node.attrs.phase === "payoff" ? (node.attrs.stage?"阶段回收":"回收") : "铺垫"} · ${node.attrs.title}`,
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

// On save the store may have corrected stale titles. Merge just these
// derived fields so typing during the write cannot be overwritten.
export function flagTokenTitles(content: string): Map<string, string> {
  const titles = new Map<string, string>();
  if (!content.includes("flagToken")) return titles;
  function visit(node: ContentNode) {
    const { targetId, title } = node.attrs ?? {};
    if (node.type === "flagToken" && typeof targetId === "string" && typeof title === "string")
      titles.set(targetId, title);
    node.content?.forEach(visit);
  }
  try { visit(JSON.parse(content)); } catch { titles.clear(); }
  return titles;
}

export function renameFlagTokenTitles(content: string, flagId: string, title: string): string {
  return alignFlagTokenTitles(content, new Map([[flagId, title]]));
}

export function alignFlagTokenTitles(content: string, titles: ReadonlyMap<string, string>): string {
  if (!content.includes("flagToken") || !titles.size) return content;
  try {
    let changed = false;
    const transform = (node: ContentNode): ContentNode => {
      const title = node.type === "flagToken" ? titles.get(String(node.attrs?.targetId)) : undefined;
      const attrs = title && title !== node.attrs?.title ? { ...node.attrs, title } : node.attrs;
      if (attrs !== node.attrs) changed = true;
      const children = node.content?.map(transform);
      return { ...node, ...(attrs ? { attrs } : {}), ...(children ? { content: children } : {}) };
    };
    const tree = transform(JSON.parse(content));
    return changed ? JSON.stringify(tree) : content;
  } catch {
    return content;
  }
}
