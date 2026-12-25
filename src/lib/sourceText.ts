import type { JSONContent } from "@tiptap/core";

// memory::source_parts joins every top-level block, including empty ones.
// Within blocks reads::render inserts separators only before these children.
const separated = new Set(["paragraph", "heading", "callout", "listItem", "blockquote", "bulletList", "orderedList"]);
export function sourceBreak(index: number, type: string, topLevel: boolean) {
  return index > 0 && (topLevel || separated.has(type));
}

export function sourceValue(type: string, text?: string, title?: unknown) {
  if (type === "hardBreak") return "\n";
  if (type === "image") return "[图片]";
  if (type === "flagToken") return typeof title === "string" ? title : "Flag";
  return text ?? "";
}

export function sourceBlock(node: JSONContent): string {
  const value = sourceValue(node.type ?? "", node.text, node.attrs?.title);
  return value + (node.content?.map((child, i) =>
    (sourceBreak(i, child.type ?? "", node.type === "doc") ? "\n" : "") + sourceBlock(child)).join("") ?? "");
}
