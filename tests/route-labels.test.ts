// @vitest-environment jsdom
import { expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import { applyScope, type Scope } from "../src/components/PassageTools";
import { routeLabelPlugin } from "../src/components/routeLabels";
import { blank, type Board } from "../src/lib/timeline";
import { emptyStory } from "../src/lib/branches";

const board: Board = {
  revision: "r",
  selected: "",
  views: [],
  pending: [],
  direct: false,
  clocks: [],
  events: [{ ...blank("clock"), id: "light", title: "点灯" }],
  branches: {
    ...emptyStory,
    routes: [
      { id: "warm", name: "灯火长明", choices: {} },
      { id: "cold", name: "雪夜归途", choices: {} },
    ],
    nodes: [
      {
        id: "ask",
        kind: "choice",
        title: "是否留宿",
        groupId: "inn",
        options: [{ id: "yes", label: "收留" }],
      },
    ],
  },
};

const mark = (s: Scope | string) => ({
  type: "storyRoute",
  attrs: typeof s === "string" ? { routeId: s } : { storyScope: s },
});
const routes = (...ids: string[]) => mark({ kind: "routes", ids });
function setup(content: JSONContent[]) {
  const editor = new Editor({
    extensions: readingExtensions(),
    content: { type: "doc", attrs: { routeId: "cold" }, content },
  });
  const before = editor.getJSON();
  editor.registerPlugin(routeLabelPlugin(board));
  const labels = () => [...editor.view.dom.querySelectorAll<HTMLElement>("[data-route-label]")];
  return { editor, before, labels, names: () => labels().map((el) => el.dataset.routeLabel) };
}

it("labels one passage across formatting, flags and paragraphs without copying the label", () => {
  const shared = routes("warm", "cold");
  const { editor, before, labels, names } = setup([
    {
      type: "paragraph",
      content: [
        { type: "text", text: "旅客", marks: [shared] },
        { type: "text", text: "点头", marks: [shared, { type: "bold" }] },
        { type: "flagToken", attrs: { tokenId: "flag", targetId: "book", title: "旧钥匙" }, marks: [shared] },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "落雪。", marks: [routes("cold", "warm")] },
        { type: "text", text: "风停。" },
        { type: "text", text: "灯亮。", marks: [shared] },
        { type: "text", text: "再见。", marks: [routes("cold")] },
        { type: "text", text: "天亮。", marks: [mark("cold")] },
      ],
    },
  ]);
  try {
    expect(names()).toEqual(["灯火长明、雪夜归途", "灯火长明、雪夜归途", "雪夜归途"]);
    expect(labels().map((el) => el.classList.contains("is-line"))).toEqual([true, false, false]);
    expect(editor.view.dom.querySelector("[data-story-route] .route-label")).toBeNull();
    expect(editor.view.dom.textContent).not.toContain("灯火长明");
    expect(editor.getJSON()).toEqual(before);
    editor.commands.selectAll();
    const copied = editor.view.serializeForClipboard(editor.state.selection.content());
    expect(copied.dom.innerHTML).not.toContain("data-route-label");
    expect(copied.dom.innerHTML).toContain("data-story-scope");
    expect(copied.text).not.toContain("灯火长明");
  } finally {
    editor.destroy();
  }
});

it("tracks scope edits, removal and undo without changing text positions", () => {
  const { editor, names } = setup([
    { type: "paragraph", content: [{ type: "text", text: "🌨她递上姜汤。" }] },
  ]);
  try {
    expect(names()).toEqual([]);
    editor.commands.setTextSelection({ from: 3, to: 6 });
    applyScope(editor, true, { kind: "node", id: "ask", optionId: "yes" });
    expect(names()).toEqual(["收留"]);
    applyScope(editor, true, "");
    expect(names()).toEqual(["通用"]);
    applyScope(editor, true, "?");
    expect(names()).toEqual(["待确定"]);
    applyScope(editor, true, "removed");
    expect(names()).toEqual(["路线已移除"]);
    expect(editor.state.selection).toMatchObject({ from: 3, to: 6 });
    applyScope(editor, true);
    expect(names()).toEqual([]);
    editor.commands.setTextSelection({ from: 7, to: 8 });
    applyScope(editor, true, "cold");
    expect(names()).toEqual(["雪夜归途"]);
    editor.commands.undo();
    expect(names()).toEqual([]);
    expect(editor.getText()).toBe("🌨她递上姜汤。");
  } finally {
    editor.destroy();
  }
});

it("shows a scoped block once and distinguishes unavailable events and options", () => {
  const { editor, labels, names } = setup([
    { type: "image", attrs: { src: "img.png", storyScope: { kind: "event", id: "light" } } },
    { type: "horizontalRule", attrs: { storyScope: { kind: "event", id: "light" } } },
    { type: "horizontalRule", attrs: { storyScope: { kind: "event", id: "missing" } } },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "旅客离开", marks: [mark({ kind: "node", id: "ask", optionId: "missing" })] },
      ],
    },
  ]);
  try {
    expect(names()).toEqual(["跟随 · 点灯", "跟随 · 事件已移除", "选项已移除"]);
    expect(labels().map((el) => el.dataset.typeColor)).toEqual(["violet", "amber", "amber"]);
  } finally {
    editor.destroy();
  }
});
