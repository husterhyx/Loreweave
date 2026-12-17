// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEffect, useMemo, useState } from "react";
import { cleanup, fireEvent, render, screen, within, waitFor, act } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TimeAnchor } from "../src/components/TimeAnchor";
import { TimeChip, TimePanel, useStoryTime } from "../src/components/StoryTime";
import { timelineApi, blank, type Board } from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";
import { parseTime, storyTime, timesAt, type Stamp } from "../src/lib/storyTime";
const board: Board = {
  views: [],
  events: [{ ...blank("a"), id: "event", start: "5", title: "归家" }],
  selected: "",
  revision: "v",
  direct: false,
  pending: [],
  clocks: [
    { id: "a", mode: "day", name: "旅店" },
    { id: "b", mode: "day", name: "故乡" },
  ],
};
const status = vi.fn();
let editor: Editor;
function Fixture({ previous }: { previous?: ProjectDocument }) {
  const [content, update] = useState(() => JSON.stringify(editor.getJSON()));
  const docs = useMemo(
    () =>
      [
        ...(previous ? [previous] : []),
        { id: "d", title: "正文", content, kind: "body" },
      ] as ProjectDocument[],
    [content, previous],
  );
  const m = useStoryTime({
    projectId: "p",
    activeId: "d",
    docs,
    status,
    navigate: vi.fn(),
    backup: vi.fn(),
    prepare: async () => {},
  });
  useEffect(() => {
    m.attach(editor);
    editor.on("update", () => update(JSON.stringify(editor.getJSON())));
  }, []);
  return (
    <>
      <TimeChip model={m} />
      <TimePanel model={m} />
      {m.dialog}
    </>
  );
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  editor = new Editor({ extensions: [StarterKit, TimeAnchor], content: "<p>风铃响起。</p>" });
});
afterEach(() => {
  cleanup();
  editor.destroy();
  vi.restoreAllMocks();
});
async function start() {
  render(<Fixture />);
  await waitFor(() => expect(screen.getByText("插入时间").matches(":disabled")).toBe(false));
  fireEvent.click(screen.getByText("插入时间"));
  return within(screen.getByRole("dialog"));
}
const value = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const parsed = () => parseTime(JSON.stringify(editor.getJSON()));
it("sets two clocks, switches primary view and ends just one clock", async () => {
  const form = await start();
  value(form.getByPlaceholderText(/填写天数/), "60");
  fireEvent.click(form.getByText(/同时指定/));
  value(form.getAllByPlaceholderText(/填写天数/)[1], "1");
  fireEvent.click(form.getByText("插入时间"));
  expect(parsed().marks).toHaveLength(2);
  expect(screen.getByText("+1")).toBeTruthy();
  const cards = () =>
    Array.from(document.querySelectorAll<HTMLElement>(".story-line")).map((line) => [
      line.querySelector("strong")?.textContent,
      line.dataset.primary,
    ]);
  expect(cards()).toEqual([
    ["旅店", "true"],
    ["故乡", "false"],
  ]);
  const before = editor.state.doc;
  fireEvent.click(screen.getByText("设为主显示"));
  expect(cards()).toEqual([
    ["故乡", "true"],
    ["旅店", "false"],
  ]);
  expect(editor.state.doc).toBe(before);
  act(() => {
    editor.commands.setTextSelection(6);
  });
  fireEvent.click(screen.getByText(/结束「旅店」/));
  fireEvent.click(screen.getByText("结束范围"));
  expect(parsed().marks[2].stamp.endOf).toBe(parsed().marks[0].stamp.id);
  expect(screen.queryByText("+1")).toBeNull();
  expect(screen.getByText(/结束「故乡」/)).toBeTruthy();
  value(screen.getByLabelText("跨章继承"), "independent");
  expect(parsed().mode).toBe("independent");
});
it("turns selections into paired event ranges, rejects invalid times, and deletes both markers", async () => {
  act(() => {
    editor.commands.setTextSelection({ from: 2, to: 5 });
  });
  const form = await start();
  value(form.getByPlaceholderText(/填写天数/), "1.5");
  fireEvent.click(form.getByText("插入时间"));
  expect(form.getByRole("alert").textContent).toMatch(/有效/);
  fireEvent.click(form.getByText("已有事件"));
  value(form.getByLabelText("关联事件"), "event");
  fireEvent.click(form.getByText("插入时间"));
  const marks = parsed().marks;
  expect(marks.map((m) => m.pos)).toEqual([2, 6]);
  expect(marks[0].stamp.eventId).toBe("event");
  expect(marks[1].stamp.endOf).toBe(marks[0].stamp.id);
  fireEvent.click(screen.getAllByText("编辑")[0]);
  fireEvent.click(screen.getByText("移除节点"));
  fireEvent.click(screen.getByText("确认移除"));
  expect(parsed().marks).toHaveLength(0);
  expect(editor.getText()).toBe("风铃响起。");
});

it("searches existing events only on the chosen clock and skips discarded events", async () => {
  vi.mocked(timelineApi.load).mockResolvedValue({
    ...board,
    events: [
      ...Array.from({ length: 70 }, (_, i) => ({ ...blank("a"), id: "e" + i, title: "出海" + i })),
      { ...blank("b"), id: "other", title: "归家的另一条线" },
      { ...blank("a"), id: "old", title: "归家旧版", progress: "discarded" },
      ...board.events,
    ],
  });
  const form = await start();
  fireEvent.click(form.getByText("已有事件"));
  const field = form.getByLabelText("关联事件");
  value(field, "归家");
  expect(form.getByRole("listbox").children).toHaveLength(1);
  fireEvent.click(form.getByText("归家"));
  fireEvent.click(form.getByText("插入时间"));
  expect(parsed().marks[0].stamp.eventId).toBe("event");
});

it("uses the saved ID when creating an event at the cursor", async () => {
  const save = vi.spyOn(timelineApi, "save").mockResolvedValue({ ...board, selected: "event" });
  const form = await start();
  fireEvent.click(form.getByText("新建事件"));
  value(form.getByLabelText("事件名称"), "归家");
  value(form.getByPlaceholderText(/填写天数/), "5");
  fireEvent.click(form.getByText("创建事件并插入"));
  await waitFor(() => expect(parsed().marks[0]?.stamp.eventId).toBe("event"));
  expect(save).toHaveBeenCalledWith(
    "p",
    "v",
    expect.objectContaining({
      type: "save",
      event: expect.objectContaining({ start: "5", title: "归家", timelineId: "a" }),
    }),
  );
});

it("can end a restored clock inherited from another chapter at the caret without changing other clocks", async () => {
  const stamps: Stamp[] = [
    { id: "a60", timelineId: "a", name: "旅店", mode: "day", value: "60", detail: "21:30" },
    { id: "b1", timelineId: "b", name: "故乡", mode: "day", value: "1", detail: "06:00", inline: true },
    { id: "b4", timelineId: "b", name: "故乡", mode: "day", value: "4", paired: true },
    { id: "b-end", timelineId: "b", name: "故乡", mode: "day", value: "", endOf: "b4" },
  ];
  const previous = {
    id: "one",
    title: "两岸的灯",
    kind: "body",
    content: JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: stamps.map((stamp) => ({ type: "timeAnchor", attrs: { stamp } })) },
      ],
    }),
  } as ProjectDocument;
  editor.commands.setTextSelection(3);
  const { container } = render(<Fixture previous={previous} />);
  await waitFor(() => expect(screen.getByText("插入时间").matches(":disabled")).toBe(false));
  expect(screen.getAllByText(/继承自「两岸的灯」/)).toHaveLength(2);
  fireEvent.click(screen.getByText(/结束「故乡」/));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/未指定/)).toBeTruthy();
  fireEvent.click(dialog.getByText("结束范围"));
  expect(parsed().marks).toEqual([
    expect.objectContaining({
      pos: 3,
      stamp: expect.objectContaining({ endOf: "b1", timelineId: "b", inline: true }),
    }),
  ]);
  expect(editor.getText()).toBe("风铃响起。");
  expect(container.querySelectorAll(".story-line")).toHaveLength(1);
  expect(screen.getByText(/结束「旅店」/)).toBeTruthy();
  const reloaded = storyTime(
    [
      previous,
      { id: "d", title: "正文", content: JSON.stringify(editor.getJSON()) },
      { id: "next", title: "后文", content: "" },
    ],
    board,
  );
  expect(timesAt(reloaded.get("d"), 3).get("b")?.point.stamp.id).toBe("b1");
  expect([...timesAt(reloaded.get("d"), 4).keys()]).toEqual(["a"]);
  expect([...timesAt(reloaded.get("next"), 1).keys()]).toEqual(["a"]);
  expect(reloaded.get("d")?.points[0].warning).toBeUndefined();
  act(() => {
    editor.commands.undo();
  });
  expect(screen.getByText(/结束「故乡」/)).toBeTruthy();
  act(() => {
    editor.commands.redo();
  });
  expect(screen.queryByText(/结束「故乡」/)).toBeNull();
});

it("updates another clock only when selected for the same event", async () => {
  const shared = {
    ...board,
    events: [
      {
        ...board.events[0],
        schedules: [
          { timelineId: "a", start: "5", end: "", duration: "" },
          { timelineId: "b", start: "2", end: "", duration: "" },
        ],
      },
    ],
  };
  vi.mocked(timelineApi.load).mockResolvedValueOnce(shared);
  const form = await start();
  fireEvent.click(form.getByText("已有事件"));
  value(form.getByLabelText("关联事件"), "event");
  const linked = form.getByLabelText(/同时更新「故乡」/) as HTMLInputElement;
  expect(linked.checked).toBe(false);
  fireEvent.click(linked);
  fireEvent.click(form.getByText("插入时间"));
  const marks = parsed().marks.map((m) => m.stamp);
  expect(marks.map((s) => s.timelineId)).toEqual(["a", "b"]);
  expect(marks.map((s) => s.eventId)).toEqual(["event", "event"]);
  expect(marks[1].value).toContain("第 2 天");
});
