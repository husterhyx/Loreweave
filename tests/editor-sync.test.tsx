// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import RichEditor from "../src/components/RichEditor";
import { SettingHistoryDialog } from "../src/components/SettingCard";
import { useStoryTime } from "../src/components/StoryTime";
import { blank, timelineApi, type Board } from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
afterEach(cleanup);
const content = (text: string) =>
  JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
function editorProps(): ComponentProps<typeof RichEditor> {
  return {
    documentId: "document",
    content: content("旧内容"),
    preview: false,
    spacing: "standard",
    textScale: "standard",
    font: "default",
    referenceTargets: [],
    linkTargets: [],
    flagPreviewTargets: [],
    flagInsertRequest: null,
    onFlagInserted: vi.fn(),
    imageInsertRequest: null,
    onImageInserted: vi.fn(),
    onImageFiles: async () => [],
    onImageUrls: async () => [],
    flagFocusRequest: null,
    onFlagFocused: vi.fn(),
    searchFocusRequest: null,
    onSearchFocused: vi.fn(),
    outlineFocusRequest: null,
    onOutlineFocused: vi.fn(),
    onOutlineActive: vi.fn(),
    onRemoveFlagSetupAndPayoffs: () => null,
    onNavigate: vi.fn(),
    onChange: vi.fn(),
  };
}
it("applies incoming cloud content to the open document without generating a local edit", async () => {
  const props = editorProps();
  const { onChange } = props;
  const view = render(<RichEditor {...props} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("旧内容"));
  view.rerender(<RichEditor {...props} content={content("云端新内容")} />);
  await waitFor(() => expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容"));
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(
    <RichEditor
      {...props}
      content={JSON.stringify({
        content: [{ content: [{ text: "云端新内容", type: "text" }], type: "paragraph" }],
        type: "doc",
      })}
    />,
  );
  expect(view.container.querySelector(".tiptap")?.textContent).toContain("云端新内容");
  expect(onChange).not.toHaveBeenCalled();
});

function mockDialogs() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

it("switches story order within each timeline while preserving the search and original history", () => {
  mockDialogs();
  const groups = ["旅店", "故乡"].map((id) => ({
    id,
    clock: { id, name: id, mode: "day" as const },
    when: id + " · 第 7 天",
    events: [6, 5, 4, 3, 2, 1].map((day) => ({
      ...blank(id),
      id: id + day,
      start: String(day),
      title: id + (day % 2 ? "点灯" : "出海") + day,
    })),
  }));
  const history = { groups, total: 12, when: "第 7 天", recent: [] };
  render(<SettingHistoryDialog history={history} name="阿禾" close={vi.fn()} />);
  const titles = () =>
    screen.getAllByRole("list").map((list) => Array.from(list.querySelectorAll("b"), (b) => b.textContent));
  expect(screen.getByRole("button", { name: "倒序", pressed: true })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("关闭此前经历"));
  const search = screen.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "点灯" } });
  const descending = [
    ["旅店点灯5", "旅店点灯3", "旅店点灯1"],
    ["故乡点灯5", "故乡点灯3", "故乡点灯1"],
  ];
  expect(titles()).toEqual(descending);
  fireEvent.click(screen.getByRole("button", { name: "正序" }));
  expect(search.value).toBe("点灯");
  expect(titles()).toEqual(descending.map((titles) => [...titles].reverse()));
  fireEvent.change(search, { target: { value: "" } });
  expect(titles().map((group) => group[0])).toEqual(["旅店点灯1", "故乡点灯1"]);
  expect(groups[0].events[0].start).toBe("6");
  fireEvent.click(screen.getByRole("button", { name: "倒序" }));
  expect(titles().map((group) => group[0])).toEqual(["旅店出海6", "故乡出海6"]);
});

it("previews three prior events and opens the clicked occurrence's complete history only on Alt-click", async () => {
  mockDialogs();
  const board: Board = {
    selected: "",
    revision: "r",
    clocks: [{ id: "a", name: "旅店", mode: "day" }],
    views: [],
    pending: [],
    direct: false,
    events: Array.from({ length: 13 }, (_, i) => ({
      ...blank("a"),
      id: "e" + i,
      participantIds: ["pilot"],
      start: String(i + 1),
      title: i === 12 ? "后续情节" : "经历 " + (i + 1),
    })),
  };
  const load = vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  const props = editorProps();
  props.referenceTargets = [
    {
      id: "pilot",
      title: "阿禾",
      preview: "守灯人",
      aliases: [{ name: "小禾", auto: true }],
      card: { name: "阿禾", type: "人物", color: "teal", aliases: "小禾", summary: "守灯人", attributes: [] },
    },
  ];
  props.content = JSON.stringify({
    type: "doc",
    content: ["13", "3"].map((day, i) => ({
      type: "paragraph",
      content: [
        {
          type: "timeAnchor",
          attrs: { stamp: { id: day, timelineId: "a", name: "旅店", mode: "day", value: day } },
        },
        {
          type: "text",
          text: i ? "小禾" : "阿禾",
          marks: [{ type: "documentReference", attrs: { targetId: "pilot" } }],
        },
      ],
    })),
  });
  const docs = [
    { id: props.documentId, kind: "body", title: "故事", content: props.content },
  ] as ProjectDocument[];
  const status = vi.fn();
  function Fixture({ preview = false }: { preview?: boolean }) {
    const story = useStoryTime({
      projectId: "p",
      activeId: props.documentId,
      docs,
      status,
      backup: vi.fn(),
      navigate: vi.fn(),
      prepare: async () => {},
    });
    return <RichEditor {...props} preview={preview} story={story} />;
  }
  try {
    const view = render(<Fixture />);
    const first = await screen.findByText("阿禾");
    const second = screen.getByText("小禾");
    fireEvent.mouseMove(first);
    const preview = screen.getByRole("tooltip");
    expect(preview.textContent).toContain("此前经历 · 共 12 条");
    expect(preview.textContent).toContain("通用资料");
    expect(preview.textContent).toContain("Alt");
    expect(preview.querySelectorAll(".story-recent")).toHaveLength(3);
    expect(preview.querySelector("button")).toBeNull();
    expect(preview.textContent).not.toContain("后续情节");
    expect(fireEvent.mouseDown(second, { altKey: true, button: 0 })).toBe(false);
    fireEvent.click(second, { altKey: true });
    const early = screen.getByRole("dialog", { name: "阿禾的此前经历" });
    expect(early.textContent).toContain("旅店 · 第 3 天");
    expect(within(early).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("关闭此前经历"));
    fireEvent.click(first, { altKey: true });
    const full = screen.getByRole("dialog");
    expect(within(full).getAllByRole("listitem")).toHaveLength(12);
    expect(full.textContent).not.toContain("后续情节");
    fireEvent.change(screen.getByLabelText("搜索此前经历"), { target: { value: "第4天" } });
    expect(within(full).getAllByRole("listitem")).toHaveLength(1);
    expect(full.textContent).toContain("经历 4");
    fireEvent(full, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onNavigate).not.toHaveBeenCalled();
    expect(fireEvent.contextMenu(first)).toBe(true);
    fireEvent.click(first);
    expect(props.onNavigate).toHaveBeenCalledWith("pilot");
    view.rerender(<Fixture preview />);
    fireEvent.click(first, { altKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onChange).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    load.mockRestore();
  }
});
