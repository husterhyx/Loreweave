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
it("keeps the named route's date and knowledge when opening a node, until a choice is edited", async () => {
  const board = fixture();
  const choices = { choice: "stay" };
  board.branches!.routes.push({id:"late", name:"延迟留宿", choices});
  board.branches!.overrides = [{routeId:"late", eventId:"storm", timelineId:"main", start:"8"}];
  const notice = { ...blank("main"), id:"notice", title:"告知去向", start:"5", changes:[
    {id:"key", kind:"knowledge" as const, subject:"guest", target:"clue", value:"知情"},
  ]};
  board.events.push(notice);
  const docs = [...props.docs, {id:"guest", title:"旅人"}, {id:"clue", title:"钥匙去向"}] as ProjectDocument[];
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { routeId, choices } = args!.request as any;
    const late = routeId === "late";
    const storm = {...board.events[0], start: late ? "8" : "3"};
    return {
      board: {...board, events: late ? [notice, storm] : [storm, notice]},
      run: {status: {choice:"reached", snow:"reached"}, order:["choice","snow"], choices,
        events:{storm:"reached"}, unanswered:0, reasons:{}},
    };
  });
  const view = (routeId?: string) => <Branches {...props} board={board} docs={docs} seed={{nodeId:"snow", routeId, choices}} />;
  const {rerender} = render(view("late"));
  expect(await screen.findByText(/旅人.*知情.*钥匙去向/)).toBeTruthy();
  expect((screen.getByLabelText("切换路线") as HTMLSelectElement).value).toBe("late");
  expect(invoke).toHaveBeenLastCalledWith("preview_route", {projectId:"p",request:{routeId:"late",choices}});
  expect(screen.getByText("本路线有独立时间")).toBeTruthy();
  expect(screen.getByText(/^8\s*· 1 处原文/)).toBeTruthy();
  rerender(view("a"));
  expect(await screen.findByText(/^3\s*· 1 处原文/)).toBeTruthy();
  expect(screen.queryByText(/旅人.*知情/)).toBeNull();
  expect(screen.getByText("此时暂无动态资料。")).toBeTruthy();
  rerender(view("late"));
  await screen.findByText("本路线有独立时间");
  fireEvent.click(within(document.querySelector("aside")!).getByRole("button", {name:"拒绝"}));
  expect((screen.getByLabelText("切换路线") as HTMLSelectElement).value).toBe("");
  expect(invoke).toHaveBeenLastCalledWith("preview_route", {projectId:"p",request:{routeId:undefined,choices:{choice:"leave"}}});
  rerender(view());
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("preview_route", {projectId:"p",request:{routeId:undefined,choices}}));
});
it("uses refreshed named choices for projecting facts and preserves subsequent temporary edits", async () => {
  const seed = {nodeId:"snow", routeId:"late", choices:{choice:"stay"}};
  function version(revision:string, choice:string) {
    const b = fixture();
    b.revision = revision;
    b.branches!.routes.push({id:"late",name:"延迟留宿",choices:{choice}});
    b.branches!.overrides = [{routeId:"late",eventId:"storm",timelineId:"main",start:"8"}];
    return b;
  }
  let board = version("r1", "stay");
  const docs = [...props.docs, {id:"guest", title:"旅人"}, {id:"key",title:"钥匙去向"}] as ProjectDocument[];
  const page = () => <Branches {...props} board={board} docs={docs} seed={seed} />;
  const choiceButton = (label:string) => within(document.querySelector("aside")!).getByRole("button", {name:label});
  const route = () => (screen.getByLabelText("切换路线") as HTMLSelectElement).value;
  const requests: {revision:string; routeId?:string; choice:string}[] = [];
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const {routeId, choices} = args!.request as any;
    const saved = board.branches!.routes.find(r => r.id === routeId)?.choices;
    const effective = {...saved, ...choices};
    requests.push({revision:board.revision, routeId, choice:effective.choice});
    const reached = effective.choice === "stay";
    const storm = {...board.events[0], start:routeId ? "8" : "3"};
    const notice = {...blank("main"), id:"tell", title:"告知去向",start:"5",changes:[
      {id:"clue",kind:"knowledge",subject:"guest",target:"key",value:"知情"},
    ]};
    return {board:{...board, events:!reached ? [notice] : routeId ? [notice,storm] : [storm,notice]},
      run:{status:{choice:"reached",snow:reached?"reached":"blocked"}, reasons:{}, events:{},
        order:["choice"],choices:effective,unanswered:0}};
  });
  const {rerender} = render(page());
  await screen.findByText(/旅人.*知情.*钥匙去向/);
  board = version("r2","leave");
  rerender(page());
  await waitFor(() => expect(requests.at(-1)).toEqual({revision:"r2",routeId:"late",choice:"leave"}));
  expect(requests.filter(r => r.revision === "r2")).toHaveLength(1);
  expect(route()).toBe("late");
  expect(choiceButton("拒绝").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText(/旅人.*知情/)).toBeNull();
  expect(screen.queryByText("本路线有独立时间")).toBeNull();
  expect(document.querySelector(".br-event")?.getAttribute("data-status")).toBe("blocked");
  fireEvent.click(choiceButton("收留"));
  expect(route()).toBe("");
  board = version("r3","leave");
  rerender(page());
  await waitFor(() => expect(requests.at(-1)).toEqual({revision:"r3",routeId:undefined,choice:"stay"}));
  expect(route()).toBe("");
  expect(choiceButton("收留").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText(/旅人.*知情/)).toBeNull();
});
it("drops a removed named route and ignores its late preview until another route is chosen", async () => {
  const seed = {nodeId:"snow",routeId:"a",choices:{choice:"stay"}};
  const initial = fixture();
  const updated = fixture();
  updated.revision = "updated";
  updated.branches!.routes = updated.branches!.routes.filter(r => r.id !== "a");
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({board:initial, run:{choices:seed.choices, status:{snow:"reached"}, reasons:{}}});
  }));
  const page = (board:Board) => <Branches {...props} board={board} seed={seed} />;
  const {rerender} = render(page(initial));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  rerender(page(updated));
  const select = screen.getByLabelText("切换路线") as HTMLSelectElement;
  expect(select.selectedOptions[0].textContent).toContain("原路线已移除");
  await act(async () => { finish(); });
  expect(invoke).toHaveBeenCalledOnce();
  expect(screen.queryByText(/^3\s*· 1 处原文/)).toBeNull();
  expect((screen.getByText("另存路线") as HTMLButtonElement).disabled).toBe(true);
  vi.mocked(invoke).mockResolvedValueOnce({board:{...updated,events:[]},
    run:{status:{choice:"reached",snow:"blocked"}, reasons:{},order:["choice"],choices:{choice:"leave"}}});
  fireEvent.change(select, {target:{value:"b"}});
  await screen.findByText(/本路线无可用时间/);
  expect(invoke).toHaveBeenLastCalledWith("preview_route", {projectId:"p",request:{routeId:"b",choices:{choice:"leave"}}});
});
function timePreview() {
  const seed = {nodeId:"snow", routeId:"a", choices:{choice:"stay"}};
  let board = fixture();
  board.clocks.push({id:"second", name:"第二条", mode:"day"});
  board.events[0].schedules = ["main", "second"].map((timelineId, i) =>
    ({timelineId, start:i ? "5" : "3", end:"", duration:""}));
  board.events.push({...blank("main"), id:"other", title:"无关事件", start:"6"});
  board.branches!.overrides = [{routeId:"a",eventId:"storm",timelineId:"main",start:"8",at:"09:30"}];
  const page = () => <Branches {...props} board={board} seed={seed} />;
  const run = {status:{choice:"reached",snow:"reached"}, reasons:{}, order:["choice","snow"],
    choices:seed.choices, events:{storm:"reached"}, unanswered:0};
  vi.mocked(invoke).mockImplementation(async () => ({board, run}));
  const save = vi.spyOn(timelineApi, "save").mockImplementation(async (_project, _revision, action) => {
    board = {...board, revision:board.revision+"s", branches:action.story as Story};
    return board;
  });
  const {rerender} = render(page());
  function update(revision:string, change?:(b:Board) => void) {
    board = {...structuredClone(board), revision};
    change?.(board);
    rerender(page());
  }
  const start = () => screen.getByLabelText("开始") as HTMLInputElement;
  const apply = () => screen.getByText("仅应用于此路线") as HTMLButtonElement;
  async function typeDay(day:string) {
    const details = (await screen.findByText("本路线有独立时间")).closest("details")!;
    details.open = true;
    fireEvent.change(start(), {target:{value:day}});
    return details;
  }
  return {update, start, apply, typeDay, save, projection:() => ({board, run})};
}
it("keeps the open time draft through equivalent and unrelated refreshes and saves on the latest board", async () => {
  const {update, start, apply, typeDay, save} = timePreview();
  const details = await typeDay("12");
  const field = start();
  fireEvent.change(screen.getByLabelText("时刻"), {target:{value:"11:20"}});
  fireEvent.change(screen.getByLabelText("结束（可选）"), {target:{value:"14"}});
  update("rev");
  await screen.findByText("本路线有独立时间");
  expect(start().value).toBe("12");
  update("r2", b => {
    b.events[1].title = "另一事件更名";
    b.branches!.overrides.push({routeId:"b",eventId:"storm",timelineId:"main",start:"16"});
  });
  await waitFor(() => expect(apply().disabled).toBe(false));
  expect(start()).toBe(field);
  expect(details.open).toBe(true);
  expect(start().value).toBe("12");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(apply());
  await waitFor(() => expect(props.saved).toHaveBeenCalledOnce());
  const [, revision, action] = save.mock.calls[0];
  expect(revision).toBe("r2");
  expect((action.story as Story).overrides).toEqual([
    {routeId:"b",eventId:"storm",timelineId:"main",start:"16"},
    {routeId:"a",eventId:"storm",timelineId:"main",start:"12",at:"11:20",end:"14"},
  ]);
  update("r3", b => { b.branches!.overrides[1].start = "13"; });
  await waitFor(() => expect(start().value).toBe("13"));
  expect(screen.queryByRole("alert")).toBeNull();
});
it("preserves time fields during a pending preview and requires review before replacing a concurrent change", async () => {
  const {update, start, apply, typeDay, save, projection} = timePreview();
  const details = await typeDay("12");
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(projection()); }));
  update("r2", b => { b.branches!.overrides[0].start = "10"; });
  expect(start().value).toBe("12");
  expect(details.open).toBe(true);
  expect(apply().disabled).toBe(true);
  await act(async () => { finish(); });
  expect(screen.getByRole("alert").textContent).toContain("10");
  expect((screen.getByText("恢复共享") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(apply());
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保留我的修改"));
  expect(apply().disabled).toBe(false);
  expect(start().value).toBe("12");
  expect(save).not.toHaveBeenCalled();
  update("r3", b => { b.branches!.overrides = []; });
  fireEvent.click(await screen.findByText("采用最新时间"));
  expect(start().value).toBe("3");
  expect(save).not.toHaveBeenCalled();
});
it("keeps each timeline's draft separate when the shared schedule changes", async () => {
  const {update, start, typeDay, apply, save} = timePreview();
  const details = await typeDay("12");
  const line = details.querySelector("select")!;
  fireEvent.change(line, {target:{value:"second"}});
  expect(start().value).toBe("5");
  fireEvent.change(start(), {target:{value:"7"}});
  update("r2", b => { b.events[0].schedules![1].start = "6"; });
  expect((await screen.findByRole("alert")).textContent).toContain("6");
  expect(start().value).toBe("7");
  fireEvent.change(line, {target:{value:"main"}});
  expect(start().value).toBe("12");
  expect(apply().disabled).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(line, {target:{value:"second"}});
  fireEvent.click(screen.getByText("保留我的修改"));
  save.mockRejectedValueOnce(new Error("保存冲突"));
  fireEvent.click(apply());
  await screen.findByText(/保存冲突/);
  expect(start().value).toBe("7");
  update("r3");
  await waitFor(() => expect(apply().disabled).toBe(false));
  expect(screen.getByText(/保存冲突/)).toBeTruthy();
});
it("keeps a draft with its route when switching, and never applies it to a replacement schedule", async () => {
  const {update, start, typeDay, apply, save} = timePreview();
  await typeDay("12");
  const route = screen.getByLabelText("切换路线");
  fireEvent.change(route, {target:{value:"b"}});
  await screen.findByText("调整本路线时间");
  expect(start().value).toBe("3");
  fireEvent.change(route, {target:{value:"a"}});
  await waitFor(() => expect(apply().disabled).toBe(false));
  expect(start().value).toBe("12");
  update("r2", b => {
    b.branches!.overrides = [];
    b.events[0].schedules!.shift();
  });
  expect((await screen.findByRole("alert")).textContent).toContain("移除");
  expect(start().value).toBe("12");
  expect(apply().disabled).toBe(true);
  fireEvent.click(apply());
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("路线时间线"), {target:{value:"second"}});
  expect(start().value).toBe("5");
});
it("clears a version warning only after the matching preview succeeds", async () => {
  const seed = {nodeId:"snow", routeId:"a", choices:{choice:"stay"}};
  const latest = {...fixture(), revision:"r2"};
  latest.branches!.routes[0].choices = {choice:"leave"};
  vi.mocked(invoke).mockResolvedValue({board:{...latest,events:[]},run:{
    status:{choice:"reached",snow:"blocked"},reasons:{},order:["choice"],events:{},choices:{choice:"leave"}}});
  const {rerender} = render(<Branches {...props} seed={seed} />);
  await screen.findByText(/资料已有更新/);
  rerender(<Branches {...props} board={latest} seed={seed} />);
  await screen.findByText(/本路线无可用时间/);
  expect(screen.queryByText(/资料已有更新/)).toBeNull();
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
