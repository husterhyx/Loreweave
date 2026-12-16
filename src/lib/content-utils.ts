export type PreviewPart = { type: "text" | "image"; value: string };
export type PreviewPayload = { text: string; parts: PreviewPart[] };
export type OutlineItem = { index: number; level: 1 | 2; title: string };

export const DEFAULT_REFERENCE_PREVIEW_CHARACTER_LIMIT = 180;

export function compareVersions(left: string, right: string) {
  const parse = (version: string) => version.trim().replace(/^v/i, "").split("+", 1)[0].split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const leftParts = parse(left);
  const rightParts = parse(right);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function documentPreviewPayload(
  content: string,
  characterLimit = DEFAULT_REFERENCE_PREVIEW_CHARACTER_LIMIT,
): PreviewPayload {
  try {
    const textOf = (node: { text?: string; content?: unknown[] }): string => node.text ?? node.content?.map((child) => textOf(child as { text?: string; content?: unknown[] })).join("") ?? "";
    const root = JSON.parse(content) as { content?: { type?: string; attrs?: { src?: unknown }; text?: string; content?: unknown[] }[] };
    const segments: PreviewPart[] = [];
    for (const node of root.content ?? []) {
      if (node.type === "image" && typeof node.attrs?.src === "string") segments.push({ type: "image", value: node.attrs.src });
      else {
        const text = textOf(node).replace(/\s+/g, " ").trim();
        if (text) segments.push({ type: "text", value: text });
      }
      if (segments.length >= 3) break;
    }
    let remainingCharacters = characterLimit;
    const parts = segments.flatMap((segment) => {
      if (segment.type === "image") return [segment];
      if (remainingCharacters <= 0) return [];
      const value = segment.value.length > remainingCharacters ? `${segment.value.slice(0, remainingCharacters).trimEnd()}…` : segment.value;
      remainingCharacters -= segment.value.length;
      return value ? [{ type: "text" as const, value }] : [];
    });
    return { text: parts.filter((part) => part.type === "text").map((part) => part.value).join("\n"), parts };
  } catch {
    const preview = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join("\n");
    const text = preview.length > characterLimit ? `${preview.slice(0, characterLimit).trimEnd()}…` : preview;
    return { text, parts: text ? [{ type: "text", value: text }] : [] };
  }
}

export function documentSearchText(content: string) {
  try {
    const parts: string[] = [];
    const visit = (node: { type?: string; text?: unknown; attrs?: { title?: unknown }; content?: unknown[] }) => {
      if (typeof node.text === "string") parts.push(node.text);
      if (node.type === "flagToken" && typeof node.attrs?.title === "string") parts.push(node.attrs.title);
      node.content?.forEach((child) => visit(child as { type?: string; text?: unknown; attrs?: { title?: unknown }; content?: unknown[] }));
    };
    visit(JSON.parse(content));
    return parts.join(" ").replace(/\s+/g, " ").trim();
  } catch {
    return content.replace(/\s+/g, " ").trim();
  }
}

export function documentOutline(content: string): OutlineItem[] {
  try {
    const outline: OutlineItem[] = [];
    const textOf = (node: { text?: unknown; content?: unknown[] }): string =>
      typeof node.text === "string"
        ? node.text
        : (node.content ?? []).map((child) => textOf(child as { text?: unknown; content?: unknown[] })).join("");
    const visit = (node: { type?: unknown; attrs?: { level?: unknown }; content?: unknown[]; text?: unknown }) => {
      if (node.type === "heading" && (node.attrs?.level === 1 || node.attrs?.level === 2)) {
        const title = textOf(node).replace(/\s+/g, " ").trim();
        outline.push({ index: outline.length, level: node.attrs.level, title: title || "未命名标题" });
      }
      node.content?.forEach((child) => visit(child as { type?: unknown; attrs?: { level?: unknown }; content?: unknown[]; text?: unknown }));
    };
    visit(JSON.parse(content));
    return outline;
  } catch {
    return [];
  }
}

export function searchSnippet(text: string, index: number, length: number) {
  const start = Math.max(0, index - 26);
  const end = Math.min(text.length, index + length + 54);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export function documentCharacterCount(content: string) {
  try {
    const countText = (node: unknown): number => {
      if (!node || typeof node !== "object") return 0;
      const current = node as { text?: unknown; content?: unknown[] };
      const ownText = typeof current.text === "string" ? current.text.replace(/\s/g, "").length : 0;
      return ownText + (Array.isArray(current.content) ? current.content.reduce<number>((total, child) => total + countText(child), 0) : 0);
    };
    return countText(JSON.parse(content));
  } catch {
    return content.replace(/\s/g, "").length;
  }
}
