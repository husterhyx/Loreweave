// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { cleanup, fireEvent, render, renderHook, screen, within, waitFor, act } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TimeAnchor } from "../src/components/TimeAnchor";
import { StoryRoute } from "../src/components/RouteScope";
import { StoryCue } from "../src/components/PassageTools";
import { SceneBoundary } from "../src/components/SceneBoundary";
import { ScenePanel } from "../src/components/ScenePanel";
import { TimeChip, TimePanel, useStoryTime } from "../src/components/StoryTime";
import { timelineApi, blank, type Board } from "../src/lib/timeline";
import * as branches from "../src/lib/branches";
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
function Fixture({ previous, scene = false }: { previous?: ProjectDocument; scene?: boolean }) {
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
      {scene && (
        <ScenePanel story={m} docs={docs} doc={docs[docs.length - 1]} preview={false} threads={[]}
          open={vi.fn()} event={vi.fn()} review={vi.fn()} ask={vi.fn()} link={vi.fn()} />
      )}
      <button onClick={() => m.openAnchor("shared")}>打开行内锚点</button>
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
it("keeps the paragraph's own time at both sides of leading Shift+Enter breaks", async () => {
  const paragraph = (value: string, text: string) => ({ type: "paragraph", content: [
    {type: "timeAnchor", attrs: {stamp: {id: value, name:"旅店", timelineId:"a", mode:"day", value}}},
    {type: "text", text},
  ] });
  editor.commands.setContent({type:"doc", content:[paragraph("7","记者在港口。"), paragraph("3","旅人走向码头。")]});
  const start = editor.state.doc.firstChild!.nodeSize + 1;
  editor.commands.setTextSelection(start);
  editor.commands.setHardBreak();
  editor.commands.setHardBreak();
  expect(editor.state.doc.nodeAt(start)?.type.name).toBe("hardBreak");
  editor.commands.setTextSelection(2);
  const { container } = render(<Fixture />);
  const time = () => container.querySelector(".story-chip")?.textContent;
  await waitFor(() => expect(time()).toContain("第 7 天"));
  for (const pos of [start, start+1, start+2, start+3]) {
    act(() => { editor.commands.setTextSelection(pos); });
    await waitFor(() => expect(time()).toContain("第 3 天"));
  }
});

it.each(["point", "choice", "text"])("only looks past a paragraph's opening landing point (%s)", async (kind) => {
  const anchor = (value: string) => ({ type: "timeAnchor", attrs: { stamp: {
    id: value, timelineId: "a", name: "旅店", mode: "day", value,
  } } });
  const point = { type: "storyCue", attrs: { id: "door", kind: "point", label: "门口" } };
  const prefix = kind === "text" ? [{ type: "text", text: "此前" }, point]
    : kind === "choice" ? [{ type: "storyCue", attrs: { id: "ask", kind, nodeId: "go" } }] : [point];
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute, SceneBoundary, StoryCue],
    content: { type: "doc", content: [
      { type: "paragraph", content: [anchor("1")] },
      { type: "paragraph", attrs: { sceneBoundary: { id: "s", title: "抵达", stage: "draft" } },
        content: [...prefix, anchor("2"), { type: "text", text: "进门" }] },
    ] },
  });
  const { container } = render(<Fixture scene />);
  const time = () => container.querySelector(".story-chip strong")?.textContent;
  const expected = kind === "point" ? "第 2 天" : "第 1 天";
  const start = editor.state.doc.firstChild!.nodeSize + 1;
  act(() => { editor.commands.setTextSelection(start + (kind === "text" ? 2 : 0)); });
  fireEvent.click(await screen.findByText("本场资料"));
  await waitFor(() => expect(time()).toBe(expected));
  expect(screen.getByText("开场 · " + expected)).toBeTruthy();
  expect(screen.getByText(kind === "point" ? "编辑开场时间" : "指定开场时间")).toBeTruthy();
  act(() => { editor.commands.setTextSelection(parsed().marks[1].pos + 1); });
  await waitFor(() => expect(time()).toBe("第 2 天"));
});

it.each([false, true])("uses a followed event's own anchors without choosing a route (different dates %s)", async (varies) => {
  const routes = ["north", "south"].map(id => ({ id, name: id, choices: {} }));
  const base = { ...board, branches: { ...branches.emptyStory, routes } };
  vi.mocked(timelineApi.load).mockResolvedValue(base);
  const preview = vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: {
      ...base, events: [], excludedEvents: ["event"], uncertainEvents: ["event"],
      anchorTimes: { event: { a: { title: "归家", varies, conflict: false,
        slot: { timelineId: "a", start: "2", at: "00:10", end: "", duration: "" } } } },
    },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  const paragraph = (text: string, phase?: string) => ({ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: phase ?? "previous", timelineId: "a", mode: "day",
      name: "旅店", inline: true, ...(phase ? { eventId: "event", phase, value: "旧时间" } : { value: "1", detail: "23:55" }) } } },
    { type: "text", text },
  ] });
  const previous = { id: "p1", kind: "body", title: "前章", content: JSON.stringify({
    type: "doc", content: [paragraph("敲门")],
  }) } as ProjectDocument;
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute],
    content: { type: "doc", attrs: { storyScope: { kind: "event", id: "event" } }, content: [
      paragraph("推门", "during"), { type: "paragraph", content: [{ type: "text", text: "进屋" }] },
      paragraph("坐下", "after"),
    ] },
  });
  const { container } = render(<Fixture previous={previous} />);
  const check = async (phase: string) => {
    const expected = varies ? "时间因路线而异" : "第 2 天 · 00:10 · 归家 · " + phase;
    await waitFor(() => expect(container.querySelector(".story-chip strong")?.textContent).toBe(expected));
    expect(container.querySelector(".story-line b")?.textContent).toBe(expected);
    expect(container.querySelector(".story-line .story-source")?.textContent).toContain("定位开始节点");
  };
  await check("进行中");
  const end = parsed().marks[1].pos;
  for (const pos of [end - 2, end, end + 2, 2]) {
    act(() => { editor.commands.setTextSelection(pos); });
    await check(pos >= end ? "发生后" : "进行中");
  }
  expect(preview.mock.calls.map(([, id]) => id)).toEqual([""]);
});

function postalRoutes() {
  const routes = ["send", "keep"].map((id) => ({ id, name: id, choices: {} }));
  const branched: Board = {
    ...board,
    branches: { ...branches.emptyStory, routes },
    clocks: [{ id: "a", name: "旅店", mode: "free" }],
    events: [{ ...blank("a"), id: "post", title: "蓝筒收信", start: "23:59" }],
  };
  vi.mocked(timelineApi.load).mockResolvedValue(branched);
  vi.spyOn(branches, "previewRoute").mockImplementation(async (_, route) => ({
    board: route === "keep" ? { ...branched, events: [], excludedEvents: ["post"] } : branched,
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  }));
  return (value: string) => ({
    type: "timeAnchor", attrs: { stamp: { id: value, timelineId: "a", mode: "free", value,
      eventId: value === "23:59" ? "post" : undefined } },
  });
}
it("separates choice scenes, common exceptions and the next common chapter", async () => {
  const anchor = postalRoutes();
  const option = (optionId: string) => ({ kind: "node", id: "decision", optionId });
  const scene = (id: string, time: string) => ({
    type: "paragraph",
    attrs: { sceneBoundary: { id, title: id, stage: "draft", storyScope: option(id) } },
    content: [anchor(time), { type: "text", text: "选择" + id },
      { type: "text", text: "窗外", marks: [{ type: "storyRoute", attrs: { routeId: "" } }] },
      { type: "text", text: "继续" }],
  });
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute, SceneBoundary],
    content: { type: "doc", content: [
      { type: "paragraph", content: [anchor("23:55")] }, scene("send", "00:10"), scene("keep", "00:30"),
      { type: "paragraph", attrs: { sceneBoundary: { end: true } }, content: [
        { type: "text", text: "同一选择", marks: [{ type: "storyRoute", attrs: { storyScope: option("send") } }] },
      ] },
    ] },
  });
  const docs = [editor.getJSON(), { type: "doc", content: [{ type: "paragraph" }] }]
    .map((body, i) => ({ id: String(i), title: "章节" + i, content: JSON.stringify(body), kind: "body" }) as ProjectDocument);
  function Panel({ activeId }: { activeId: string }) {
    const m = useStoryTime({ projectId: "p", activeId, docs, status, navigate: vi.fn(), backup: vi.fn(), prepare: async () => {} });
    useLayoutEffect(() => { if (activeId === "0") m.attach(editor); }, [m.attach, activeId]);
    return <><TimeChip model={m} /><TimePanel model={m} /></>;
  }
  const { container, rerender } = render(<Panel activeId="0" />);
  const check = async (time: string) => {
    await waitFor(() => expect(container.querySelector(".story-chip strong")?.textContent).toBe(time));
    expect(container.querySelector(".story-line b")?.textContent).toBe(time);
  };
  const positions = new Map<string, number>();
  editor.state.doc.descendants((node, pos) => { if (node.isText) positions.set(node.text!, pos + 1); });
  for (const [text, time] of [["选择send", "00:10"], ["选择keep", "00:30"], ["窗外", "23:55"],
    ["继续", "00:30"], ["同一选择", "00:10"]]) {
    act(() => { editor.commands.setTextSelection(positions.get(text)!); });
    await check(time);
  }
  rerender(<Panel activeId="1" />);
  await check("23:55");
  expect(container.querySelector(".story-line .story-source")?.textContent).toContain("继承自「章节0」");
});

it.each([false, true])("resumes the scene route in a different chapter route (hidden clock %s)", async (hidden) => {
  const anchor = postalRoutes();
  const previous = { id: "p1", kind: "body", title: "寄出回信", content: JSON.stringify({
    type: "doc", attrs: { routeId: "send" },
    content: [{ type: "paragraph", content: [anchor("23:59")] }],
  }) } as ProjectDocument;
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute, SceneBoundary],
    content: { type: "doc", attrs: { routeId: "keep" }, content: [
      { type: "paragraph", content: [...(hidden ? [anchor("00:12")] : []), { type: "text", text: "留信" }] },
      { type: "paragraph", attrs: { sceneBoundary: {
        id: "s", title: "寄信", stage: "draft", storyScope: { kind: "routes", ids: ["send"] },
      } }, content: [{ type: "text", text: "他走过邮筒。" }] },
    ] },
  });
  const { container } = render(<Fixture scene previous={previous} />);
  const time = () => container.querySelector(".story-chip")?.textContent;
  await waitFor(() => expect(time()).toContain(hidden ? "00:12" : "未指定时间"));
  act(() => { editor.commands.setTextSelection(editor.state.doc.content.size - 2); });
  fireEvent.click(await screen.findByText("本场资料"));
  await waitFor(() => expect(time()).toContain("23:59 · 蓝筒收信"));
  expect(await screen.findByText(/开场 · 23:59 · 蓝筒收信/)).toBeTruthy();
  expect(screen.getByText("指定开场时间")).toBeTruthy();
  expect(container.querySelector(".story-panel")?.textContent).toContain("继承自「寄出回信」");
  act(() => { editor.commands.setTextSelection(2); });
  await waitFor(() => expect(time()).toContain(hidden ? "00:12" : "未指定时间"));
});
it.each([
  ["00:12", "23:16", "00:12"],
  ["", "23:17", "23:17"],
  ["", "23:16", "时间因路线而异"],
  ["", "", "时间待确定"],
])("resolves shared opening %s with route clocks 23:17 and %s as %s", async (own, keep, expected) => {
  const anchor = postalRoutes();
  const scene = (id: string, ids: string[], value: string) => {
    const start = anchor(value);
    start.attrs.stamp.id = id;
    return {
      type: "paragraph",
      attrs: { sceneBoundary: { id, title: id, stage: "draft", storyScope: { kind: "routes", ids } } },
      content: [...(value ? [start] : []), { type: "text", text: "夜色渐深。" }],
    };
  };
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute, SceneBoundary],
    content: { type: "doc", content: [
      { type: "paragraph", content: keep ? [anchor("23:58")] : [] },
      scene("mail", ["send"], "23:17"),
      scene("fire", ["keep"], keep),
      scene("shared", ["keep", "send"], own),
    ] },
  });
  editor.commands.setTextSelection(editor.state.doc.content.size - 2);
  const { container } = render(<Fixture scene />);
  fireEvent.click(await screen.findByText("本场资料"));
  await waitFor(() => expect(container.querySelector(".story-line b")?.textContent).toBe(expected));
  expect(container.querySelector(".story-chip strong")?.textContent).toBe(expected);
  expect(screen.getByText("开场 · " + expected)).toBeTruthy();
  if (own) {
    expect(container.querySelector(".story-line .story-end")?.textContent).toContain("按各路线恢复");
    fireEvent.click(screen.getByText("编辑开场时间"));
    expect(within(await screen.findByRole("dialog")).getByDisplayValue("00:12")).toBeTruthy();
  } else {
    expect(container.querySelector(".story-line .story-end")).toBeNull();
    expect(container.querySelector(".story-line .story-source")).toBeNull();
    expect(screen.getByText("指定开场时间")).toBeTruthy();
  }
});
it("keeps the scene opening on its own route while the caret follows inline exceptions", async () => {
  const anchor = postalRoutes();
  editor.destroy();
  editor = new Editor({
    extensions: [StarterKit, TimeAnchor, StoryRoute, SceneBoundary],
    content: { type: "doc", content: [
      { type: "paragraph", content: [anchor("23:58")] },
      { type: "paragraph", attrs: { sceneBoundary: { id: "post", title: "寄信", stage: "draft",
        storyScope: { kind: "routes", ids: ["send"] } } },
        content: [anchor("23:59"), { type: "text", text: "他把信投入蓝色邮筒。" },
          { type: "text", text: "炉里还留着火。", marks: [{ type: "storyRoute", attrs: { routeId: "keep" } }] }] },
    ] },
  });
  editor.commands.setTextSelection(6);
  const { container } = render(<Fixture scene />);
  fireEvent.click(await screen.findByText("本场资料"));
  await waitFor(() => expect(container.querySelector(".story-chip")?.textContent).toContain("23:59"));
  expect(await screen.findByText(/开场 · 23:59 · 蓝筒收信/)).toBeTruthy();
  act(() => { editor.commands.setTextSelection(editor.state.doc.content.size - 3); });
  await waitFor(() => expect(container.querySelector(".story-chip")?.textContent).toContain("23:58"));
  expect(screen.getByText(/开场 · 23:59 · 蓝筒收信/)).toBeTruthy();
  expect(screen.getByText("编辑开场时间")).toBeTruthy();
  for (const wrap of ["toggleBlockquote", "toggleBulletList"] as const) {
    act(() => { editor.commands[wrap](); });
    await waitFor(() => expect(screen.getByText(/开场 · 23:59 · 蓝筒收信/)).toBeTruthy());
    expect(screen.getByText("编辑开场时间")).toBeTruthy();
  }
  fireEvent.click(screen.getByText("编辑开场时间"));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(screen.queryByText("指定开场时间")).toBeNull();
});
it("shows only the previous time on the current route in both the toolbar and sidebar", async () => {
  const routes = ["stay", "buy", "rush"].map((id) => ({ id, name: id, choices: {} }));
  vi.mocked(timelineApi.load).mockResolvedValue({ ...board, branches: { ...branches.emptyStory, routes } });
  const preview = vi.spyOn(branches, "previewRoute").mockImplementation(async (_, route) => ({
    board: route === "stay" ? { ...board, events: [], excludedEvents: ["event"] } : board,
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  }));
  const chapter = (id: string, attrs: object, event = false) => ({
    id, title: id, kind: "body",
    content: JSON.stringify({ type: "doc", attrs, content: [{ type: "paragraph", content: event
      ? [{ type: "timeAnchor", attrs: { stamp: { id, timelineId: "a", mode: "day", name: "旅店",
        eventId: "event", phase: "before", value: "旧时间" } } }]
      : [{ type: "text", text: "这一夜" }] }] }),
  }) as ProjectDocument;
  const docs = [
    chapter("栈桥", { storyScope: { kind: "routes", ids: ["buy", "rush"] } }, true),
    chapter("候船室", { routeId: "stay" }),
    chapter("甲板", { routeId: "buy" }),
    chapter("共用", {}),
  ];
  function Panel({ activeId }: { activeId: string }) {
    const m = useStoryTime({
      projectId: "p", activeId, docs, status, navigate: vi.fn(), backup: vi.fn(), prepare: async () => {},
    });
    return <><TimeChip model={m} /><TimePanel model={m} /></>;
  }
  const { container, rerender } = render(<Panel activeId="候船室" />);
  await waitFor(() => expect(preview).toHaveBeenCalledWith("p", "stay"));
  expect(screen.getByText("未指定时间")).toBeTruthy();
  expect(screen.getByText("未指定")).toBeTruthy();
  expect(container.textContent).not.toMatch(/当前路线不经过此事件|继承自|结束「/);
  rerender(<Panel activeId="甲板" />);
  await waitFor(() => expect(container.querySelector(".story-chip")?.textContent).toContain("第 5 天 · 归家 · 发生前"));
  expect(container.querySelector(".story-panel")?.textContent).toContain("继承自「栈桥」");
  rerender(<Panel activeId="共用" />);
  expect(screen.getByText("未指定时间")).toBeTruthy();
  expect(container.textContent).toContain("只承接通用章节的时间");
});

it("reuses only verified preference changes and reloads a newer story when revisions diverge", async () => {
  const anchor = postalRoutes();
  const docs = [{ id: "d", title: "回信", kind: "body", content: JSON.stringify({
    type: "doc", attrs: { routeId: "send" },
    content: [{ type: "paragraph", content: [anchor("23:59")] }],
  }) }] as ProjectDocument[];
  const { result, rerender } = renderHook((projectId: string) => useStoryTime({
    projectId, activeId: "d", docs, status, navigate: vi.fn(), backup: vi.fn(), prepare: async () => {},
  }), { initialProps: "p" });
  // Before the board arrives, no route is requested yet and the initial
  // routeStatus is also "ready". Capture only the loaded projection.
  await waitFor(() => {
    expect(result.current.board?.revision).toBe("v");
    expect(result.current.routeStatus).toBe("ready");
  });
  const current = result.current.board!;
  const views = result.current.chapters;
  const calls = vi.mocked(branches.previewRoute).mock.calls.length;
  const saved = { ...current, direct: true, revision: "v2" };
  act(() => result.current.applyPreferences({ previousRevision: "v", board: saved }));
  expect(result.current.board?.revision).toBe("v2");
  expect(result.current.chapters).toBe(views);
  expect(branches.previewRoute).toHaveBeenCalledTimes(calls);

  const latest = { ...saved, revision: "v4", events: [{ ...saved.events[0], start: "00:12" }] };
  vi.mocked(timelineApi.load).mockResolvedValue(latest);
  vi.mocked(branches.previewRoute).mockResolvedValue({
    board: latest, run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  await act(async () => result.current.applyPreferences({ previousRevision: "v3", board: latest }));
  expect(result.current.board?.revision).toBe("v4");
  expect(result.current.chapter?.points[0].label).toContain("00:12");
  expect(vi.mocked(branches.previewRoute).mock.calls.length).toBeGreaterThan(calls);
  const late = result.current.applyPreferences;
  rerender("another");
  await waitFor(() => expect(result.current.board?.revision).toBe("v4"));
  act(() => late({ previousRevision: "v4", board: saved }));
  expect(result.current.board?.revision).toBe("v4");
});

it("switches between shared and named chapters without flashing warnings or stale times", async () => {
  const body = (id: string, routeId: string | null) => ({
    id, title: id, kind: "body",
    content: JSON.stringify({ type: "doc", attrs: { routeId }, content: [
      { type: "paragraph", content: [
        { type: "timeAnchor", attrs: { stamp: { id, timelineId: "a", name: "旅店",
          mode: "day", eventId: "event", phase: "after", value: "旧时间" } } },
        { type: "text", text: "开门" },
      ] },
    ] }),
  }) as ProjectDocument;
  const docs = [body("01A", null), body("01B", "market"), body("02", null), body("03", "remote"), body("04", "?")];
  const routes = ["market", "remote"].map((id) => ({ id, name: id, choices: {} }));
  vi.mocked(timelineApi.load).mockResolvedValue({ ...board, branches: { ...branches.emptyStory, routes } });
  const projection = (at: string): branches.Projection => ({
    board: { ...board, events: [{ ...board.events[0], at }] },
    run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
  });
  let release!: (p: branches.Projection) => void;
  const slow = new Promise<branches.Projection>((resolve) => { release = resolve; });
  const preview = vi.spyOn(branches, "previewRoute").mockImplementation(async (_, route) =>
    route === "remote" ? slow : projection(route ? "16:20" : "09:00"),
  );
  const frames: string[] = [];
  function Switch({ activeId }: { activeId: string }) {
    const m = useStoryTime({
      projectId: "p", activeId, docs, status, navigate: vi.fn(), backup: vi.fn(), prepare: async () => {},
    });
    useLayoutEffect(() => {
      const instance = new Editor({ extensions: [StarterKit, TimeAnchor, StoryRoute],
        content: JSON.parse(docs.find((doc) => doc.id === activeId)!.content) });
      m.attach(instance);
      return () => { m.attach(null); instance.destroy(); };
    }, [m.attach, activeId]);
    useLayoutEffect(() => {
      const inline = m.editor?.view.dom.querySelector("[data-time-id]")?.textContent;
      frames.push([document.querySelector(".story-chip")?.textContent,
        document.querySelector(".story-line b")?.textContent, inline].filter(Boolean).join(" / "));
    });
    return <><TimeChip model={m} /><TimePanel model={m} /></>;
  }
  const { rerender, container } = render(<Switch activeId="01A" />);
  const chip = () => container.querySelector(".story-chip")?.textContent;
  await waitFor(() => expect(chip()).toContain("09:00"));
  expect(preview.mock.calls.map(([, id]) => id)).toEqual(["", "market"]);
  for (const [id, at] of [["01B", "16:20"], ["01A", "09:00"], ["01B", "16:20"]]) {
    frames.length = 0;
    rerender(<Switch activeId={id} />);
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      for (const label of frame.split(" / ")) expect(label).toContain(at);
    }
  }
  expect(preview).toHaveBeenCalledTimes(2);
  rerender(<Switch activeId="03" />);
  expect(container.textContent).not.toMatch(/待核对|待确定|旧时间|16:20|09:00/);
  rerender(<Switch activeId="01A" />);
  await act(async () => release(projection("23:55")));
  expect(chip()).toContain("09:00");
  rerender(<Switch activeId="04" />);
  expect(chip()).toContain("剧情路线待确定");

  rerender(<Switch activeId="01B" />);
  const revised = { ...board, revision: "v2", branches: { ...branches.emptyStory, routes } };
  vi.mocked(timelineApi.load).mockResolvedValue(revised);
  preview.mockImplementation(async () => {
    const view = projection("18:45");
    view.board.revision = revised.revision;
    return view;
  });
  await act(async () => {
    window.dispatchEvent(new CustomEvent("loreweave-timeline-changed", { detail: "p" }));
  });
  expect(chip()).toContain("18:45");
  expect(chip()).not.toContain("16:20");
});

it.each(["时间因路线而异", "当前路线不经过此事件", "关联事件已失效"])(
  "shows %s at the caret and allows the original marker to be repaired",
  async (reason) => {
    const varies = reason === "时间因路线而异";
    const missing = reason === "关联事件已失效";
    const former = { ...blank("a"), id: "former", title: "往事", start: "1", at: "16:20" };
    const canonical: Board = {
      ...board,
      events: missing ? board.events : [...board.events, former],
      branches: { ...branches.emptyStory, routes: [{ id: "r", name: "留宿", choices: {} }] },
    };
    vi.mocked(timelineApi.load).mockResolvedValue(canonical);
    vi.spyOn(branches, "previewRoute").mockResolvedValue({
      board: {
        ...board, projectedRoute: "", excludedEvents: missing ? [] : ["former"],
        anchorTimes: varies ? { former: { a: { title: "往事", varies, conflict: false,
          slot: { timelineId: "a", start: "1", at: "16:20", duration: "", end: "" } } } } : {},
      },
      run: { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} },
    });
    editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [
      { type: "timeAnchor", attrs: { stamp: { id: "shared", timelineId: "a", name: "旅店",
        eventId: "former", phase: "after", mode: "day", value: "旧时间" } } },
      { type: "text", text: "天亮了" },
    ] }] });
    editor.commands.setTextSelection(1);
    const { container } = render(<Fixture />);
    await waitFor(() => expect(container.querySelector(".story-chip")?.textContent).toContain(reason));
    expect(container.querySelector(".story-line b")?.textContent).toContain(reason);
    expect(editor.view.dom.querySelector("[data-time-id]")?.textContent).toContain(reason);
    expect(container.textContent).not.toContain("旧时间");
    fireEvent.click(screen.getByText("打开行内锚点"));
    const form = within(screen.getByRole("dialog"));
    expect(form.getByRole("alert").textContent).toBe(reason);
    if (!missing) {
      const selected = form.getByRole("option", { name: "往事 · " + reason });
      expect(selected.textContent).not.toContain("16:20");
    }
    value(form.getByLabelText("关联事件"), "event");
    fireEvent.click(form.getByText("保存修改"));
    expect(parsed().marks[0].stamp).toMatchObject({ id: "shared", eventId: "event", phase: "after" });
    expect(container.querySelector(".story-chip")?.textContent).toContain("第 5 天 · 归家 · 发生后");
  },
);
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
