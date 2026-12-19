// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, fireEvent, screen, cleanup, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { readingExtensions } from "../src/components/RichEditor";
import { applyScope, openPassage, PassageTools } from "../src/components/PassageTools";
import ReadingRoom from "../src/components/ReadingRoom";
import "../src/styles/branches.css";
import * as flags from "../src/lib/flagPlans";
import * as reading from "../src/lib/reading";
import { timelineApi, type Board } from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

const options = [
  { id: "yes", label: "收留" },
  { id: "no", label: "婉拒" },
];
const board = {
  revision: "v",
  events: [],
  clocks: [],
  branches: {
    nodes: [{ id: "ask", groupId: "g", kind: "choice", title: "门外的客人", options }],
    groups: [{ id: "g", name: "旅店" }],
    links: [],
    routes: [
      { id: "warm", name: "灯火长明", choices: { ask: "yes" } },
      { id: "cold", name: "雪夜归途", choices: { ask: "no" } },
    ],
    overrides: [],
  },
} as unknown as Board;
const page = (id: string, text: string) => ({
  id,
  title: "正文" + id,
  prior: false,
  text,
  content: JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  }),
});
const docs = [page("a", "两声敲门"), page("b", "暴风雪来临")] as unknown as ProjectDocument[];
function projected(answer?: string): reading.ReadingResult {
  const choices: Record<string, string> = answer ? { ask: answer } : {};
  return {
    board,
    run: {
      choices,
      order: ["ask"],
      events: {},
      reasons: {},
      status: { ask: "reached" },
      unanswered: answer ? 0 : 1,
    },
    reading: {
      matches: [],
      warnings: [],
      pages: answer
        ? [page("a", answer === "yes" ? "递上姜汤" : "借灯下山"), page("b", "暴风雪来临")]
        : [page("a", "两声敲门")],
      trail: answer ? [{ nodeId: "ask", optionId: answer }] : [],
      prompt: answer ? undefined : { documentId: "a", nodeId: "ask", title: "门外的客人", options },
    },
  };
}
const props = {
  board,
  docs,
  bodies: docs,
  activeId: "a",
  projectId: "inn",
  autoPage: true,
  styleClass: "",
  sources: new Map<string, string>(),
  close: vi.fn(),
  edit: vi.fn(),
  saved: vi.fn(),
  full: vi.fn(),
  structure: vi.fn(),
};
it("shows a shared time without counting a possible outcome as an established event", async () => {
  const projection = projected();
  projection.board = {
    ...board,
    clocks: [{ id: "t", name: "旅店", mode: "day" }],
    uncertainEvents: ["guest"],
    anchorTimes: {
      guest: {
        t: { title: "收留旅客", slot: { timelineId: "t", start: "1" }, varies: false, conflict: false },
      },
    },
  } as Board;
  projection.reading.pages[0].content = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "timeAnchor",
            attrs: {
              stamp: {
                id: "mark",
                timelineId: "t",
                eventId: "guest",
                phase: "during",
                name: "旅店",
                value: "1",
                mode: "day",
              },
            },
          },
          { type: "text", text: "两声敲门" },
        ],
      },
    ],
  });
  vi.spyOn(reading, "readRoute").mockResolvedValue(projection);
  render(<ReadingRoom {...props} />);
  fireEvent.click(await screen.findByText("试读信息"));
  await screen.findByText(/旅店 · 第 1 天/);
  expect(screen.getByText("已读事件 · 0")).toBeTruthy();
  expect(screen.getByText(/1 个事件需等路线/)).toBeTruthy();
});
it("ignores late projections and searches only visible content", async () => {
  let finish!: (r: reading.ReadingResult) => void;
  vi.spyOn(reading, "readRoute")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(projected("no"));
  render(<ReadingRoom {...props} />);
  fireEvent.change(screen.getByLabelText("预览范围"), { target: { value: "cold" } });
  await screen.findByText("借灯下山");
  await act(async () => {
    finish(projected("yes"));
  });
  expect(screen.queryByText("递上姜汤")).toBeNull();
  const query = screen.getByLabelText("搜索可读正文");
  fireEvent.change(query, { target: { value: "姜汤" } });
  expect(screen.getByText("未找到相关正文")).toBeTruthy();
  fireEvent.change(query, { target: { value: "暴风雪" } });
  fireEvent.click(screen.getByText("正文b"));
  await screen.findByRole("heading", { name: "正文b" });
});
it("saves only the decisions to the original story on explicit request", async () => {
  const projection = projected("no");
  projection.board = { ...board, revision: "temporary", branches: undefined };
  vi.spyOn(reading, "readRoute").mockResolvedValue(projection);
  const save = vi.spyOn(timelineApi, "save").mockResolvedValue(board);
  reading.saveProgress("inn", { page: "b", scroll: 0, trail: projection.reading.trail });
  render(<ReadingRoom {...props} resumeTrial />);
  fireEvent.click(await screen.findByText("保存为命名路线"));
  expect(save).not.toHaveBeenCalled();
  const name = screen.getByLabelText("新路线名称");
  fireEvent.change(name, { target: { value: "灯火长明" } });
  fireEvent.click(screen.getByText("保存路线"));
  expect(screen.getByText(/路线名称已经存在/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: "雪夜验收" } });
  fireEvent.click(screen.getByText("保存路线"));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith("inn", "v", {
      type: "branches",
      story: {
        ...board.branches,
        routes: [
          ...board.branches!.routes,
          { id: expect.any(String), name: "雪夜验收", choices: { ask: "no" } },
        ],
      },
    }),
  );
  expect(board.branches?.routes).toHaveLength(2);
});
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("applies scope to the exact selection, leaving the rest of the chapter intact", () => {
  const editor = new Editor({ extensions: readingExtensions(), content: "<p>她递上姜汤，又关上门。</p>" });
  try {
    applyScope(editor, false, "cold");
    editor.commands.setTextSelection({ from: 2, to: 6 });
    applyScope(editor, true, { kind: "node", id: "ask", optionId: "yes" });
    const doc = editor.getJSON();
    expect(doc.attrs?.routeId).toBe("cold");
    const parts = doc.content![0].content!;
    expect(parts[1].text).toBe("递上姜汤");
    expect(parts[1].marks?.[0].attrs?.storyScope).toEqual({ kind: "node", id: "ask", optionId: "yes" });
    expect(parts[0].marks).toBeUndefined();
    applyScope(editor, true, "");
    expect(editor.state.doc.nodeAt(2)?.marks[0].attrs.routeId).toBe("");
    applyScope(editor, true);
    expect(editor.getJSON().content![0].content).toEqual([{ type: "text", text: "她递上姜汤，又关上门。" }]);
    expect(editor.getJSON().attrs?.routeId).toBe("cold");
  } finally {
    editor.destroy();
  }
});
it("edits an existing cue without dropping its local mark or changing the source text", async () => {
  const editor = new Editor({
    extensions: readingExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "storyCue",
              attrs: { kind: "point", id: "pin", label: "门口" },
              marks: [{ type: "storyRoute", attrs: { routeId: "warm" } }],
            },
            { type: "text", text: "回房" },
          ],
        },
      ],
    },
  });
  try {
    render(<PassageTools editor={editor} docs={docs} activeId="a" board={board} openBranches={() => {}} />);
    const pin = editor.view.dom.querySelector("[data-story-cue]")!;
    openPassage(editor, "change", editor.view.posAtDOM(pin, 0));
    const input = await screen.findByDisplayValue("门口");
    fireEvent.change(input, { target: { value: "门后" } });
    fireEvent.click(screen.getByText("保存修改"));
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ label: "门后", id: "pin" });
    expect(editor.state.doc.nodeAt(1)?.marks[0].attrs.routeId).toBe("warm");
    expect(editor.getText()).toBe("回房");
  } finally {
    editor.destroy();
  }
});
it("reads a projection, rewinds, changes the answer and keeps just one project-local resume point", async () => {
  const read = vi
    .spyOn(reading, "readRoute")
    .mockImplementation(async (_, route, trial) =>
      projected(trial ? trial.trail[0]?.optionId : route === "warm" ? "yes" : "no"),
    );
  const { unmount } = render(<ReadingRoom {...props} />);
  await screen.findByText("递上姜汤");
  expect(reading.resume("inn")).toBeUndefined();
  fireEvent.change(screen.getByLabelText("预览范围"), { target: { value: "cold" } });
  await screen.findByText("借灯下山");
  expect(screen.queryByText("递上姜汤")).toBeNull();
  fireEvent.click(screen.getByText("互动试读"));
  fireEvent.click(screen.getByText("从头试读"));
  await screen.findByText("两声敲门");
  expect(screen.queryByText("暴风雪来临")).toBeNull();
  fireEvent.click(screen.getByText("收留"));
  await screen.findByText("递上姜汤");
  fireEvent.click(screen.getByText("上一个选择"));
  await screen.findByText("两声敲门");
  fireEvent.click(screen.getByText("婉拒"));
  await screen.findByText("借灯下山");
  fireEvent.click(screen.getByText("下一篇"));
  await screen.findByText("暴风雪来临");
  fireEvent.click(screen.getByText("试读信息"));
  expect(screen.getByText("已作选择 · 1")).toBeTruthy();
  expect(reading.resume("inn")).toMatchObject({ page: "b", trail: [{ nodeId: "ask", optionId: "no" }] });
  expect(reading.resume("other")).toBeUndefined();
  unmount();
  render(<ReadingRoom {...props} resumeTrial />);
  await screen.findByText("暴风雪来临");
  expect(read.mock.calls.at(-1)?.[2]?.trail[0].optionId).toBe("no");
});
it("resumes at the earliest affected choice and ignores damaged progress", async () => {
  localStorage.setItem(reading.progressKey("inn"), "{bad");
  expect(reading.resume("inn")).toBeUndefined();
  reading.saveProgress("inn", { page: "b", scroll: 500, trail: [{ nodeId: "ask", optionId: "deleted" }] });
  vi.spyOn(reading, "readRoute").mockResolvedValue(projected());
  render(<ReadingRoom {...props} resumeTrial />);
  await screen.findByText(/正文或选择已经变化/);
  await waitFor(() => expect(reading.resume("inn")).toMatchObject({ page: "a", trail: [] }));
});

it.each([false, true])("keeps route labels and Flag cards out of the reader and checks only read markers (resumeTrial=%s)", async (resumeTrial) => {
  const projection = projected("yes");
  projection.reading.pages = ["before", "a", "b"].map((id) => ({
    ...page(id, "敲门"),
    prior: id === "before",
    content: JSON.stringify({
      type: "doc",
      content: [{type: "paragraph",content: [
        {type: "text",text: "敲门", marks: [{ type: "storyRoute", attrs: { routeId: "warm" } }]},
        {type: "flagToken",attrs: {tokenId:id,targetId:"key",phase:"setup",title:"钥匙"}}
      ]}],
    }),
  }));
  const check = vi.spyOn(flags,"flagReport").mockResolvedValue({
    incomplete:true,
    reports:{key:{status:"incomplete",pending:1,deferred:0,resolved:0,items:[]}},
  });
  vi.spyOn(reading, "readRoute").mockResolvedValue(projection);
  if (resumeTrial) reading.saveProgress("inn", { page: "a", scroll: 0, trail: projection.reading.trail });
  const {container} = render(<ReadingRoom {...props} resumeTrial={resumeTrial} />);
  await waitFor(() => expect(container.querySelector(".is-preview [data-flag-token]")).toBeTruthy());
  const passage = container.querySelector('[data-story-route="warm"]')!;
  expect(passage.textContent).toBe("敲门");
  expect(getComputedStyle(passage).borderBottomStyle).not.toBe("dashed");
  expect(container.querySelector("[data-route-label]")).toBeNull();
  fireEvent.mouseMove(container.querySelector("[data-flag-token]")!);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.click(await screen.findByText("试读信息"));
  await screen.findByText("已读伏笔 · 1");
  expect(check).toHaveBeenLastCalledWith("inn",expect.objectContaining({
    prefix:[expect.objectContaining({tokenId:"a",documentId:"a"})],
  }));
});
