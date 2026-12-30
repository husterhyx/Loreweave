// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { storyTime } from "../src/lib/storyTime";
import * as branches from "../src/lib/branches";
import Timeline from "../src/components/Timeline";
import {
  blank,
  cleanFilter,
  eventInput,
  openTimelineSession,
  timelineApi,
  timelineRows,
  trackGroups,
  type Board,
  type TimelineRequest,
  type StoryEvent,
} from "../src/lib/timeline";
import type { ProjectDocument } from "../src/lib/project-api";

const docs = [
  { id: "a", kind: "body", title: "告别", revision: "r1" },
  { id: "b", kind: "body", title: "重访", revision: "r2" },
  { id: "p", kind: "setting", title: "阿棠" },
] as ProjectDocument[];
const event: StoryEvent = {
  ...blank("main"),
  id: "x",
  title: "阿棠离开",
  start: "60",
  revision: "v1",
  people: ["阿棠", "小禾"],
  progress: "written",
  sources: [
    { documentId: "b", sourceRevision: "r2", excerpt: "小禾回忆", role: "recall", state: "stale" },
    {
      documentId: "a",
      sourceRevision: "r1",
      excerpt: "她挥挥手",
      role: "primary",
      state: "current",
      position: 5,
    },
  ],
};
const board: Board = {
  clocks: [{ id: "main", name: "旅店", mode: "day" }],
  events: [event],
  views: [],
  revision: "v",
  selected: "",
  pending: [],
  direct: false,
};
const locate = vi.fn(),
  close = vi.fn(),
  saved = vi.fn();
const characters = ["阿棠", "小禾", "小禾", "白鸥队"].map((title, i) => ({
  id: "p" + i, title, kind: "setting", setting: { base: i === 3 ? "group" : "character", aliases: [], attributes: [] },
})) as ProjectDocument[];
const shared = { ...event, title: "一起验物", participantIds: ["p0", "p1"] };
const related = { ...event, id: "y", title: "翻阅小禾的档案", participantIds: ["p0", ""], documentIds: ["p1"] };
it("matches an explicit pair in either order, never a mention, namesake, group or stale setting", () => {
  const events = [shared, related, { ...shared, id: "z", participantIds: ["p0", "p2"] },
    { ...shared, id: "g", participantIds: ["p0", "p3"] }];
  const rows = (person: string, coPerson: string, people = characters) =>
    timelineRows(events, { ...cleanFilter, person, coPerson }, "library", people, new Set()).map(r => r.event.id);
  expect(rows("id:p0", "id:p1")).toEqual(["x"]);
  expect(rows("id:p1", "id:p0", characters.map(d => ({ ...d, title: "同名" })))).toEqual(["x"]);
  expect(rows("id:p0", "id:p3")).toEqual([]);
  expect(rows("id:p0", "id:p0")).toEqual([]);
  expect(rows("阿棠", "id:p1")).toEqual([]);
  expect(rows("id:p0", "id:p1", characters.slice(0, 1))).toEqual([]);
  expect(rows("id:p0", "")).toHaveLength(4);
});
it("keeps the pair when changing layouts, restores saved filters and opens two-way history", async () => {
  const pairHistory = vi.fn();
  vi.mocked(timelineApi.load).mockResolvedValue({
    ...board, events: [{ ...shared, minor: true }, related],
    views: [{ id: "v", name: "共同查案", filters: { ...cleanFilter, person: "id:p0", coPerson: "id:p1" } }],
  });
  render(<Timeline projectId="p" projectName="样例" docs={characters} activeId={null}
    request={{}} pairHistory={pairHistory} close={close} locate={locate} onSaved={saved} ready={() => true} />);
  fireEvent.click(await screen.findByText("筛选"));
  expect(screen.queryByLabelText("共同参与者")).toBeNull();
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "id:p0" } });
  const other = screen.getByLabelText("共同参与者") as HTMLSelectElement;
  expect(Array.from(other.options, o => o.value)).toEqual(["", "id:p1", "id:p2"]);
  fireEvent.change(other, { target: { value: "id:p1" } });
  expect(screen.getByText("一起验物")).toBeTruthy();
  expect(screen.queryByText("翻阅小禾的档案")).toBeNull();
  fireEvent.click(screen.getByText("事件库"));
  expect(screen.queryByText("翻阅小禾的档案")).toBeNull();
  fireEvent.change(other, { target: { value: "" } });
  expect(screen.getByText("翻阅小禾的档案")).toBeTruthy();
  fireEvent.click(screen.getByText("共同查案"));
  fireEvent.click(screen.getByText(/两人关系变化/));
  expect(pairHistory).toHaveBeenCalledWith(expect.objectContaining({ focus: "p0", counterpart: "p1", tab: "history" }));
  fireEvent.click(screen.getByText("新建事件"));
  expect((screen.getByLabelText("人物") as HTMLInputElement).value).toBe("阿棠");
  expect((screen.getByLabelText("参与者称谓 2") as HTMLInputElement).value).toBe("小禾");
  fireEvent.click(screen.getByText("取消"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "id:p3" } });
  expect(screen.queryByLabelText("共同参与者")).toBeNull();
  expect(timelineApi.save).not.toHaveBeenCalled();
});
async function openPair(events: StoryEvent[], story?: Board["branches"]) {
  const pairHistory = vi.fn();
  const data: Board = { ...board, events, branches: story, clocks: [...board.clocks, { id: "other", name: "旅途", mode: "day" }] };
  vi.mocked(timelineApi.load).mockResolvedValue(data);
  render(<Timeline projectId="p" projectName="样例" docs={characters} activeId={null}
    request={{}} pairHistory={pairHistory} close={close} locate={locate} onSaved={saved} ready={() => true} />);
  fireEvent.click(await screen.findByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "id:p0" } });
  fireEvent.change(screen.getByLabelText("共同参与者"), { target: { value: "id:p1" } });
  return { data, pairHistory };
}

it("passes the precise clock from either participant cell, the story, and single-schedule library rows", async () => {
  const slots = ["main", "other"].map((timelineId, i) => ({ timelineId, start: i ? "8" : "1", end: "", duration: "" }));
  const { pairHistory } = await openPair([{ ...shared, schedules: slots },
    { ...shared, title: "绝交", id: "z", ...slots[1], schedules: [slots[1]] }]);
  const expectLine = (line: string) => {
    fireEvent.click(screen.getByText(/两人关系变化/));
    expect(pairHistory).toHaveBeenLastCalledWith(expect.objectContaining({ focus: "p0", counterpart: "p1", line }));
  };
  fireEvent.click(document.querySelector('[data-event="x"][data-line="other"] .tl-card')!);
  expectLine("other");
  fireEvent.click(screen.getByText("参与者对照"));
  const cell = (clock: string, label: string) => within(screen.getByRole("table", { name: clock + " · 参与者对照" }))
    .getByRole("button", { name: label });
  fireEvent.click(cell("旅途", "一起验物"));
  expectLine("other");
  fireEvent.click(cell("旅店", "一起验物"));
  expectLine("main");
  fireEvent.click(cell("旅途", "阿棠参与《一起验物》"));
  expectLine("other");
  expect(cell("旅途", "一起验物").getAttribute("aria-pressed")).toBe("true");
  expect(cell("旅店", "一起验物").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("事件库"));
  fireEvent.click(screen.getByText("绝交"));
  expectLine("other");
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "other" } });
  fireEvent.click(screen.getByText("一起验物"));
  expectLine("other");
});

it("drops excluded pair details on refresh and keeps a still-matching selection", async () => {
  const { data } = await openPair([shared, { ...shared, id: "z", title: "另一次" }]);
  fireEvent.click(screen.getByText("事件库"));
  fireEvent.click(screen.getByText("一起验物"));
  const refresh = async (revision: string, events: StoryEvent[]) => {
    vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...data, revision, events });
    fireEvent.click(screen.getByTitle("刷新"));
    await waitFor(() => expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false"));
  };
  await refresh("r1", [shared]);
  expect(screen.getByText("事件详情")).toBeTruthy();
  await refresh("r2", [{ ...shared, participantIds: ["p0", ""] }]);
  expect(screen.getByText("当前范围内未找到两人共同参与的事件")).toBeTruthy();
  expect(screen.queryByText("事件详情")).toBeNull();
  expect(screen.queryByText("编辑")).toBeNull();
  expect((screen.getByLabelText("共同参与者") as HTMLSelectElement).value).toBe("id:p1");
  await refresh("r3", [shared]);
  expect(screen.queryByText("事件详情")).toBeNull();
  expect(timelineApi.save).not.toHaveBeenCalled();
});
it("checks refreshed pair details against the projected route and blocks fallback if that route disappears", async () => {
  const { data, pairHistory } = await openPair([shared], {
    ...branches.emptyStory, routes: [{ id: "stay", name: "留下", choices: {} }],
  });
  const run = { choices: {}, status: {}, events: {}, order: [], unanswered: 0, reasons: {} };
  const revised = { ...data, revision: "r2" };
  vi.spyOn(branches, "previewRoute").mockResolvedValueOnce({ board: data, run })
    .mockResolvedValueOnce({ board: { ...revised, events: [] }, run });
  vi.mocked(timelineApi.load).mockResolvedValueOnce(revised)
    .mockResolvedValueOnce({ ...data, revision: "r3", branches: undefined });
  const route = screen.getByLabelText("按剧情路线查看");
  fireEvent.change(route, { target: { value: "stay" } });
  await screen.findByText(/仅显示本路线/);
  fireEvent.click(screen.getByText("一起验物"));
  fireEvent.click(screen.getByText(/两人关系变化/));
  expect(pairHistory).toHaveBeenCalledWith(expect.objectContaining({ routeId: "stay", line: "main" }));
  fireEvent.click(screen.getByTitle("刷新"));
  await screen.findByText("当前范围内未找到两人共同参与的事件");
  expect(screen.queryByText("事件详情")).toBeNull();
  fireEvent.click(screen.getByTitle("刷新"));
  expect((await screen.findByRole("alert")).textContent).toContain("路线已失效");
  expect(screen.queryByText(/两人关系变化/)).toBeNull();
  fireEvent.change(route, { target: { value: "" } });
  expect(screen.getByText("一起验物")).toBeTruthy();
  expect(screen.queryByText("事件详情")).toBeNull();
});
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(timelineApi, "load").mockResolvedValue(board);
  vi.spyOn(timelineApi, "save").mockResolvedValue({ ...board, selected: "x" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function show(request: TimelineRequest = {}, documents = docs, activeId: string | null = "a") {
  render(
    <Timeline
      projectId="p"
      projectName="旅店样例"
      activeId={activeId}
      docs={documents}
      request={request}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
}
it("keeps a single story event and orders occurrences by reading position", () => {
  const rows = (mode: string) => timelineRows([event], cleanFilter, mode, docs, new Set());
  expect(rows("story")).toHaveLength(1);
  expect(rows("narrative").map((x) => x.source?.role)).toEqual(["primary", "recall"]);
  expect(timelineRows([event], { ...cleanFilter, documentId: "p" }, "story", docs, new Set())).toHaveLength(
    1,
  );
  expect(timelineRows([event], { ...cleanFilter, range: "stale" }, "story", docs, new Set())).toHaveLength(1);
  const input = eventInput(event);
  expect(input.sources[1]).not.toHaveProperty("position");
  expect(input.sources[1]).not.toHaveProperty("state");
  expect(input.expectedRevision).toBe("v1");
});
it("folds hierarchy independently of time, keeps filtered descendants, groups same-day appearances", () => {
  const child = { ...event, id: "y", parentId: "x", importance: "detail" as const };
  const items = [child, event];
  expect(timelineRows(items, cleanFilter, "tree", docs, new Set(["x"])).map((r) => r.event.id)).toEqual([
    "x",
  ]);
  expect(
    timelineRows(items, { ...cleanFilter, importance: "detail" }, "tree", docs, new Set(["x"]))[0].depth,
  ).toBe(0);
  expect(trackGroups(items, board.clocks[0])).toHaveLength(1);
  expect(trackGroups(items, { ...board.clocks[0], mode: "free" })).toHaveLength(2);
});
it("offers navigation for the exact source only and avoids focusing ambiguous text", async () => {
  show();
  fireEvent.click(await screen.findByText("叙述顺序"));
  expect(screen.getAllByText("阿棠离开")).toHaveLength(2);
  fireEvent.click(screen.getByText("她挥挥手"));
  fireEvent.click(screen.getByText(/主要来源 · 告别/));
  expect(locate).toHaveBeenCalledWith("a", "她挥挥手");
  fireEvent.click(screen.getByText(/回忆 · 重访/));
  expect(locate).toHaveBeenCalledWith("b", undefined);
});
it("saves a title alone and protects an unfinished draft when closing", async () => {
  show();
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "故乡" } });
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("继续编辑"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith(
    "p",
    "v",
    expect.objectContaining({ type: "save", event: expect.objectContaining({ title: "故乡", sources: [] }) }),
  );
});
it("copies a document request only from a new event without saving the draft", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  show();
  fireEvent.click(await screen.findByText("管理"));
  expect(screen.queryByText(/事件提取请求/)).toBeNull();
  fireEvent.click(screen.getByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "草稿" } });
  fireEvent.click(screen.getByText("复制本文事件提取请求"));
  await screen.findByText(/已复制，请发送/);
  expect(writeText.mock.calls[0][0]).toContain("项目 p 的文档 a《告别》");
  expect(writeText.mock.calls[0][0]).toContain("propose_events");
  expect(screen.getByDisplayValue("草稿")).toBeTruthy();
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("offers manual copy for recent chapters without a current document or clipboard access", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(Error("denied")) } });
  show({}, docs, null);
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.click(screen.getByText("复制事件提取请求"));
  const text = await screen.findByLabelText<HTMLTextAreaElement>("事件提取请求");
  expect(text.readOnly).toBe(true);
  expect(text.value).toContain("项目 p 的近期正文");
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("attaches a selection to an existing event and preserves the draft on conflict", async () => {
  vi.mocked(timelineApi.save).mockRejectedValueOnce(Error("VERSION_CONFLICT"));
  show({ selection: "雨停了" });
  fireEvent.change(await screen.findByLabelText(/将选区加入/), { target: { value: "x" } });
  expect(screen.queryByText(/事件提取请求/)).toBeNull();
  fireEvent.click(screen.getByText("保存事件"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe(event.title);
  const action = vi.mocked(timelineApi.save).mock.calls[0][2] as { event: StoryEvent };
  expect(action.event.sources.at(-1)).toMatchObject({
    role: "mention",
    sourceRevision: "r1",
    excerpt: "雨停了",
  });
});
it("displays the same event across two character tracks without duplicate records", async () => {
  show();
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getAllByText("阿棠离开")).toHaveLength(1);
  expect(screen.queryByText("全部事件")).toBeNull();
  expect(screen.getByRole("button", { name: "阿棠参与《阿棠离开》" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "小禾参与《阿棠离开》" }));
  expect(screen.getByText("事件详情")).toBeTruthy();
});
it("keeps suggestions out of the story until confirmed", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    pending: [{ id: "proposal", base: "v1", event: { ...event, title: "归来" } }],
  });
  show();
  fireEvent.click(await screen.findByText(/待确认 1/));
  fireEvent.click(screen.getByText("确认事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "accept", id: "proposal" });
});

it("previews the current participants in place without a write, even when a source is stale", async () => {
  show({ eventId: "x" }, [{ ...docs[0], content: "她挥挥手" }, ...docs.slice(1)]);
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "改个标题" } });
  expect(screen.queryByText("预览修改影响")).toBeNull();
  fireEvent.change(screen.getByLabelText("人物"), { target: { value: "阿棠、路人" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const panel = within(screen.getByLabelText("修改影响预览"));
  expect(panel.getByText(/路人（文字）/)).toBeTruthy();
  expect(panel.getByText(/告别 · 第 1 段/)).toBeTruthy();
  expect(panel.getByText(/摘录待重新定位/)).toBeTruthy();
  fireEvent.click(panel.getByText("收起修改影响"));
  fireEvent.click(screen.getByText("取消"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});
it("requires a fresh comparison after an evidence conflict and keeps the event draft", async () => {
  let documents = [{ ...docs[0], content: "她挥挥手" }, ...docs.slice(1)];
  const view = () => <Timeline projectId="p" projectName="样例" docs={documents} activeId="a"
    request={{ eventId: "x" }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view());
  fireEvent.click(await screen.findByText("编辑"));
  const field = screen.getByLabelText("人物") as HTMLInputElement;
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  fireEvent.change(field, { target: { value: "旅客" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  fireEvent.change(field, { target: { value: "旅客、报童" } });
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByText("重新比较"));
  vi.mocked(timelineApi.save).mockRejectedValueOnce("VERSION_CONFLICT: 预览中的资料已变化");
  fireEvent.click(save);
  await screen.findByText(/请先点时间线上方的刷新/);
  expect(save.disabled).toBe(true);
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", expect.objectContaining({
    expectedImpactDocuments: { a: "r1", b: "r2" },
  }));
  documents = [{ ...docs[0], content: "序\n她挥挥手", revision: "r3" }, ...docs.slice(1)];
  ui.rerender(view());
  fireEvent.click(screen.getByTitle("刷新"));
  await screen.findByText(/预览依据已更新/);
  expect(save.disabled).toBe(true);
  expect(field.value).toBe("旅客、报童");
  fireEvent.click(screen.getByText("重新比较"));
  expect(screen.getByText(/告别 · 第 2 段/)).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(timelineApi.save).toHaveBeenLastCalledWith("p", "v", expect.objectContaining({
    expectedImpactDocuments: { a: "r3", b: "r2" },
    event: expect.objectContaining({ eventId: "x", expectedRevision: "v1", people: ["旅客", "报童", "小禾"] }),
  }));
});
it("invalidates a zero-hit preview on new scene and route links, including selected text and images", async () => {
  const scope = { kind: "event", id: "x" };
  const scene = { id: "inn", title: "夜访", stage: "draft" };
  const text = { type: "text", text: "灯亮了。" };
  const block = { type: "paragraph", content: [text] };
  const planned = (id: string) => ({ ...block, attrs: { sceneBoundary: { ...scene, events: [id] } } });
  const linked = [
    { content: [planned("x")] },
    { attrs: { storyScope: scope }, content: [block] },
    { content: [{ ...block, attrs: { sceneBoundary: { ...scene, storyScope: scope } } }] },
    { content: [{ ...block, content: [{ ...text, marks: [{ type: "storyRoute", attrs: { storyScope: scope } }] }] }] },
    { content: [{ type: "image", attrs: { src: "asset:light", storyScope: scope } }] },
    { content: [{ type: "horizontalRule", attrs: { storyScope: scope } }] },
  ];
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [{ ...event, sources: [] }] });
  const view = (body: object, revision: string) => <Timeline projectId="p" projectName="样例"
    docs={[{ ...docs[0], revision, content: JSON.stringify({ type: "doc", ...body }) }]} activeId="a"
    request={{ eventId: "x" }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view({ content: [block] }, "1"));
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByDisplayValue("60"), { target: { value: "4" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  expect(screen.getByText(/建议重看 · 0 项/)).toBeTruthy();
  ui.rerender(view({ content: [planned("other")] }, "2"));
  expect(save.disabled).toBe(false);
  for (const [index, body] of linked.entries()) {
    ui.rerender(view(body, "v" + index));
    expect(save.disabled, JSON.stringify(body)).toBe(true);
    fireEvent.click(save);
    expect(timelineApi.save).not.toHaveBeenCalled();
  }
  fireEvent.click(screen.getByText("重新比较"));
  expect(screen.getByText(/建议重看 · 1 项/)).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", expect.objectContaining({
    expectedImpactDocuments: { a: "v5" },
    expectedImpactIndex: expect.objectContaining({ links: ["a"] }),
  }));
});
it("refreshes names in an open or collapsed impact list without accepting new evidence", async () => {
  const source = { ...event.sources[1], role: "recall" as const };
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [{ ...event, sources: [source] }] });
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "at", timelineId: "main", eventId: "x" } } },
    { type: "text", text: source.excerpt },
  ] }] }) };
  const view = (doc: ProjectDocument) => <Timeline projectId="p" projectName="样例" docs={[doc]} activeId="a"
    request={{ eventId: "x" }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view(body));
  fireEvent.click(await screen.findByText("编辑"));
  const name = screen.getByLabelText("事件名称");
  fireEvent.change(screen.getByDisplayValue("60"), { target: { value: "4" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const panel = screen.getByLabelText("修改影响预览");
  fireEvent.change(name, { target: { value: "捡到信" } });
  expect(panel.textContent).toMatch(/第 4 天 · 捡到信/);
  fireEvent.click(screen.getByText("收起修改影响"));
  fireEvent.change(name, { target: { value: "拾起纸条" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  expect(panel.textContent).toMatch(/第 4 天 · 拾起纸条/);
  expect(panel.textContent).not.toMatch(/阿棠离开|捡到信/);
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  ui.rerender(view({ ...body, revision: "changed" }));
  fireEvent.change(name, { target: { value: "另起名字" } });
  expect(save.disabled).toBe(true);
  expect(timelineApi.save).not.toHaveBeenCalled();
});
it.each(["remove", "clear"])("sends the same time inputs for comparison and save after %s", async action => {
  const link = { kind: "same" as const, target: "bell" };
  const slot = { timelineId: "main", start: "3", duration: "", end: "" };
  const inherited = { ...slot, inheritedFrom: "bell", sequence: 2 };
  const letter = { ...event, title: "捡到信", start: "3", relations: [link],
    sources: [{ ...event.sources[1], role: "recall" as const }],
    schedules: [action === "remove" ? inherited : { ...slot, rank: 1 }] };
  const bell = { ...event, id: "bell", title: "钟响", start: "3", schedules: [slot], sources: [] };
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [bell, letter] });
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "at", timelineId: "main", eventId: "x" } } },
    { type: "text", text: "她挥挥手" },
  ] }] }) };
  show({ eventId: "x" }, [body]);
  fireEvent.click(await screen.findByText("编辑"));
  if (action === "remove") {
    fireEvent.click(screen.getByText(/父事件与先后关系/));
    fireEvent.click(screen.getByLabelText("移除关系"));
  } else fireEvent.change(screen.getByLabelText("开始（第几天）"), { target: { value: "" } });
  const relations = action === "remove" ? [] : [link];
  const invoke = vi.fn().mockResolvedValue({
    x: { relations, schedules: [action === "remove" ? { ...slot, start: "" } : inherited] },
    bell: { relations: [], schedules: [slot] },
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  fireEvent.click(screen.getByText("预览修改影响"));
  await screen.findByText("收起修改影响");
  const panel = screen.getByLabelText("修改影响预览");
  const result = panel.querySelector(".tl-impact-delta div:last-child")!.textContent;
  if (action === "remove") {
    expect(result).toContain("待安排");
    expect(panel.textContent).toMatch(/讲述时点.*原继承时间将不可用/);
  } else {
    expect(result).toMatch(/第 3 天.*钟响/);
    expect(panel.textContent).toMatch(/讲述时点.*第 3 天.*继承「钟响」/);
  }
  const preview = invoke.mock.calls[0][1].event;
  expect(preview.relations).toEqual(relations);
  expect(preview.schedules[0].start).toBe("");
  expect(preview.schedules[0]).not.toHaveProperty("inheritedFrom");
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledTimes(1));
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject(preview);
});
it("uses the native comparison, rejects stale responses and blocks saving until a failed comparison succeeds", async () => {
  const body = { ...docs[0], content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "at", timelineId: "main", eventId: "x" } } },
    { type: "text", text: "她挥挥手" },
  ] }] }) };
  show({ eventId: "x" }, [body]);
  fireEvent.click(await screen.findByText("编辑"));
  const input = screen.getByDisplayValue("60");
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  const panel = () => screen.getByLabelText("修改影响预览");
  const times = (start: string, timeConflict = false) => ({ x: {
    relations: [], schedules: [{ timelineId: "main", start, end: "", duration: "" }], timeConflict,
  } });
  let release!: () => void;
  const slow = new Promise(resolve => { release = () => resolve(times("4")); });
  const invoke = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(times("5", true))
    .mockRejectedValueOnce("读取失败").mockResolvedValueOnce(times("6"));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  fireEvent.change(input, { target: { value: "4" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  expect(save.disabled).toBe(true);
  expect(invoke.mock.calls[0].slice(0, 2)).toMatchObject(["preview_event_times", {
    projectId: "p", expectedRevision: "v", detachSame: false,
    event: { eventId: "x", expectedRevision: "v1", relations: [], progress: "written",
      schedules: [{ timelineId: "main", start: "4" }] },
  }]);
  fireEvent.change(input, { target: { value: "5" } });
  fireEvent.click(screen.getByText("重新比较"));
  await waitFor(() => expect(panel().textContent).toContain("时间冲突"));
  await act(async () => { release(); await slow; });
  expect(panel().textContent).toContain("时间冲突");
  expect(save.disabled).toBe(false);
  fireEvent.change(input, { target: { value: "6" } });
  fireEvent.click(screen.getByText("重新比较"));
  await waitFor(() => expect(panel().textContent).toContain("读取失败"));
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重新比较"));
  await waitFor(() => expect(panel().textContent).toContain("随本事件移动"));
  expect(panel().textContent).not.toContain("时间冲突");
  expect(save.disabled).toBe(false);
});
it("invalidates inherited times and new anchor hits without blocking unrelated prose edits", async () => {
  const mark = (target: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "timeAnchor", attrs: { stamp: { id: "at-" + target, timelineId: "main", eventId: target } } },
    { type: "text", text: "证词" },
  ] }] });
  const other = { ...event, id: "w", title: "作证", start: "3", sources: [] };
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [
    { ...event, sources: [{ ...event.sources[0], state: "current" }] }, other,
  ] });
  const a = { ...docs[0], content: mark("w") };
  const middle = { ...a, id: "mid", title: "中篇", content: "过渡" };
  const b = { ...docs[1], content: "小禾回忆" };
  const tail = { ...middle, id: "tail", title: "尾声" };
  const view = (chapters: ProjectDocument[]) => <Timeline projectId="p" projectName="样例" docs={chapters} activeId="a"
    request={{ eventId: "x" }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view([a, middle, b, tail]));
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByDisplayValue("60"), { target: { value: "4" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  expect(screen.getByText(/另有时间依据.*作证.*承接《告别》/)).toBeTruthy();
  ui.rerender(view([a, { ...middle, content: "过渡改稿", revision: "m2" }, b, tail]));
  expect(save.disabled).toBe(false);
  const mid = { ...middle, content: mark("x"), revision: "m3" };
  ui.rerender(view([a, mid, b, tail]));
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重新比较"));
  expect(screen.getByText(/讲述时点跟随本事件.*承接《中篇》/)).toBeTruthy();
  ui.rerender(view([mid, a, b, tail]));
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByText("重新比较"));
  expect(screen.getByText(/另有时间依据.*承接《告别》/)).toBeTruthy();
  ui.rerender(view([mid, a, b, { ...tail, content: mark("x"), revision: "t2" }]));
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByText("重新比较"));
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", expect.objectContaining({
    expectedImpactIndex: expect.objectContaining({ recalls: ["b"] }),
  }));
});
it("refresh keeps an obsolete draft and allows turning it into a new event", async () => {
  show({ eventId: "x" });
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "我的版本" } });
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    revision: "v2",
    events: [{ ...event, revision: "v2", title: "新版" }],
  });
  fireEvent.click(screen.getByTitle("刷新"));
  fireEvent.click(await screen.findByText("转为新事件草稿"));
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe("我的版本（副本）");
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).not.toHaveProperty("eventId");
});
it("opens a linked event beyond the first 100 records", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: Array.from({ length: 121 }, (_, i) => ({ ...event, id: String(i), title: "事件" + i })),
  });
  show({ eventId: "120" });
  await waitFor(() => expect(screen.getAllByText("事件120")).toHaveLength(2), { timeout: 3500 });
});
it("saves a named view without editing any event", async () => {
  show();
  fireEvent.click(await screen.findByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "小禾" } });
  fireEvent.click(screen.getByText("保存视图"));
  fireEvent.change(screen.getByLabelText("视图名称"), { target: { value: "小禾的经历" } });
  fireEvent.click(screen.getByText("保存当前筛选"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", {
    type: "view",
    name: "小禾的经历",
    filters: { ...cleanFilter, person: "小禾" },
  });
});

it("stores IDs rather than query strings when searching long filter lists", async () => {
  const settings = Array.from({ length: 55 }, (_, i) => ({
    id: "d" + i,
    title: "引航员" + i,
    kind: "setting",
    setting: {
      base: "character",
      custom: "",
      summary: "",
      aliases: [{ name: "船长" + i, auto: false }],
      attributes: [],
    },
  })) as ProjectDocument[];
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: settings.map((d, i) => ({
      ...event,
      id: "e" + i,
      people: [d.title],
      participantIds: [d.id],
      tags: ["支线" + i],
      documentIds: [d.id],
    })),
  });
  show({}, settings);
  fireEvent.click(await screen.findByText("筛选"));
  for (const [label, query] of [
    ["全部参与者", "船长54"],
    ["全部文档", "引航员54"],
    ["全部标签", "支线54"],
  ]) {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: query } });
    fireEvent.keyDown(field, { key: "Enter" });
  }
  expect(screen.getByText("1 个事件")).toBeTruthy();
  fireEvent.click(screen.getByText("保存视图"));
  fireEvent.change(screen.getByLabelText("视图名称"), { target: { value: "引航员视角" } });
  fireEvent.click(screen.getByText("保存当前筛选"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].filters).toEqual({
    ...cleanFilter,
    person: "id:d54",
    documentId: "d54",
    tag: "支线54",
  });
});

it("keeps a shared day header and opens even unassigned events", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: [event, { ...event, id: "no-actor", title: "大雨", people: [] }],
  });
  show();
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getByText("第 60 天").getAttribute("colspan")).toBe("2");
  expect(screen.getAllByText("大雨")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "未标注参与者 · 大雨" }));
  expect(screen.getByText("事件详情")).toBeTruthy();
});
it("keeps decision controls outside the long scrolling detail, with separate alternatives for one event", async () => {
  const proposal = (id: string) => ({
    id,
    base: "v1",
    event: { ...event, description: id.repeat(500), title: id },
  });
  const pending = [proposal("第一案"), proposal("第二案"), proposal("第三案")];
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, pending });
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...board, pending: [pending[0], pending[2]] });
  show();
  fireEvent.click(await screen.findByText(/待确认 3/));
  fireEvent.click(screen.getByText("第二案"));
  expect(screen.getByText("拒绝").closest("fieldset")).toBeNull();
  expect(screen.getByText("确认事件").closest("fieldset")).toBeNull();
  expect(screen.getByText("确认事件").closest(".tl-decisions")).toBeTruthy();
  fireEvent.click(screen.getByText("拒绝"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "reject", id: "第二案" });
  expect(screen.getByRole("heading", { name: "第三案" })).toBeTruthy();
});

const withNewClock: Board = {
  ...board,
  revision: "v2",
  selected: "past",
  clocks: [...board.clocks, { id: "past", name: "旧港", mode: "free" }],
};
const changeClock = (name: string) =>
  fireEvent.change(screen.getByLabelText("时间线名称"), { target: { value: name } });

it("creates from the toolbar and starts the first event on the new line without previous filters", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "阿棠" },
  });
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  expect(document.activeElement).toBe(screen.getByLabelText("时间线名称"));
  changeClock(" 旅店 ");
  expect(screen.getByRole("alert").textContent).toContain("同名");
  fireEvent.click(screen.getByText("创建时间线"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  changeClock(" 旧港 ");
  fireEvent.click(screen.getByText("创建时间线"));
  expect(await screen.findByText("「旧港」还没有事件")).toBeTruthy();
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "clock", name: "旧港", mode: "free" });
  expect((screen.getByLabelText("全部时间线") as HTMLSelectElement).value).toBe("past");
  expect((screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间") as HTMLInputElement).value).toBe(
    "",
  );
  fireEvent.click(screen.getAllByText("新建事件").at(-1)!);
  expect((screen.getByLabelText("所属时间线") as HTMLSelectElement).value).toBe("past");
});

it("keeps a pending rename independent of create, including cancel and a second save", async () => {
  vi.mocked(timelineApi.save)
    .mockResolvedValueOnce(withNewClock)
    .mockResolvedValueOnce({
      ...withNewClock,
      clocks: [{ ...board.clocks[0], name: "老旅店" }, withNewClock.clocks[1]],
      selected: "",
    });
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  changeClock("老旅店");
  const create = screen.getByRole("button", { name: "新建时间线" });
  fireEvent.click(create);
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("时间表达") as HTMLSelectElement).value).toBe("free");
  fireEvent.click(screen.getByText("取消"));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("老旅店");
  fireEvent.click(create);
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  await screen.findByText("保存修改");
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("老旅店");
  fireEvent.click(screen.getByText("保存修改"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls).toEqual([
    ["p", "v", { type: "clock", name: "旧港", mode: "free" }],
    ["p", "v2", { type: "clock", id: "main", name: "老旅店", mode: "day" }],
  ]);
  expect(screen.getByRole("button", { name: "编辑时间线「老旅店」" })).toBeTruthy();
});

it("returns to the event draft and selects the newly created line without saving the event", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show({ selection: "原文摘录" });
  fireEvent.change(await screen.findByLabelText("事件名称"), { target: { value: "旧港重逢" } });
  fireEvent.change(screen.getByLabelText("人物"), { target: { value: "小满、阿棠" } });
  fireEvent.click(screen.getAllByRole("button", { name: "新建时间线" }).at(-1)!);
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建并选用"));
  await waitFor(() => expect((screen.getByLabelText("所属时间线") as HTMLSelectElement).value).toBe("past"));
  expect((screen.getByLabelText("事件名称") as HTMLInputElement).value).toBe("旧港重逢");
  expect(timelineApi.save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls[1][2].event).toMatchObject({
    title: "旧港重逢",
    timelineId: "past",
    people: ["小满", "阿棠"],
    sources: [{ excerpt: "原文摘录" }],
  });
});

it("protects the timeline form on conflict, refresh and Escape", async () => {
  vi.mocked(timelineApi.save).mockRejectedValueOnce(Error("VERSION_CONFLICT"));
  show();
  fireEvent.click(await screen.findByText("新建时间线"));
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  expect((await screen.findByRole("alert")).textContent).toContain("VERSION_CONFLICT");
  fireEvent.click(screen.getByTitle("刷新"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  const dialog = screen.getByRole("dialog");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(screen.getByText("继续编辑"));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("旧港");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(screen.getByText("放弃修改"));
  expect(screen.queryByLabelText("时间线名称")).toBeNull();
  expect(close).not.toHaveBeenCalled();
});

it("opens the new line when switching directly from an unchanged editor", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce(withNewClock);
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  changeClock("旧港");
  fireEvent.click(screen.getByText("创建时间线"));
  await screen.findByText("「旧港」还没有事件");
  expect(vi.mocked(timelineApi.save).mock.calls[0][2]).not.toHaveProperty("id");
  expect(screen.queryByRole("form", { name: "编辑时间线" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "新建时间线" }));
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("");
});

it("prevents overwriting a timeline changed during refresh and returns to management", async () => {
  show();
  fireEvent.click(await screen.findByText("管理"));
  fireEvent.click(screen.getByRole("button", { name: "编辑时间线「旅店」" }));
  changeClock("原稿");
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    revision: "v2",
    clocks: [{ ...board.clocks[0], name: "他处改名" }],
  });
  fireEvent.click(screen.getByTitle("刷新"));
  await screen.findByText(/原时间线已更改或删除/);
  expect((screen.getByLabelText("时间线名称") as HTMLInputElement).value).toBe("原稿");
  fireEvent.click(screen.getByText("保存修改"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("button", { name: "编辑时间线「他处改名」" })).toBeTruthy();
});

it.each([true, false])(
  "keeps other controls stable and checks immediately while saving direct writes to %s",
  async (enabled) => {
    vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, direct: !enabled });
    let resolve!: (b: Board) => void;
    vi.mocked(timelineApi.save).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    show();
    const manage = await screen.findByText("管理");
    fireEvent.click(manage);
    const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ });
    const edit = screen.getByRole("button", { name: /编辑时间线「旅店」/ });
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(enabled);
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector(".tl-main")?.hasAttribute("inert")).toBe(false);
    expect(manage.matches(":disabled")).toBe(false);
    expect(edit.matches(":disabled")).toBe(false);
    expect(toggle.closest("fieldset")?.disabled).toBe(false);
    fireEvent.click(toggle);
    expect(timelineApi.save).toHaveBeenCalledTimes(1);
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "direct", enabled });
    resolve({ ...board, revision: "v2", direct: enabled });
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(toggle.checked).toBe(enabled);
    expect(screen.getByRole("button", { name: /编辑时间线「旅店」/ })).toBe(edit);
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("false");
  },
);

it("rolls back a failed direct-write change and allows retry", async () => {
  vi.mocked(timelineApi.save)
    .mockRejectedValueOnce(Error("版本冲突"))
    .mockResolvedValueOnce({ ...board, direct: true });
  show();
  fireEvent.click(await screen.findByText("管理"));
  const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ });
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  await screen.findByText(/版本冲突/);
  expect(toggle.checked).toBe(false);
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(toggle.checked).toBe(true);
});

function showWithResume() {
  let session = openTimelineSession(null, "p");
  const view = (items = docs) => (
    <Timeline
      key={session.key}
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={items}
      request={session.request}
      paused={session.paused}
      close={() => {
        session = { ...session, paused: true };
        rerender(view(items));
      }}
      onSaved={saved}
      ready={() => true}
      locate={locate}
    />
  );
  const { rerender } = render(view());
  return (items = docs, request?: TimelineRequest) => {
    session = openTimelineSession(session, "p", request);
    rerender(view(items));
  };
}

it("returns to the same occurrence, filters and both scroll positions without reloading", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.click(screen.getByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target: { value: "小禾" } });
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "离开" },
  });
  fireEvent.click(screen.getByText("她挥挥手"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  const list = dialog.querySelector<HTMLElement>(".tl-scroll")!;
  const pane = dialog.querySelector<HTMLElement>(".tl-panel")!;
  list.scrollTop = 237;
  pane.scrollTop = 470;
  fireEvent.click(screen.getByText(/主要来源 · 告别/));
  expect(dialog.open).toBe(false);
  expect(locate).toHaveBeenCalledWith("a", "她挥挥手");
  list.scrollTop = pane.scrollTop = 0;
  resume([...docs]);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector(".tl-source.is-current")?.textContent).toContain("她挥挥手");
  expect(screen.getByText("叙述顺序").getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByLabelText("全部参与者") as HTMLSelectElement).value).toBe("小禾");
  expect(screen.getByDisplayValue("离开")).toBeTruthy();
  expect(list.scrollTop).toBe(237);
  expect(pane.scrollTop).toBe(470);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("resumes a related document jump with horizontal track scroll and gives explicit targets priority", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events: [{ ...event, documentIds: ["p"] }] });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("参与者对照"));
  const cell = screen.getByRole("button", { name: "小禾参与《阿棠离开》" });
  fireEvent.click(cell);
  const table = document.querySelector<HTMLElement>(".tl-table")!;
  table.scrollLeft = 432;
  fireEvent.click(screen.getByRole("button", { name: "阿棠" }));
  expect(locate).toHaveBeenCalledWith("p", undefined);
  table.scrollLeft = 0;
  resume();
  expect(table.scrollLeft).toBe(432);
  expect(cell.getAttribute("aria-pressed")).toBe("true");
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "阿棠" }));
  resume(docs, { documentId: "b" });
  expect(((await screen.findByLabelText("全部文档")) as HTMLSelectElement).value).toBe("b");
  expect(screen.queryByText("事件详情")).toBeNull();
  expect(timelineApi.load).toHaveBeenCalledTimes(2);
});

it("keeps the pending proposal, expanded comparison and nested scroll when the source has changed", async () => {
  const pending = ["提案一", "提案二"].map((title) => ({
    id: title,
    base: "v1",
    event: { ...event, title },
  }));
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, pending });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText(/待确认 2/));
  fireEvent.click(screen.getByText("提案二"));
  const details = screen.getByText("对照当前正式事件").closest("details")!;
  details.open = true;
  const fieldset = details.closest("fieldset")!;
  fieldset.scrollTop = 197;
  fireEvent.click(screen.getAllByText(/主要来源 · 告别/)[0]);
  fieldset.scrollTop = 0;
  resume([{ ...docs[0], revision: "changed" }, ...docs.slice(1)]);
  expect(screen.getByRole("heading", { name: "提案二" })).toBeTruthy();
  expect(details.open).toBe(true);
  expect(fieldset.scrollTop).toBe(197);
  expect(screen.getByText(/文档已有改动/)).toBeTruthy();
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("never resumes an old timeline across projects or over an explicit creation request", () => {
  const current = { ...openTimelineSession(null, "p", { eventId: "x" }), paused: true };
  expect(openTimelineSession(current, "q")).toMatchObject({
    projectId: "q",
    request: {},
    paused: false,
    key: current.key + 1,
  });
  expect(openTimelineSession(current, "p", { selection: "新选区" })).toMatchObject({
    request: { selection: "新选区" },
    key: current.key + 1,
  });
  expect(openTimelineSession(current, "p", { eventId:"e", routeId:"stay", timelineId:"past" }).key).toBe(current.key + 1);
  expect(openTimelineSession(current, "other", { eventId:"e", returnToPair:true }).key).toBe(current.key + 1);
});

it("applies successful relationship saves to the paused occurrence without resetting the view or replaying old saves", async () => {
  const data = (value: string): Board => ({
    ...board, revision:value, selected:related.id, events:[{ ...shared, changes:[
      { id:"f", kind:"relation", subject:"p0", target:"p1", value },
    ] }, related],
  });
  vi.mocked(timelineApi.load).mockResolvedValue(data("伙伴"));
  let session = openTimelineSession(null, "p");
  const view = () => <Timeline projectId="p" projectName="旅店" docs={[...docs, ...characters]} activeId="a"
    request={session.request} paused={session.paused} relationBoard={session.relationBoard}
    pairHistory={() => {
      session = { ...session, paused:true };
      ui.rerender(view());
    }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view());
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.click(screen.getByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target:{ value:"id:p0" } });
  fireEvent.change(screen.getByLabelText("共同参与者"), { target:{ value:"id:p1" } });
  fireEvent.click(screen.getByText("她挥挥手"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  const list = dialog.querySelector<HTMLElement>(".tl-scroll")!;
  const pane = dialog.querySelector<HTMLElement>(".tl-panel")!;
  list.scrollTop = 78;
  pane.scrollTop = 210;
  fireEvent.click(screen.getByText(/两人关系变化/));
  expect(dialog.open).toBe(false);
  list.scrollTop = pane.scrollTop = 0;
  for (const value of ["同盟","疏远"]) {
    session = { ...session, relationBoard:data(value) };
    ui.rerender(view());
  }
  const resume = () => {
    session = openTimelineSession(session, "p");
    ui.rerender(view());
  };
  resume();
  expect(dialog.querySelector(".rw-changes")?.textContent).toContain("疏远");
  expect(dialog.querySelector(".tl-source.is-current")?.textContent).toContain("她挥挥手");
  expect(screen.getByLabelText<HTMLSelectElement>("共同参与者").value).toBe("id:p1");
  expect(screen.getByText("叙述顺序").getAttribute("aria-pressed")).toBe("true");
  expect(list.scrollTop).toBe(78);
  expect(pane.scrollTop).toBe(210);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/请刷新查看/)).toBeNull();
  act(() => { window.dispatchEvent(new CustomEvent("loreweave-timeline-changed", { detail:"p" })); });
  expect(screen.getByText(/请刷新查看/).textContent).not.toContain("AI");
  vi.mocked(timelineApi.load).mockResolvedValue(data("和好"));
  fireEvent.click(screen.getByTitle("刷新"));
  await waitFor(() => expect(dialog.querySelector(".rw-changes")?.textContent).toContain("和好"));
  fireEvent.click(screen.getByText(/两人关系变化/));
  resume();
  expect(dialog.querySelector(".rw-changes")?.textContent).toContain("和好");
});

it("resumes the same pair view at the returned event, reloading route dates and following later clock changes", async () => {
  const data: Board = {
    ...board, clocks: [...board.clocks, { id:"past", name:"过往", mode:"day" }],
    branches: { ...branches.emptyStory, routes: [{ id:"late", name:"延迟相遇", choices:{} }] },
    events: [{ ...shared, start:"3", schedules:["main","past"].map(timelineId => ({timelineId,start:"3",end:"",duration:""})) },
      { ...related, timelineId:"past" }],
  };
  vi.mocked(timelineApi.load).mockResolvedValue(data);
  const projected = structuredClone(data);
  projected.events[0].schedules![1].start = "8";
  vi.spyOn(branches, "previewRoute").mockResolvedValue({
    board: projected, run: { choices:{}, status:{}, events:{}, order:[], unanswered:0, reasons:{} },
  });
  let session = openTimelineSession(null, "p");
  const pairHistory = vi.fn(() => {
    session = { ...session, paused:true };
    ui.rerender(view());
  });
  const view = () => <Timeline key={session.key} projectId="p" projectName="旅店" docs={characters} request={session.request}
    activeId={null} paused={session.paused} pairHistory={pairHistory} close={close} onSaved={saved} locate={locate} ready={() => true}/>;
  const ui = render(view());
  const dialog = screen.getByRole("dialog");
  fireEvent.click(await screen.findByText("筛选"));
  fireEvent.change(screen.getByLabelText("全部参与者"), { target:{ value:"id:p0" } });
  fireEvent.change(screen.getByLabelText("共同参与者"), { target:{ value:"id:p1" } });
  fireEvent.click(screen.getByText("参与者对照"));
  fireEvent.change(screen.getByLabelText("按剧情路线查看"), { target:{ value:"late" } });
  await screen.findByText(/仅显示本路线/);
  const jump = (eventId: string, routeId: string, timelineId: string) => {
    fireEvent.click(screen.getByText(/两人关系变化/));
    session = openTimelineSession(session, "p", { eventId, routeId, timelineId, returnToPair:true });
    ui.rerender(view());
    expect(screen.getByRole("dialog")).toBe(dialog);
  };
  jump("x","late","past");
  await screen.findByText("事件详情");
  expect(document.querySelector(".tl-detail .pl-positions")?.textContent).toContain("第 8 天");
  expect((screen.getByLabelText("共同参与者") as HTMLSelectElement).value).toBe("id:p1");
  expect(screen.getByText("参与者对照").getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByLabelText("按剧情路线查看") as HTMLSelectElement).value).toBe("late");
  jump("y","late","past");
  expect(pairHistory).toHaveBeenLastCalledWith(expect.objectContaining({ routeId:"late", line:"past" }));
  await screen.findByRole("heading", { name: related.title });
  expect(document.querySelector(".tl-scroll")?.textContent).not.toContain(related.title);
  jump("x","","main");
  expect(pairHistory).toHaveBeenLastCalledWith(expect.objectContaining({ routeId:"late", line:"past" }));
  await screen.findByText("事件详情");
  expect(document.querySelector(".tl-detail .pl-positions")?.textContent).not.toContain("第 8 天");
  expect((screen.getByLabelText("按剧情路线查看") as HTMLSelectElement).value).toBe("");
  expect((screen.getByLabelText("共同参与者") as HTMLSelectElement).value).toBe("id:p1");
  fireEvent.click(screen.getByText(/两人关系变化/));
  expect(pairHistory).toHaveBeenLastCalledWith(expect.objectContaining({ routeId:"", line:"main" }));
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("resumes the most recent reading position after repeated close, Escape and source jumps", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("叙述顺序"));
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "main" } });
  fireEvent.change(screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间"), {
    target: { value: "阿棠" },
  });
  fireEvent.click(screen.getByText("她挥挥手"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog");
  const list = dialog.querySelector<HTMLElement>(".tl-scroll")!;
  const details = dialog.querySelector<HTMLElement>(".tl-panel")!;
  for (const [i, exit] of ["close", "escape", "link", "close"].entries()) {
    list.scrollTop = 110 * (i + 1);
    details.scrollTop = 47 * (i + 1);
    if (exit === "close") fireEvent.click(screen.getByLabelText("关闭时间线"));
    else if (exit === "escape") fireEvent(dialog, new Event("cancel", { cancelable: true }));
    else fireEvent.click(screen.getByText(/主要来源 · 告别/));
    expect(dialog.open).toBe(false);
    list.scrollTop = details.scrollTop = 0;
    resume();
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.getByText("叙述顺序").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByDisplayValue("阿棠")).toBeTruthy();
    expect((screen.getByLabelText("全部时间线") as HTMLSelectElement).value).toBe("main");
    expect(dialog.querySelector(".tl-source.is-current")?.textContent).toContain("她挥挥手");
    expect(list.scrollTop).toBe(110 * (i + 1));
    expect(details.scrollTop).toBe(47 * (i + 1));
  }
  expect(locate).toHaveBeenCalledTimes(1);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("keeps expanded pages and collapsed branches when dismissing a timeline", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    events: [
      event,
      { ...event, id: "child", parentId: "x", title: "离开前" },
      ...Array.from({ length: 101 }, (_, i) => ({ ...event, id: "row" + i, title: "海边" + i })),
    ],
  });
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("事件层级"));
  fireEvent.click(screen.getByTitle("收起子事件"));
  fireEvent.click(screen.getByText(/加载更多/));
  fireEvent.click(screen.getByText("海边100"));
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  resume();
  expect(screen.getByTitle("展开子事件")).toBeTruthy();
  expect(screen.queryByText("离开前")).toBeNull();
  expect(screen.getAllByText("海边100")).toHaveLength(2);
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("returns to the selected event without resurrecting an explicitly discarded draft", async () => {
  const resume = showWithResume();
  fireEvent.click(await screen.findByText("阿棠离开"));
  fireEvent.click(screen.getByText("编辑"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "放弃的草稿" } });
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  fireEvent.click(screen.getByText("放弃并关闭"));
  expect(screen.queryByRole("dialog")).toBeNull();
  resume();
  expect(screen.getByText("事件详情")).toBeTruthy();
  expect(screen.queryByLabelText("事件名称")).toBeNull();
  expect(screen.queryByText("放弃并关闭")).toBeNull();
  expect(timelineApi.save).not.toHaveBeenCalled();
  expect(timelineApi.load).toHaveBeenCalledTimes(1);
});

it("allows retry after closing with a loading error", async () => {
  vi.mocked(timelineApi.load).mockRejectedValueOnce(Error("读取失败"));
  const resume = showWithResume();
  await screen.findByText(/读取失败/);
  fireEvent.click(screen.getByLabelText("关闭时间线"));
  resume();
  fireEvent.click(screen.getByText("重新加载"));
  expect(await screen.findByText("阿棠离开")).toBeTruthy();
  expect(timelineApi.load).toHaveBeenCalledTimes(2);
});

it("uses IDs for namesakes, multiple labels, group filters and reverse lookup", async () => {
  const settings = [
    ["p1", "林远", "character"],
    ["p2", "陈山", "character"],
    ["g", "渔民", "group"],
    ["l", "旧灯塔", "place"],
  ].map(([id, title, base]) => ({
    id,
    title,
    kind: "setting",
    setting: { base, custom: "", summary: "简介", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  const first = {
    ...event,
    people: ["父亲", "渔民"],
    participantIds: ["p1", "g"],
    placeId: "l",
    place: "塔下",
  };
  const second = { ...event, id: "y", title: "归港", people: ["老林", "父亲"], participantIds: ["p1", "p2"] };
  const events = [first, second];
  for (const [documentId, n] of [
    ["p1", 2],
    ["p2", 1],
    ["l", 1],
    ["g", 1],
  ] as const) {
    expect(timelineRows(events, { ...cleanFilter, documentId }, "story", settings, new Set())).toHaveLength(
      n,
    );
  }
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events });
  render(
    <Timeline
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={settings}
      request={{}}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
  fireEvent.click(await screen.findByText("参与者对照"));
  expect(screen.getByRole("button", { name: "林远参与《归港》" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "陈山参与《归港》" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "林远参与《阿棠离开》" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("显示范围"), { target: { value: "group" } });
  expect(screen.queryByText("林远")).toBeNull();
  expect(screen.getByRole("button", { name: "渔民参与《阿棠离开》" })).toBeTruthy();
});

it("offers only eligible subtypes and preserves original event wording", async () => {
  const settings = [
    ["c", "林远", "character", "神明"],
    ["g", "渔民", "group", ""],
    ["l", "海岬", "place", ""],
    ["i", "铜铃", "item", ""],
  ].map(([id, title, base, custom]) => ({
    id,
    title,
    kind: "setting",
    setting: { base, custom, summary: "简介", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  render(
    <Timeline
      projectId="p"
      projectName="旅店"
      activeId="a"
      docs={settings}
      request={{}}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
    />,
  );
  fireEvent.click(await screen.findByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "约定" } });
  fireEvent.change(screen.getByLabelText("人物"), { target: { value: "父亲" } });
  fireEvent.click(screen.getByLabelText("关联参与者 1"));
  const people = within(screen.getByRole("listbox"));
  expect(people.getAllByRole("option")).toHaveLength(3);
  expect(people.getByText("渔民")).toBeTruthy();
  fireEvent.click(people.getByText("林远"));
  fireEvent.click(screen.getByLabelText("关联地点"));
  const places = within(screen.getByRole("listbox"));
  expect(places.getAllByRole("option")).toHaveLength(2);
  fireEvent.click(places.getByText("海岬"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    people: ["父亲"],
    participantIds: ["c"],
    place: "海岬",
    placeId: "l",
  });
});

it("searches beyond the first page by alias and type, keeps custom names and excludes linked people", async () => {
  const settings = Array.from({ length: 150 }, (_, i) => ({
    id: "s" + i,
    title: "路人" + i,
    kind: "setting",
    setting: { base: "character", custom: "", summary: "", aliases: [], attributes: [] },
  })) as ProjectDocument[];
  settings.push(
    {
      ...settings[0],
      id: "c",
      title: "沈砚",
      setting: { ...settings[0].setting!, custom: "引航员", aliases: [{ name: "老船长", auto: false }] },
    },
    {
      ...settings[0],
      id: "l",
      title: "北堤灯塔",
      setting: { ...settings[0].setting!, base: "place", aliases: [{ name: "旧灯塔", auto: true }] },
    },
  );
  show({}, settings);
  fireEvent.click(await screen.findByText("新建事件"));
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("事件名称", "守夜");
  type("人物", "父亲");
  const person = screen.getByLabelText<HTMLInputElement>("关联参与者 1");
  fireEvent.click(person);
  expect(screen.getByRole("listbox").children.length).toBeLessThan(150);
  type("关联参与者 1", "引航员");
  expect(within(screen.getByRole("listbox")).getByText("沈砚")).toBeTruthy();
  type("关联参与者 1", "船长");
  expect(screen.getByText(/别名 老船长/)).toBeTruthy();
  fireEvent.keyDown(person, { key: "Enter", isComposing: true });
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(person, { key: "Enter" });
  expect(person.value).toContain("沈砚");
  type("关联参与者 1", "未知");
  fireEvent.keyDown(person, { key: "Escape" });
  expect(person.value).toContain("沈砚");
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "添加参与者" }));
  type("关联参与者 2", "船长");
  expect(screen.getByText("没有匹配项")).toBeTruthy();
  fireEvent.blur(screen.getByLabelText("关联参与者 2"));
  type("关联地点", "旧灯塔");
  fireEvent.click(screen.getByText("北堤灯塔"));
  fireEvent.click(screen.getByLabelText("关联地点"));
  fireEvent.click(screen.getByText("仅保留文字"));
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    people: ["父亲"],
    participantIds: ["c"],
    place: "北堤灯塔",
    placeId: "",
  });
});

it("shows searchable fields for a single candidate and separates parent and relation changes", async () => {
  show();
  fireEvent.click(await screen.findByText("新建事件"));
  const summary = screen.getByText(/父事件与先后关系/);
  fireEvent.click(summary);
  const parent = screen.getByPlaceholderText<HTMLInputElement>("搜索父事件");
  const other = screen.getByPlaceholderText<HTMLInputElement>("搜索关联事件");
  fireEvent.change(parent, { target: { value: "阿棠" } });
  fireEvent.keyDown(parent, { key: "Enter" });
  expect(parent.value).toContain("阿棠离开");
  fireEvent.click(screen.getByText("设为独立事件"));
  expect(parent.value).toBe("");
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "添加事件关系" });
  expect(add.disabled).toBe(true);
  function choose() {
    fireEvent.change(other, { target: { value: "旅店" } });
    fireEvent.click(within(screen.getByRole("listbox")).getByText("阿棠离开"));
  }
  choose();
  fireEvent.change(screen.getByLabelText("关系类型"), { target: { value: "before" } });
  fireEvent.click(add);
  expect(screen.getByText("早于")).toBeTruthy();
  expect(screen.getByText("旅店 · 第 60 天")).toBeTruthy();
  expect(summary.textContent).toContain("1 条关系");
  choose();
  expect(add.disabled).toBe(true);
  expect(screen.getByText("已添加这条关系。")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("移除关系"));
  expect(add.disabled).toBe(false);
  expect(summary.textContent).not.toContain("1 条关系");
  expect(timelineApi.save).not.toHaveBeenCalled();
});

it("explains why an event cannot link to itself if no other events exist", async () => {
  show({ eventId: "x" });
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.click(screen.getByText(/父事件与先后关系/));
  expect(screen.getByText(/还没有其他事件/)).toBeTruthy();
  expect(screen.queryByLabelText("添加事件关系")).toBeNull();
});

it("distinguishes events by timeline and date when linking a parent or another event", async () => {
  const events = Array.from({ length: 80 }, (_, n) => ({ ...event, id: "e" + n, start: String(n + 1) }));
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...board, events });
  show({ selection: "海上起雾了" });
  const chooseDay = (label: string, day: number) => {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: "第 " + day + " 天" } });
    expect(screen.getByRole("listbox").textContent).toContain("旅店 · 第 " + day + " 天");
    fireEvent.keyDown(field, { key: "Enter" });
  };
  await screen.findByLabelText("将选区加入");
  chooseDay("将选区加入", 80);
  fireEvent.click(screen.getByText(/父事件与先后关系/));
  chooseDay("父事件", 78);
  chooseDay("关联事件", 79);
  const relations = screen.getByLabelText("关联事件").closest("details")!;
  fireEvent.click(within(relations).getByText("添加"));
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    eventId: "e79",
    parentId: "e77",
    relations: [{ target: "e78", kind: "after" }],
  });
});

it("saves time anchor permission independently of event permission", async () => {
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...board, directAnchors: true });
  show();
  fireEvent.click(await screen.findByText("管理"));
  const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: /直接插入正文时间节点/ });
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "directAnchors", enabled: true });
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /完整读写时允许/ }).checked).toBe(false);
});
it("reviews a body time proposal when no event candidates are waiting", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce({
    ...board,
    anchorProposals: [
      {
        id: "candidate",
        documentId: "a",
        expectedRevision: "r1",
        items: [
          {
            stamp: { id: "id", timelineId: "main", name: "旅店", mode: "day", value: "3" },
            blockIndex: 1,
            offset: 2,
            excerpt: "她挥挥手",
          },
        ],
      },
    ],
  });
  show();
  fireEvent.click(await screen.findByText(/待确认 1/));
  expect(screen.getByText("时间节点 · 告别")).toBeTruthy();
  fireEvent.click(screen.getByText("确认插入 1 项"));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(true));
  expect(timelineApi.save).toHaveBeenCalledWith("p", "v", { type: "acceptAnchors", id: "candidate" });
});

it("lists events linked only by time markers and jumps separately from sources", async () => {
  const stamp = {
    id: "only-anchor",
    name: "旅店",
    timelineId: "main",
    mode: "day",
    value: "第 60 天",
    eventId: "x",
    phase: "after",
  };
  const body = {
    ...docs[0],
    content: JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "timeAnchor", attrs: { stamp } }] }],
    }),
  };
  const data = { ...board, events: [{ ...event, sources: [] }] };
  vi.mocked(timelineApi.load).mockResolvedValueOnce(data);
  const chapters = storyTime([body], data);
  const locateTime = vi.fn();
  render(
    <Timeline
      projectId="p"
      projectName="旅店样例"
      activeId="a"
      docs={[body]}
      request={{ documentId: "a" }}
      close={close}
      locate={locate}
      onSaved={saved}
      ready={() => true}
      timeChapters={chapters}
      locateTime={locateTime}
    />,
  );
  fireEvent.click(await screen.findByText("阿棠离开"));
  expect(screen.getByText("原文来源 · 0")).toBeTruthy();
  expect(screen.getByText("正文时间节点 · 1")).toBeTruthy();
  fireEvent.click(screen.getByText(/告别 · 发生后/));
  expect(locateTime).toHaveBeenCalledWith(chapters.get("a")!.points[0]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(locate).not.toHaveBeenCalled();
});

function plannedBoard(): Board {
  const later = {
    ...event,
    id: "late",
    title: "航海日志",
    start: "62",
    plotIds: ["sea"],
    schedules: [
      { timelineId: "main", start: "62", end: "", duration: "" },
      { timelineId: "past", start: "", end: "", duration: "" },
    ],
  };
  const shared = {
    ...event,
    plotIds: ["tower", "sea"],
    schedules: [
      { timelineId: "main", start: "60", end: "", duration: "" },
      { timelineId: "past", start: "入夜后", end: "", duration: "" },
    ],
  };
  const same = {
    ...event,
    id: "flag",
    title: "升旗",
    plotIds: ["tower"],
    relations: [{ kind: "same" as const, target: "x" }],
  };
  return {
    ...withNewClock,
    events: [shared, same, later],
    plots: [
      { name: "船队线", id: "sea", group: "主线", color: "teal", description: "" },
      { name: "灯塔线", id: "tower", group: "主线", color: "violet", description: "" },
    ],
  };
}
it("shows simultaneous events on one node, shares lane selection and preserves the plotted event", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  show();
  const row = (await screen.findByText(/同时发生 · 2/)).closest(".tl-row")!;
  expect(row.querySelectorAll(".tl-card")).toHaveLength(2);
  expect(screen.getByText(/待安排 · 1/)).toBeTruthy();
  fireEvent.click(screen.getByText("剧情线泳道"));
  const table = screen.getByRole("table", { name: "旅店 · 剧情线泳道" });
  const forks = within(table).getAllByText("阿棠离开");
  expect(forks).toHaveLength(2);
  fireEvent.click(forks[0]);
  expect(table.querySelectorAll("button[aria-pressed=true]")).toHaveLength(2);
  expect(document.querySelector(".pl-positions")?.textContent).toContain("入夜后");
  fireEvent.click(screen.getByText("单独解除同时关系"));
  await waitFor(() =>
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v2", { type: "detachSame", id: "x" }),
  );
});
it("allows an event to exist without a timeline and batches only checked library items", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...plannedBoard(), revision: "3" });
  show();
  fireEvent.click(await screen.findByText("事件库"));
  expect(document.querySelectorAll(".pl-library-row")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: /待安排 1/ }));
  expect(document.querySelectorAll(".pl-library-row")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("选择「航海日志」"));
  fireEvent.change(screen.getByLabelText("批量目标"), { target: { value: "tower" } });
  fireEvent.click(screen.getByText("应用"));
  await waitFor(() =>
    expect(timelineApi.save).toHaveBeenCalledWith("p", "v2", {
      type: "batch",
      kind: "plot",
      target: "tower",
      ids: ["late"],
    }),
  );
  fireEvent.click(screen.getByText("新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "灵感" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledTimes(2));
  expect(vi.mocked(timelineApi.save).mock.calls[1][2].event).toMatchObject({ title: "灵感", schedules: [] });
});
function conflictBoard(open: string[], selected = ""): Board {
  const events = ["甲", "乙", "丙", "外"].flatMap(group => {
    const conflict = open.includes(group);
    return ["寄信", "收信"].map((name, i) => {
      const id = group + name;
      const start = i ? "3" : conflict ? "5" : "1";
      return {
        ...event, id, start, title: (group === "外" ? "码头" : "客栈") + id, sources: [],
        schedules: [{ timelineId: "main", start, duration: "", end: "" }],
        relations: i ? [{ kind: "after" as const, target: group + "寄信" }] : [],
        timeConflict: conflict, timeConflictLines: conflict ? ["main"] : [],
      };
    });
  });
  return { ...board, events, selected, revision: "v-" + open.join("") };
}
async function openConflicts(b: Board, count: number) {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show({}, [], null);
  fireEvent.click(await screen.findByText("事件库"));
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "main" } });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "客栈" } });
  fireEvent.click(screen.getByRole("button", { name: "时间待核对 " + count }));
}
it("continues through repaired pairs without leaving the filtered library or selecting hidden conflicts", async () => {
  await openConflicts(conflictBoard(["甲", "乙", "丙", "外"]), 6);
  fireEvent.click(screen.getByText("客栈乙寄信"));
  for (const [group, next, remaining] of [
    ["乙", "丙", ["甲", "丙"]], ["丙", "甲", ["甲"]], ["甲", "", []],
  ] as const) {
    vi.mocked(timelineApi.save).mockResolvedValueOnce(conflictBoard([...remaining, "外"], group + "寄信"));
    fireEvent.click(screen.getByText("编辑"));
    fireEvent.change(screen.getByLabelText("开始（第几天）"), { target: { value: "1" } });
    fireEvent.click(screen.getByText("保存事件"));
    await waitFor(() => expect(screen.queryByText("保存事件")).toBeNull());
    expect(screen.getByRole("button", { name: "事件库", pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "时间待核对 " + remaining.length * 2, pressed: true })).toBeTruthy();
    expect(screen.getByDisplayValue("客栈")).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>("全部时间线").value).toBe("main");
    expect(document.querySelectorAll(".pl-library-row")).toHaveLength(remaining.length * 2);
    if (next) {
      expect(document.querySelector(".tl-detail h2")?.textContent).toBe("客栈" + next + "寄信");
      expect(document.querySelector(".pl-library-row [aria-pressed=true]")?.getAttribute("data-event")).toBe(next + "寄信");
    }
  }
  expect(screen.queryByText("事件详情")).toBeNull();
  expect(screen.getByText("当前筛选范围内没有时间冲突")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(document.querySelectorAll(".pl-library-row")).toHaveLength(2);
  expect(screen.getByText("码头外寄信")).toBeTruthy();
});
it("keeps a still-conflicting event selected after a failed save and a successful retry", async () => {
  await openConflicts(conflictBoard(["甲", "乙"]), 4);
  fireEvent.click(screen.getByText("客栈乙寄信"));
  fireEvent.click(screen.getByText("编辑"));
  vi.mocked(timelineApi.save).mockRejectedValueOnce(new Error("写入失败"))
    .mockResolvedValueOnce(conflictBoard(["甲", "乙"], "乙寄信"));
  fireEvent.click(screen.getByText("保存事件"));
  await screen.findByText(/写入失败/);
  expect(screen.getByLabelText<HTMLInputElement>("事件名称").value).toBe("客栈乙寄信");
  fireEvent.click(screen.getByText("保存事件"));
  await screen.findByText("事件详情");
  expect(document.querySelector(".tl-detail h2")?.textContent).toBe("客栈乙寄信");
  expect(screen.getByRole("button", { name: "时间待核对 4", pressed: true })).toBeTruthy();
});
it.each(["detachSame", "delete"])("advances after %s directly in the conflict list", async type => {
  const before = conflictBoard(["甲", "乙"]);
  const after = conflictBoard(["乙"]);
  if (type === "detachSame") {
    before.events[1].relations = [{ kind: "same", target: "甲寄信" }];
    after.events[1].relations = [];
    after.events[0] = { ...before.events[0], timeConflict: false, timeConflictLines: [] };
  } else {
    after.events.shift();
    after.events[0].relations = [];
  }
  await openConflicts(before, 4);
  vi.mocked(timelineApi.save).mockResolvedValueOnce(after);
  fireEvent.click(screen.getByText("客栈甲寄信"));
  if (type === "detachSame") fireEvent.click(screen.getByText("单独解除同时关系"));
  else {
    fireEvent.click(screen.getByText("删除事件"));
    fireEvent.click(screen.getByText("确认删除"));
  }
  await waitFor(() => expect(document.querySelector(".tl-detail h2")?.textContent).toBe("客栈乙寄信"));
  expect(screen.getByRole("button", { name: "时间待核对 2", pressed: true })).toBeTruthy();
});
it("edits each schedule independently and strips internal sort keys", async () => {
  const b = plannedBoard();
  b.events[0].schedules![1].sequence = 2048;
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click((await screen.findAllByText("阿棠离开"))[1]);
  fireEvent.click(screen.getByText("编辑"));
  expect(screen.queryByText("排序序号")).toBeNull();
  fireEvent.change(screen.getByDisplayValue("入夜后"), { target: { value: "黎明前" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  const savedEvent = vi.mocked(timelineApi.save).mock.calls[0][2].event as StoryEvent;
  expect(savedEvent.schedules).toEqual([
    { timelineId: "main", start: "60", end: "", duration: "" },
    { timelineId: "past", start: "黎明前", end: "", duration: "" },
  ]);
  expect(savedEvent.plotIds).toEqual(["tower", "sea"]);
});
it("inserts in a gap without adding an implicit relationship and can opt into one", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("在「阿棠离开」之前新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "来信" } });
  expect(screen.getByDisplayValue("60")).toBeTruthy();
  const check = screen.getByLabelText(/同时建立/) as HTMLInputElement;
  expect(check.checked).toBe(false);
  fireEvent.click(check);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    title: "来信",
    schedules: [{ timelineId: "main", start: "60", position: "before", relativeTo: "x" }],
    relations: [{ kind: "before", target: "x" }],
  });
});
it("asks before dragging a dated event to another day and preserves its other schedule", async () => {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(plannedBoard());
  show();
  const target = (await screen.findAllByLabelText("在「阿棠离开」之前新建事件"))[0];
  const item = document.querySelector(".pl-tile[data-event=late][data-line=main]")!;
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(item, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认移动"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    eventId: "late",
    schedules: [
      { timelineId: "main", start: "60", position: "before", relativeTo: "x" },
      { timelineId: "past", start: "" },
    ],
  });
});
it("creates a grouped colored plot, filters by multiple plots and seeds new events", async () => {
  const b = plannedBoard();
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  vi.mocked(timelineApi.save).mockResolvedValueOnce({ ...b, revision: "3" });
  show();
  fireEvent.click(await screen.findByText("剧情线"));
  fireEvent.change(screen.getByLabelText("剧情线名称"), { target: { value: "追查旧案" } });
  fireEvent.change(screen.getByLabelText("分组"), { target: { value: "支线" } });
  fireEvent.click(screen.getByRole("radio", { name: "蓝色" }));
  fireEvent.click(screen.getByText("创建剧情线"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(timelineApi.save).toHaveBeenCalledWith(
    "p",
    "v2",
    expect.objectContaining({ type: "plot", name: "追查旧案", group: "支线", color: "blue" }),
  );
  fireEvent.click(screen.getByLabelText("关闭剧情线管理"));
  const bar = within(document.querySelector(".pl-filter")! as HTMLElement);
  fireEvent.click(bar.getByText("灯塔线"));
  expect(screen.queryByText("航海日志")).toBeNull();
  fireEvent.click(bar.getByText("船队线"));
  expect(screen.getAllByText("航海日志")).toHaveLength(2);
  fireEvent.click(screen.getByText("新建事件"));
  expect(screen.getByLabelText("移除剧情线 灯塔线")).toBeTruthy();
  expect(screen.getByLabelText("移除剧情线 船队线")).toBeTruthy();
});

it("clears only the draft placement constraint when the author chooses a different position", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("在「阿棠离开」之前新建事件"));
  fireEvent.change(screen.getByLabelText("事件名称"), { target: { value: "来信" } });
  fireEvent.click(screen.getByLabelText(/同时建立/));
  fireEvent.change(screen.getByLabelText("同日位置"), { target: { value: "last" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalled());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    schedules: [{ position: "last" }],
    relations: [],
  });
});
it("scopes the waiting count to the selected clock and keeps simultaneous waiting cards together", async () => {
  const b = plannedBoard();
  b.events.push({
    ...event,
    id: "dusk",
    title: "退潮",
    start: "",
    schedules: [{ timelineId: "past", start: "", end: "", duration: "" }],
    relations: [{ kind: "same", target: "late" }],
  });
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  const waiting = (await screen.findByText(/待安排 · 2/)).closest("details")!;
  expect(waiting.querySelectorAll(".pl-unplaced .tl-card")).toHaveLength(2);
  fireEvent.click(screen.getByText("事件库"));
  fireEvent.change(screen.getByLabelText("全部时间线"), { target: { value: "main" } });
  expect(screen.getByRole("button", { name: /待安排 0/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /全部事件 3/ })).toBeTruthy();
});

function sameDay(inherit: boolean, reverse = false) {
  const slot = { timelineId: "main", start: "3", at: "09:30", end: "", duration: "" };
  const bell = { ...event, id: "bell", title: "钟声响起", start: "3", schedules: [slot], sources: [],
    relations: reverse ? [{ kind: "same" as const, target: "x" }] : [] };
  const letter = { ...event, title: "捡到信", start: "3", sources: [],
    schedules: [{ ...slot, duration: "一刻钟", ...(inherit ? { inheritedFrom: bell.id, sequence: 100 } : {}) }],
    relations: reverse ? [] : [{ kind: "same" as const, target: bell.id }] };
  return { ...board, events: [bell, letter] };
}
async function editLetter(b: Board) {
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show({ eventId: "x" }, [], null);
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.click(screen.getByText(/父事件与先后关系/));
}
it.each(["first", "last", "before", "after"])("moves an inherited slot %s without submitting the donor's date or time", async position => {
  const b = sameDay(true);
  b.events.push({ ...b.events[0], id: "gate", title: "开门" });
  await editLetter(b);
  const where = screen.getByLabelText("同日位置");
  fireEvent.change(where, { target: { value: position } });
  if (position === "before" || position === "after") {
    fireEvent.click(screen.getByLabelText("参照事件"));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("开门"));
  }
  expect(screen.getByText(/随「钟声响起」同时发生/)).toBeTruthy();
  fireEvent.click(screen.getByText("预览修改影响"));
  const panel = screen.getByLabelText("修改影响预览");
  expect(panel.querySelector(".tl-impact-delta div:last-child")!.textContent).toMatch(/第 3 天.*09:30.*随「钟声响起」/);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledOnce());
  const change = vi.mocked(timelineApi.save).mock.calls[0][2].event as ReturnType<typeof eventInput>;
  expect(change.schedules![0]).toMatchObject({ start: "", at: "", duration: "一刻钟", position });
  expect(change.relations).toEqual([{ kind: "same", target: "bell" }]);
});
it.each(["", "last", "waiting"])("drops only the derived date, time and placement on unlinking a donor (position %s)", async position => {
  await editLetter(sameDay(true));
  const start = screen.getByLabelText<HTMLInputElement>("开始（第几天）");
  const at = screen.getByLabelText<HTMLInputElement>("时刻（可选）");
  const select = screen.getByLabelText<HTMLSelectElement>("同日位置");
  expect(start.value).toBe("3");
  expect(at.value).toBe("09:30");
  if (position) fireEvent.change(select, { target: { value: position } });
  fireEvent.click(screen.getByLabelText("移除关系"));
  expect(start.value).toBe("");
  expect(at.value).toBe("");
  expect(at.disabled).toBe(true);
  expect(screen.queryByText(/随「钟声响起」/)).toBeNull();
  expect(select.value).toBe("");
  for (const value of ["first", "last"]) expect(select.querySelector<HTMLOptionElement>(`[value="${value}"]`)!.disabled).toBe(true);
  expect(select.querySelector('[value="waiting"]')).toBeNull();
  fireEvent.change(select, { target: { value: "last" } });
  expect(start.value).toBe("");
  fireEvent.click(screen.getByText("预览修改影响"));
  const report = screen.getByLabelText("修改影响预览");
  expect(report.querySelector(".tl-impact-delta div:last-child")!.textContent).toMatch(/待安排.*一刻钟/);
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledOnce());
  const change = vi.mocked(timelineApi.save).mock.calls[0][2].event as ReturnType<typeof eventInput>;
  expect(change.relations).toEqual([]);
  expect(change.schedules![0]).toMatchObject({ start: "", duration: "一刻钟" });
  expect(change.schedules![0].at).toBeFalsy();
  expect(change.schedules![0].position).toBeFalsy();
});
it("keeps an incoming donor only on the clock that still has one after removing an outgoing link", async () => {
  const b: Board = sameDay(true);
  const [bell, letter] = b.events;
  b.clocks.push({ id: "other", mode: "day", name: "次线" });
  const extra = { timelineId: "other", start: "7", duration: "", end: "" };
  bell.schedules!.push(extra);
  letter.schedules!.push({ ...extra, inheritedFrom: bell.id });
  b.events.push({ ...bell, id: "gate", title: "开门", schedules: [bell.schedules![0]],
    relations: [{ kind: "same", target: letter.id }] });
  await editLetter(b);
  fireEvent.click(screen.getByLabelText("移除关系"));
  const dates = screen.getAllByLabelText<HTMLInputElement>("开始（第几天）");
  expect(dates.map(input => input.value)).toEqual(["3", ""]);
  expect(screen.getByText(/随「开门」同时发生/)).toBeTruthy();
  expect(screen.queryByText(/随「钟声响起」/)).toBeNull();
  fireEvent.change(screen.getAllByLabelText("同日位置")[0], { target: { value: "waiting" } });
  expect(screen.getByText("解除同时关系并移至待安排？")).toBeTruthy();
  expect(screen.getByText(/此事件与「开门」同时发生/)).toBeTruthy();
});
it("keeps a newly typed day after unlinking, without resurrecting a previously cleared time", async () => {
  await editLetter(sameDay(false));
  const start = screen.getByLabelText<HTMLInputElement>("开始（第几天）");
  fireEvent.change(start, { target: { value: "" } });
  expect(start.value).toBe("");
  fireEvent.change(start, { target: { value: "6" } });
  fireEvent.click(screen.getByLabelText("移除关系"));
  expect(start.value).toBe("6");
  fireEvent.change(screen.getByLabelText("同日位置"), { target: { value: "last" } });
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledOnce());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2].event).toMatchObject({
    relations: [], schedules: [{ start: "6", at: "", position: "last" }],
  });
});
it("keeps a fixed date and makes the former peer available immediately, without a second detach prompt", async () => {
  await editLetter(sameDay(false));
  const select = screen.getByLabelText("同日位置");
  fireEvent.click(screen.getByLabelText("移除关系"));
  expect(screen.getByLabelText<HTMLInputElement>("开始（第几天）").value).toBe("3");
  expect(screen.getByLabelText<HTMLInputElement>("时刻（可选）").value).toBe("09:30");
  expect(select.querySelector<HTMLOptionElement>('[value="before"]')!.disabled).toBe(false);
  fireEvent.change(select, { target: { value: "before" } });
  fireEvent.click(screen.getByLabelText("参照事件"));
  fireEvent.click(within(screen.getByRole("listbox")).getByText("钟声响起"));
  const other = screen.getByPlaceholderText("搜索关联事件");
  fireEvent.change(other, { target: { value: "钟声" } });
  fireEvent.keyDown(other, { key: "Enter" });
  fireEvent.change(screen.getByLabelText("关系类型"), { target: { value: "same" } });
  fireEvent.click(screen.getByLabelText("添加事件关系"));
  expect(screen.queryByLabelText("参照事件")).toBeNull();
  expect(select.querySelector<HTMLOptionElement>('[value="before"]')!.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("移除关系"));
  fireEvent.change(select, { target: { value: "waiting" } });
  expect(screen.queryByText("解除同时关系并移至待安排？")).toBeNull();
  expect(screen.getByText<HTMLButtonElement>("保存事件").disabled).toBe(false);
});
it.each([true, false])("warns about a simultaneous conflict without prose and permits saving (incoming %s)", async incoming => {
  await editLetter(sameDay(false, incoming));
  const start = screen.getByLabelText("开始（第几天）");
  fireEvent.change(start, { target: { value: "4" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const panel = screen.getByLabelText("修改影响预览");
  expect(panel.textContent).toContain("时间冲突");
  expect(panel.textContent).toContain("钟声响起");
  const save = screen.getByText<HTMLButtonElement>("保存事件");
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledOnce());
});
it("retains both warnings after saving and reopening an incoming order conflict and clears them on repair", async () => {
  const data = (day: string, conflict: boolean): Board => {
    const b = sameDay(false, true);
    return { ...b, selected: "x", revision: "day" + day, events: b.events.map(e => ({
      ...e, start: e.id === "x" ? day : "3",
      schedules: e.schedules.map(s => ({ ...s, start: e.id === "x" ? day : "3" })),
      relations: e.id === "bell" ? [{ kind: "after" as const, target: "x" }] : [],
      ...(conflict ? { timeConflict: true, timeConflictLines: ["main"] } : {}),
    })) };
  };
  const bad = data("5", true);
  vi.mocked(timelineApi.save).mockResolvedValueOnce(bad).mockResolvedValueOnce(data("2", false));
  await editLetter(data("1", false));
  const change = (day: string) => fireEvent.change(screen.getByLabelText("开始（第几天）"), { target: { value: day } });
  change("5");
  fireEvent.click(screen.getByText("预览修改影响"));
  expect(screen.getByLabelText("修改影响预览").textContent).toContain("时间冲突");
  fireEvent.click(screen.getByText("保存事件"));
  await screen.findByText(/时间冲突 · 旅店/);
  expect(document.querySelector(".tl-detail h2")!.textContent).toBe("捡到信");
  expect(screen.getAllByText("时间待核对")).toHaveLength(2);
  cleanup();
  vi.mocked(timelineApi.load).mockResolvedValueOnce(bad);
  show({ eventId: "bell" }, [], null);
  await screen.findByText(/时间冲突 · 旅店/);
  expect(document.querySelector(".tl-detail h2")!.textContent).toBe("钟声响起");
  fireEvent.click(screen.getByRole("button", { name: /捡到信/, pressed: false }));
  fireEvent.click(screen.getByText("编辑"));
  change("2");
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(screen.queryByText("保存事件")).toBeNull());
  expect(screen.queryByText(/时间冲突 · 旅店/)).toBeNull();
  expect(screen.queryByText("时间待核对")).toBeNull();
});
it("shows and clears a native warning above the list even when there are no paragraphs", async () => {
  const b = sameDay(false, true);
  await editLetter(b);
  const times = (conflict: boolean) => Object.fromEntries(b.events.map(e => [e.id, {
    schedules: e.schedules, relations: e.relations, ...(conflict ? { timeConflict: true } : {}),
  }]));
  const invoke = vi.fn().mockResolvedValueOnce(times(true)).mockResolvedValueOnce(times(false));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const at = screen.getByLabelText("时刻（可选）");
  fireEvent.change(at, { target: { value: "10:00" } });
  fireEvent.click(screen.getByText("预览修改影响"));
  const panel = within(screen.getByLabelText("修改影响预览"));
  await panel.findByText("时间冲突");
  expect(screen.getByText<HTMLButtonElement>("保存事件").disabled).toBe(false);
  fireEvent.change(at, { target: { value: "" } });
  fireEvent.click(panel.getByText("重新比较"));
  await panel.findByText("收起修改影响");
  expect(panel.queryByText("时间冲突")).toBeNull();
});
it("explains inherited group time, keeps it dynamic on edit and confirms explicit detachment", async () => {
  const b = plannedBoard();
  const flag = b.events[1];
  flag.schedules = [
    { timelineId: "main", start: "60", at: "20:00", duration: "", end: "", inheritedFrom: "x" },
  ];
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click(await screen.findByText("升旗"));
  expect(screen.getByText("随「阿棠离开」同时发生")).toBeTruthy();
  expect(eventInput(flag).schedules).toEqual([
    { timelineId: "main", start: "", at: "", duration: "", end: "" },
  ]);
  fireEvent.click(screen.getByText("编辑"));
  const select = screen.getByLabelText("同日位置");
  fireEvent.change(select, { target: { value: "waiting" } });
  expect(screen.getByText("解除同时关系并移至待安排？")).toBeTruthy();
  expect((screen.getByText("保存事件") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("保留同时关系"));
  expect((select as HTMLSelectElement).value).toBe("");
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: "waiting" } });
  fireEvent.click(screen.getByText("解除并移至待安排"));
  expect(screen.getByLabelText<HTMLInputElement>("开始（第几天）").value).toBe("");
  expect(screen.getByLabelText<HTMLInputElement>("时刻（可选）").value).toBe("");
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("保存事件"));
  await waitFor(() => expect(timelineApi.save).toHaveBeenCalledTimes(1));
  expect(vi.mocked(timelineApi.save).mock.calls[0][2]).toMatchObject({
    detachSame: true,
    event: { eventId: "flag", relations: [], schedules: [{ timelineId: "main", position: "waiting" }] },
  });
});
it.each(["incoming", "outgoing"])("guards peer anchors on every clock after detaching an %s same relation", async direction => {
  const b = plannedBoard();
  const signal = { ...b.events[0], sources: [], relations: direction === "outgoing" ? [{ kind: "same" as const, target: "flag" }] : [] };
  const light = { ...b.events[1], sources: [], relations: direction === "incoming" ? b.events[1].relations : [],
    schedules: signal.schedules!.map(slot => ({ ...slot, inheritedFrom: signal.id })) };
  vi.mocked(timelineApi.load).mockResolvedValueOnce({ ...b, events: [signal, light] });
  const view = (body: ProjectDocument) => <Timeline projectId="p" projectName="样例" docs={[body]} activeId="a"
    request={{ eventId: signal.id }} close={close} locate={locate} onSaved={saved} ready={() => true} />;
  const ui = render(view({ ...docs[0], content: "灯亮了。" }));
  fireEvent.click(await screen.findByText("编辑"));
  fireEvent.change(screen.getByLabelText("同日位置"), { target: { value: "waiting" } });
  fireEvent.click(screen.getByText("解除并移至待安排"));
  fireEvent.click(screen.getByText("预览修改影响"));
  const save = screen.getByText("保存事件") as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  ui.rerender(view({ ...docs[0], revision: "r3", content: JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [
      { type: "timeAnchor", attrs: { stamp: { id: "later", timelineId: "past", eventId: "flag" } } },
      { type: "text", text: "灯亮了。" },
    ] },
  ] }) }));
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(timelineApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重新比较"));
  const panel = within(screen.getByLabelText("修改影响预览"));
  expect(panel.getByText("灯亮了。")).toBeTruthy();
  expect(panel.getByText(/升旗.*解除同时关系.*时间需核对/)).toBeTruthy();
  expect(panel.queryByText(/继承本事件时间/)).toBeNull();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(vi.mocked(timelineApi.save).mock.calls[0][2]).toMatchObject({
    detachSame: true, expectedImpactDocuments: { a: "r3" },
    expectedImpactIndex: { lines: [], peers: { main: ["flag"], past: ["flag"] } },
  });
});
it("searches by plot, group, clock and local time in the event library", async () => {
  const b = plannedBoard();
  vi.mocked(timelineApi.load).mockResolvedValueOnce(b);
  show();
  fireEvent.click(await screen.findByText("事件库"));
  const search = screen.getByPlaceholderText("搜索事件、人物、地点、剧情线或时间");
  for (const [term, count] of [
    ["灯塔线", 2],
    ["主线", 3],
    ["旅店", 3],
    ["入夜后", 1],
    ["第 62 天", 1],
  ] as const) {
    fireEvent.change(search, { target: { value: term } });
    expect(document.querySelectorAll(".pl-library-row")).toHaveLength(count);
  }
});
