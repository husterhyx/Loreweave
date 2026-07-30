import { Node, mergeAttributes, nodeInputRule } from "@tiptap/core";

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML() { return [{ tag: "div[data-loreweave-callout]" }]; },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-loreweave-callout": "", class: "callout-block" }), 0];
  },
  addInputRules() {
    return [nodeInputRule({ find: /^!\s$/, type: this.type })];
  },
});
