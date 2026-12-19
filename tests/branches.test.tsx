// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { atRoute, BodyRoute, StoryRoute } from "../src/components/RouteScope";
import { PreviewRoutes } from "../src/components/PreviewRoutes";
import Branches from "../src/components/Branches";
import { layout, withoutNode, emptyStory, dependencies, type Story } from "../src/lib/branches";
import { blank, type Board, timelineApi } from "../src/lib/timeline";
import { storyTime } from "../src/lib/storyTime";
import { invoke, type ProjectDocument } from "../src/lib/project-api";
vi.mock("../src/lib/project-api", () => ({ invoke: vi.fn() }));
function fixture(): Board {
  return {
    clocks: [{ id: "main", name: "故事时间", mode: "day" }],
    events: [
      {
        ...blank("main"),
        id: "storm",
        title: "暴风雪来临",
        start: "3",
        sources: [{ documentId: "doc", sourceRevision: "1", excerpt: "起风了", role: "primary" }],
      },
    ],
    revision: "rev",
    selected: "",
    views: [],
    pending: [],
    direct: false,
    branches: {
      ...emptyStory,
      groups: [
        { id: "inn", name: "旅店" },
        { id: "village", name: "村庄" },
      ],
      nodes: [
        {
          id: "choice",
          groupId: "inn",
          title: "是否收留旅客",
          kind: "choice",
          options: [
            { id: "stay", label: "收留" },
            { id: "leave", label: "拒绝" },
          ],
        },
        { id: "snow", groupId: "inn", kind: "event", eventId: "storm", title: "暴风雪" },
        {
          id: "end",
          groupId: "village",
          title: "灯火长明",
          kind: "ending",
          condition: { kind: "choice", nodeId: "choice", optionId: "stay" },
        },
      ],
      links: [{ from: "choice", to: "snow", optionId: "stay" }],
      routes: [
        { id: "a", name: "留宿", choices: { choice: "stay" } },
        { id: "b", name: "谢绝", choices: { choice: "leave" } },
      ],
    },
  };
}
const props = {
  projectId: "p",
  active: true,
  board: fixture(),
  docs: [{ id: "doc", content: "起风了", title: "第一章" } as ProjectDocument],
  locate: vi.fn(),
  openEvent: vi.fn(),
  ready: () => true,
  saved: vi.fn(),
  close: vi.fn(),
};
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal("requestAnimationFrame", (cb: Function) => setTimeout(cb, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { choices = {} } = args!.request as any;
    const result = choices.choice === "stay" ? "reached" : "blocked";
    return {
      board: props.board,
      run: {
        status: { choice: "reached", snow: result, end: result },
        reasons: {},
        order: ["choice"],
        choices,
        events: {},
        unanswered: 0,
      },
    };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("separates chapter routes and distinct local scopes in the read-only inspector", () => {
  const mark = { type: "storyRoute", attrs: { routeId: "b" } };
  const content = JSON.stringify({
    type: "doc",
    attrs: { routeId: "a" },
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "下山", marks: [mark] },
          { type: "text", text: "的灯", marks: [mark, { type: "bold" }] },
        ],
      },
      { type: "image", attrs: { storyScope: { kind: "common" } } },
    ],
  });
  const { rerender } = render(<PreviewRoutes projectId="p" board={fixture()} content={content} />);
  const panel = screen.getByRole("region", { name: "剧情路线" });
  expect(panel.textContent).toBe("剧情路线整篇留宿局部谢绝通用");
  expect(panel.querySelector("button,select,input")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  rerender(<PreviewRoutes projectId="p" board={fixture()} content="普通正文" />);
  expect(panel.textContent).toBe("剧情路线整篇通用");
  rerender(<PreviewRoutes projectId="p" board={{ ...fixture(), branches: emptyStory }} content="普通正文" />);
  expect(screen.queryByRole("region", { name: "剧情路线" })).toBeNull();
});

it("shows applicable routes separately from conditions and ignores stale results on project switches", async () => {
  const content = JSON.stringify({ type: "doc", attrs: { storyScope: { kind: "event", id: "storm" } } });
  let resolve!: (data: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const board = fixture();
  const { rerender } = render(<PreviewRoutes projectId="p" board={board} content={content} />);
  expect(invoke).toHaveBeenCalledWith("preview_route", {
    projectId: "p",
    request: { matchScope: { kind: "event", id: "storm" } },
  });
  vi.mocked(invoke).mockResolvedValueOnce({ revision: "rev", matched: ["a"], uncertain: ["b"] });
  rerender(<PreviewRoutes projectId="q" board={board} content={content} />);
  expect(await screen.findByText("留宿")).toBeTruthy();
  expect(screen.getByText("跟随 · 暴风雪来临")).toBeTruthy();
  await act(async () => resolve({ revision: "rev", matched: ["b"], uncertain: [] }));
  expect(screen.getByText("谢绝 · 待确定")).toBeTruthy();
  expect(screen.queryByText("谢绝")).toBeNull();
  vi.mocked(invoke).mockResolvedValueOnce({ revision: "rev", matched: ["a"], uncertain: [] });
  rerender(<PreviewRoutes projectId="q" board={{ ...board, revision: "new" }} content={content} />);
  expect(await screen.findByText("暂时无法核对路线")).toBeTruthy();
  expect(screen.queryByText("留宿")).toBeNull();
});

it("keeps a chapter condition visible even when no saved route matches it", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ revision: "rev", matched: [], uncertain: [] });
  const content = JSON.stringify({
    type: "doc",
    attrs: { storyScope: { kind: "node", id: "choice", optionId: "stay" } },
  });
  render(<PreviewRoutes projectId="p" board={fixture()} content={content} />);
  expect(await screen.findByText("暂无已保存的路线符合条件")).toBeTruthy();
  expect(screen.getByText("条件 · 收留")).toBeTruthy();
  expect(screen.queryByText("通用")).toBeNull();
});

it("keeps unresolved, missing, and multiple saved routes distinct in preview", () => {
  const page = (attrs: object) => (
    <PreviewRoutes projectId="p" board={fixture()} content={JSON.stringify({ type: "doc", attrs })} />
  );
  const { rerender } = render(page({ routeId: "?" }));
  expect(screen.getByText("待确定")).toBeTruthy();
  rerender(page({ storyScope: { kind: "routes", ids: ["a", "b", "gone"] } }));
  expect(screen.getByText("留宿")).toBeTruthy();
  expect(screen.getByText("谢绝")).toBeTruthy();
  expect(screen.getByText("路线已移除")).toBeTruthy();
  rerender(page({ storyScope: { kind: "event", id: "gone" } }));
  expect(screen.getByText("跟随 · 事件已移除")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it("loads the graph layout with the dialog and confines scrolling to the side panels", () => {
  render(<Branches {...props} />);
  const dialog = screen.getByRole("dialog");
  const style = (selector: string) => getComputedStyle(dialog.querySelector(selector)!);
  expect(getComputedStyle(dialog).overflow).toBe("hidden");
  expect(style(".br-work").display).toBe("grid");
  expect(style(".br-stage").overflow).toBe("clip");
  expect(style(".br-plane").position).toBe("absolute");
  for (const selector of ["nav", "aside"]) expect(style(selector).overflow).toBe("auto");
});

function canvasFixture() {
  const view = render(<Branches {...props} />);
  const stage = view.container.querySelector<HTMLElement>(".br-stage")!;
  const plane = view.container.querySelector<HTMLElement>(".br-plane")!;
  Object.defineProperties(stage, { clientWidth: { value: 640 }, clientHeight: { value: 500 } });
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 60, 640, 500));
  const readView = () => {
    const [x, y, zoom] = plane.style.transform.match(/-?[\d.]+(?:e[+-]?\d+)?/g)!.map(Number);
    return { x, y, zoom };
  };
  const wheel = (deltaY: number, target: Element = stage, extra: WheelEventInit = {}) => {
    const e = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY,
      clientX: 390,
      clientY: 235,
      ...extra,
    });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  fireEvent.click(screen.getByTitle("适应画布"));
  return { ...view, readView, wheel };
}
it("keeps the cursor anchored through burst zoom, cancels native scroll and ignores side panels", () => {
  const { readView, wheel } = canvasFixture();
  const before = readView();
  const node = screen.getByTitle("是否收留旅客");
  act(() => {
    expect(wheel(-100, node)).toBe(true);
    expect(wheel(-100, node)).toBe(true);
  });
  const after = readView();
  expect(after.zoom).toBeCloseTo(before.zoom * 1.21);
  expect((270 - after.x) / after.zoom).toBeCloseTo((270 - before.x) / before.zoom);
  expect((175 - after.y) / after.zoom).toBeCloseTo((175 - before.y) / before.zoom);
  act(() => {
    expect(wheel(100, document.querySelector("aside")!)).toBe(false);
    wheel(0, node, { deltaX: 50 });
  });
  expect(readView()).toEqual(after);
  act(() => {
    wheel(200);
  });
  expect(readView().zoom).toBeCloseTo(before.zoom);
  expect(readView().x).toBeCloseTo(before.x);
  expect(readView().y).toBeCloseTo(before.y);
});
it("keeps a node visible at extreme zoom, detaches while closed and restores the same camera", () => {
  const { readView, wheel, rerender } = canvasFixture();
  act(() => {
    for (let i = 0; i < 10; i++) wheel(-1, undefined, { deltaMode: 2, clientX: 120, clientY: 60 });
  });
  const zoomed = readView();
  expect(zoomed.zoom).toBe(2);
  expect(zoomed.x + 95 * zoomed.zoom).toBeLessThan(640);
  expect(zoomed.y + 42 * zoomed.zoom).toBeLessThan(500);
  rerender(<Branches {...props} active={false} />);
  expect(wheel(100)).toBe(false);
  rerender(<Branches {...props} />);
  expect(readView()).toEqual(zoomed);
  act(() => {
    for (let i = 0; i < 15; i++) wheel(20, undefined, { deltaMode: 1 });
  });
  expect(readView().zoom).toBe(0.16);
  fireEvent.click(screen.getByTitle("适应画布"));
  expect(readView().zoom).toBe(1);
});
it("lays out forks and merges by longest path and keeps manually placed nodes", () => {
  const s = fixture().branches!;
  const nodes = [...s.nodes, { ...s.nodes[1], id: "key", x: 10, y: 80 }];
  const links = [
    ...s.links,
    { from: "choice", to: "key" },
    { from: "snow", to: "end" },
    { from: "key", to: "end" },
  ];
  const pos = layout(nodes, links, false);
  expect(pos.get("key")).toEqual({ x: 10, y: 80 });
  expect(pos.get("choice")!.y).toBeLessThan(pos.get("snow")!.y);
  expect(pos.get("snow")!.y).toBeLessThan(pos.get("end")!.y);
  expect(dependencies(s, nodes[2])).toEqual([nodes[0]]);
  const after = withoutNode(s, nodes[0]);
  expect(after.links).toEqual([]);
  expect(after.routes[0].choices).toEqual({});
  expect(s.routes[0].choices.choice).toBe("stay");
});
it("preserves view and decisions on the round trip to a shared original", async () => {
  const { rerender } = render(<Branches {...props} />);
  fireEvent.click(screen.getByText("路线预演"));
  fireEvent.change(screen.getByLabelText("切换路线"), { target: { value: "a" } });
  await waitFor(() =>
    expect(document.querySelector(".br-event")?.getAttribute("data-status")).toBe("reached"),
  );
  fireEvent.click(screen.getByTitle("暴风雪来临"));
  fireEvent.click(screen.getByText(/定位原文/));
  expect(props.locate).toHaveBeenCalledWith("doc", "起风了");
  rerender(<Branches {...props} active={false} />);
  rerender(<Branches {...props} docs={[{ ...props.docs[0], content: "起风了，窗户被吹开了。" }]} />);
  expect(screen.getByText(/窗户被吹开了/)).toBeTruthy();
  expect((screen.getByLabelText("切换路线") as HTMLSelectElement).value).toBe("a");
  fireEvent.click(within(document.querySelector("aside")!).getByRole("button", { name: "拒绝" }));
  await waitFor(() =>
    expect(document.querySelector(".br-event")?.getAttribute("data-status")).toBe("blocked"),
  );
  expect(invoke).toHaveBeenLastCalledWith("preview_route", {
    projectId: "p",
    request: { routeId: undefined, choices: { choice: "leave" } },
  });
});
it("uses the projected timeline order at an ending and clears the old facts while switching", async () => {
  const board = fixture();
  const fact = { id: "key", subject: "host", kind: "attribute" as const, name: "钥匙" };
  board.events[0].changes = [{ ...fact, value: "已交还" }];
  board.events.push({
    ...blank("main"),
    id: "arrival",
    title: "旅客抵达",
    start: "1",
    changes: [{ ...fact, value: "已取得" }],
  });
  board.lineOrder = { main: ["arrival", "storm"] };
  vi.mocked(invoke).mockResolvedValue({
    board,
    run: {
      status: { end: "reached", choice: "reached" },
      order: ["choice", "end"],
      choices: {},
      events: {},
      unanswered: 0,
      reasons: {},
    },
  });
  render(<Branches {...props} board={board} />);
  fireEvent.click(screen.getByText("路线预演"));
  fireEvent.click(await screen.findByText("灯火长明"));
  expect(await screen.findByText(/钥匙.*已交还/)).toBeTruthy();
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.change(screen.getByLabelText("切换路线"), { target: { value: "b" } });
  expect(screen.queryByText(/钥匙.*已交还/)).toBeNull();
  expect(screen.queryByText("添加节点")).toBeNull();
});
it("creates an event and a linked node in one versioned write", async () => {
  const save = vi.spyOn(timelineApi, "save").mockResolvedValue(props.board);
  render(<Branches {...props} />);
  fireEvent.click(screen.getByTitle("是否收留旅客"));
  fireEvent.click(screen.getByText("添加后续节点"));
  fireEvent.click(screen.getByText("快速新建"));
  fireEvent.change(screen.getByPlaceholderText("输入名称"), { target: { value: "旅客递来钥匙" } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const [project, rev, action] = save.mock.calls[0];
  const graph = action.story as Story;
  expect([project, rev, action.type]).toEqual(["p", "rev", "branches"]);
  expect(graph.nodes.at(-1)).toMatchObject({ kind: "event", title: "旅客递来钥匙", id: action.newEventNode });
  expect(graph.links.at(-1)).toEqual({ from: "choice", to: action.newEventNode, optionId: "stay" });
});
it("keeps the form when another client writes during editing", () => {
  const { rerender } = render(<Branches {...props} />);
  fireEvent.click(screen.getByText("添加节点"));
  fireEvent.click(screen.getByText("快速新建"));
  fireEvent.change(screen.getByPlaceholderText("输入名称"), { target: { value: "未完成的构思" } });
  rerender(<Branches {...props} board={{ ...props.board, revision: "changed" }} />);
  fireEvent.click(screen.getByText("保存"));
  expect(screen.getByRole("alert").textContent).toContain("已保留");
  expect(screen.getByDisplayValue("未完成的构思")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});
it("keeps a Unicode local route above chapter scope, with undo and no text change", () => {
  const editor = new Editor({ extensions: [StarterKit, StoryRoute], content: "<p>🌨旅客来了</p>" });
  const { unmount } = render(<BodyRoute board={fixture()} editor={editor} />);
  fireEvent.change(screen.getByLabelText("整篇剧情路线"), { target: { value: "a" } });
  editor.commands.setTextSelection({ from: 3, to: 5 });
  fireEvent.change(screen.getByLabelText("局部剧情路线"), { target: { value: "b" } });
  expect(atRoute(editor, 1)).toBe("a");
  expect(atRoute(editor, 3)).toBe("b");
  expect(atRoute(editor, 5)).toBe("a");
  expect(editor.getText()).toBe("🌨旅客来了");
  unmount();
  editor.commands.undo();
  expect(atRoute(editor, 3)).not.toBe("b");
  editor.destroy();
});
it("keeps excluded markers editable, superseding earlier time without inheriting from other routes", () => {
  const body = (id: string, routeId: string, eventId?: string) => ({
    id,
    title: id,
    content: JSON.stringify({
      type: "doc",
      attrs: { routeId },
      content: [
        {
          type: "paragraph",
          content: eventId
            ? [{ type: "timeAnchor", attrs: { stamp: { id, timelineId: "main", mode: "day", eventId } } }]
            : [],
        },
      ],
    }),
  });
  const docs = [body("a", "a", "storm"), body("b", "b", "storm"), body("c", "", "key"), body("d", "")];
  const result = storyTime(docs, { ...fixture(), projectedRoute: "a", excludedEvents: ["key"] });
  const inherited = result.get("d")?.initial.get("main");
  expect(inherited?.previous?.docId).toBe("a");
  expect(inherited?.point).toBe(result.get("c")?.points[0]);
  expect(inherited?.point.warning).toBe("当前路线不经过此事件");

  const projected = {
    ...fixture(), projectedRoute: "", excludedEvents: ["key"], uncertainEvents: ["key"],
    anchorTimes: { key: { main: { title: "收下钥匙", varies: false, conflict: false,
      slot: { timelineId: "main", start: "2", end: "", at: "00:10", duration: "" } } } },
  };
  const atKey = () => storyTime(docs, projected).get("d")?.initial.get("main")?.point;
  expect(atKey()?.label).toBe("第 2 天 · 00:10 · 收下钥匙 · 进行中");
  expect(atKey()?.warning).toBeUndefined();
  projected.anchorTimes.key.main.varies = true;
  expect(atKey()?.label).toBe("时间因路线而异");
  expect(atKey()?.warning).toBe("时间因路线而异");
});
