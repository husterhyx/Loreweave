import Image from "@tiptap/extension-image";

type ImageAlignment = "left" | "center" | "right";

const minWidth = 20;
const maxWidth = 100;

function normalizeWidth(value: unknown) {
  if (value == null || value === "") return 72;
  const width = typeof value === "number" ? value : Number(value);
  return Number.isFinite(width)
    ? Math.max(minWidth, Math.min(maxWidth, Math.round(width)))
    : 72;
}

/** A block image measured as a percentage of the writing column. */
export const StoryImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: 72,
        parseHTML: (element) => normalizeWidth(element.getAttribute("data-image-width")),
        renderHTML: (attributes) => ({
          "data-image-width": normalizeWidth(attributes.width),
        }),
      },
      alignment: {
        default: "center" as ImageAlignment,
        parseHTML: (element) => element.getAttribute("data-image-alignment") ?? "center",
        renderHTML: (attributes) => ({
          "data-image-alignment": attributes.alignment ?? "center",
        }),
      },
      assetId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-asset-id"),
        renderHTML: (attributes) =>
          attributes.assetId ? { "data-asset-id": attributes.assetId } : {},
      },
    };
  },
  renderHTML({ HTMLAttributes }) {
    // Tiptap has already converted the node attributes to their data-* names.
    return [
      "div",
      {
        "data-story-image": "",
        "data-image-alignment": HTMLAttributes["data-image-alignment"],
      },
      // Clipboard provenance belongs in the serialized HTML only. A saved
      // image always belongs to the document's own project.
      ["img", HTMLAttributes["data-asset-id"] ? { ...HTMLAttributes, ...this.options.HTMLAttributes } : HTMLAttributes],
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let currentNode = node;
      const container = document.createElement("div");
      const frame = document.createElement("div");
      const image = document.createElement("img");
      const handles = ["left", "right"] as const;

      container.dataset.storyImage = "";
      container.contentEditable = "false";
      frame.className = "story-image-frame";
      image.className = "story-image-element";
      frame.appendChild(image);
      container.appendChild(frame);

      const apply = (nextNode = currentNode) => {
        const attributes = nextNode.attrs;
        const alignment = ["left", "center", "right"].includes(attributes.alignment)
          ? attributes.alignment as ImageAlignment
          : "center";
        container.dataset.imageAlignment = alignment;
        frame.style.width = `${normalizeWidth(attributes.width)}%`;
        image.src = attributes.src ?? "";
        image.alt = attributes.alt ?? "";
        image.title = attributes.title ?? "";
      };

      const commitWidth = (width: number) => {
        const position = getPos();
        if (typeof position !== "number") return;
        editor
          .chain()
          .setNodeSelection(position)
          .updateAttributes("image", { width: normalizeWidth(width) })
          .run();
      };

      handles.forEach((side) => {
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = `story-image-resize-handle is-${side}`;
        handle.setAttribute("aria-label", "调整图片宽度");
        handle.addEventListener("mousedown", (event) => {
          if (!editor.isEditable) return;
          event.preventDefault();
          event.stopPropagation();
          const parentWidth = container.parentElement?.getBoundingClientRect().width ?? 0;
          if (!parentWidth) return;
          const startX = event.clientX;
          const startWidth = normalizeWidth(currentNode.attrs.width);
          const move = (moveEvent: MouseEvent) => {
            const direction = side === "right" ? 1 : -1;
            const width = startWidth + (moveEvent.clientX - startX) * direction / parentWidth * 100;
            frame.style.width = `${normalizeWidth(width)}%`;
          };
          const end = (endEvent: MouseEvent) => {
            const direction = side === "right" ? 1 : -1;
            commitWidth(startWidth + (endEvent.clientX - startX) * direction / parentWidth * 100);
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", end);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", end);
        });
        frame.appendChild(handle);
      });

      apply();
      return {
        dom: container,
        update(updatedNode) {
          if (updatedNode.type !== currentNode.type) return false;
          currentNode = updatedNode;
          apply();
          return true;
        },
      };
    };
  },
}).configure({
  inline: false,
  allowBase64: false,
});
